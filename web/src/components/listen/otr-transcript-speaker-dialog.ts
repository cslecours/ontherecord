import { html } from 'lit-html';
import { fetchSpeakers, reassignSegmentsSpeaker, type Speaker, updateSpeaker } from '../../api';
import { emit, navigateTo } from '../../dom';
import { OtrElement } from '../../lib/element';
import { queryCache, queryKeys } from '../../lib/query';
import { playerController } from '../../player-controller';
import { createSheet, sharedStyles } from '../../shared-styles';
import type { TranscriptBlock } from '../../transcript-layout';
import transcriptCSS from './otr-transcript.css?inline';

const transcriptDialogSheet = createSheet(transcriptCSS);

export type TranscriptTurnBlock = Extract<TranscriptBlock, { kind: 'turn' }>;

export class OtrTranscriptSpeakerDialog extends OtrElement {
  private dialogEl!: HTMLDialogElement;
  private editingTurn: TranscriptTurnBlock | null = null;
  private speakerOptions: Speaker[] = [];
  private keysSuspended = false;

  constructor() {
    super([sharedStyles, transcriptDialogSheet]);
  }

  protected renderShell(): void {
    this.renderLit(html`
      <dialog class="spk-dialog" id="spk-dialog" aria-label="Edit speaker"></dialog>
    `);
    this.dialogEl = this.$<HTMLDialogElement>('#spk-dialog');
  }

  protected bindEvents(): void {
    this.dialogEl.addEventListener('close', () => {
      this.releaseGlobalKeys();
    });
    this.dialogEl.addEventListener('click', (e) => {
      if (e.target === this.dialogEl) this.dialogEl.close();
    });
  }

  protected onDisconnect(): void {
    if (this.dialogEl?.open) {
      this.dialogEl.close();
    }
    this.releaseGlobalKeys();
  }

  private releaseGlobalKeys(): void {
    if (this.keysSuspended) {
      this.keysSuspended = false;
      playerController.setGlobalKeysSuspended(false);
    }
  }

  public async openSpeakerDialog(blk: TranscriptTurnBlock): Promise<void> {
    if (!blk.speakerId) return;
    this.editingTurn = blk;
    try {
      const spkParams = { limit: 200, sort: 'name' as const };
      const res = await queryCache.fetch(
        queryKeys.speakersList(spkParams),
        (s) => fetchSpeakers(spkParams, s),
        { signal: this.signal, staleTimeMs: 30_000 },
      );
      this.speakerOptions = res.speakers;
    } catch {
      this.speakerOptions = [];
    }
    this.renderSpeakerDialog('');
    if (!this.dialogEl.open) {
      this.dialogEl.showModal();
    }
    if (!this.keysSuspended) {
      this.keysSuspended = true;
      playerController.setGlobalKeysSuspended(true);
    }
  }

  private renderSpeakerDialog(errMsg: string): void {
    const blk = this.editingTurn;
    if (!blk?.speakerId) return;
    const spkId = blk.speakerId;
    const currentLabel = blk.speakerName || 'Speaker';
    const currentSpk = this.speakerOptions.find((s) => s.id === spkId);
    const currentDisplayName =
      currentSpk?.display_name ?? (currentLabel.startsWith('Speaker #') ? '' : currentLabel);

    const onRename = async (e: Event) => {
      e.preventDefault();
      const input = this.dialogEl.querySelector<HTMLInputElement>('#spk-rename-input');
      const name = (input?.value || '').trim();
      try {
        const updated = await updateSpeaker(spkId, {
          display_name: name,
          notes: currentSpk?.notes || '',
          verified: name !== '',
        });
        queryCache.invalidate(queryKeys.speakers);
        for (const item of playerController.segments) {
          if (item.seg.speaker_id === spkId) {
            item.seg.speaker_name = updated.label;
          }
        }
        this.dialogEl.close();
        playerController.refreshMediaSession();
        emit(this, 'speakers-updated', { kind: 'rename', speakerId: spkId });
      } catch (err) {
        this.renderSpeakerDialog(err instanceof Error ? err.message : 'Rename failed');
      }
    };

    const onReassign = async () => {
      const sel = this.dialogEl.querySelector<HTMLSelectElement>('#spk-reassign-select');
      const targetId = (sel?.value || '').trim();
      if (targetId === spkId) {
        this.dialogEl.close();
        return;
      }
      const segIds = blk.segments.map((s) => s.item.seg.id);
      try {
        await reassignSegmentsSpeaker(segIds, targetId);
        queryCache.invalidate(queryKeys.speakers);
        const targetSpk = this.speakerOptions.find((s) => s.id === targetId);
        const segIdSet = new Set(segIds);
        for (const item of playerController.segments) {
          if (segIdSet.has(item.seg.id)) {
            item.seg.speaker_id = targetId || undefined;
            item.seg.speaker_name = targetId ? targetSpk?.label || 'Speaker' : undefined;
          }
        }
        this.dialogEl.close();
        playerController.refreshMediaSession();
        emit(this, 'speakers-updated', { kind: 'reassign', speakerId: targetId });
      } catch (err) {
        this.renderSpeakerDialog(err instanceof Error ? err.message : 'Reassign failed');
      }
    };

    this.renderLit(
      html`
        <h3>${currentLabel}</h3>
        <form @submit=${onRename}>
          <div class="spk-dialog-field">
            <label for="spk-rename-input">Speaker name (updates all appearances)</label>
            <input
              id="spk-rename-input"
              type="text"
              .value=${currentDisplayName}
              placeholder="e.g. Alex Rivera"
              autocomplete="off"
            />
          </div>
          <div class="spk-dialog-field">
            <label for="spk-reassign-select">
              Or reassign just this turn (${blk.segments.length} segs)
            </label>
            <div class="group">
              <select id="spk-reassign-select" style="flex:1;">
                <option value="">Unassigned</option>
                ${this.speakerOptions.map(
                  (s) =>
                    html`<option value=${s.id} ?selected=${s.id === spkId}>${s.label}</option>`,
                )}
              </select>
              <button type="button" class="btn sm" @click=${onReassign}>Reassign</button>
            </div>
          </div>
          ${errMsg ? html`<div class="err" role="alert">${errMsg}</div>` : null}
          <div class="spk-dialog-actions">
            <button
              type="button"
              class="btn sm"
              @click=${() => {
                this.dialogEl.close();
                navigateTo(this, `/search?speaker=${encodeURIComponent(spkId)}`);
              }}
            >
              View appearances
            </button>
            <div class="group">
              <button type="button" class="btn sm" @click=${() => this.dialogEl.close()}>
                Cancel
              </button>
              <button type="submit" class="btn sm primary">Save name</button>
            </div>
          </div>
        </form>
      `,
      this.dialogEl,
    );
  }
}

customElements.define('otr-transcript-speaker-dialog', OtrTranscriptSpeakerDialog);
