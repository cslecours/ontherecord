import { html, render } from 'lit-html';
import {
  bulkDeleteSpeakers,
  deleteSpeaker,
  mergeSpeaker,
  type Speaker,
  type SpeakerDetail,
} from '../../api';
import { iconClose, iconTrash } from '../../icons';
import { ModalDialog } from '../../lib/dialog';
import { formatHumanDuration } from '../../lib/format';
import { queryCache, queryKeys } from '../../lib/query';
import { playerController } from '../../player-controller';
import type { SpeakerAudioController } from './speaker-audio';
import { SpeakerConsolidateModal } from './speaker-consolidate-modal';
import { SpeakerDuplicatesModal } from './speaker-duplicates-modal';
import { SpeakerMergeModal } from './speaker-merge-modal';

export interface SpeakerModalHost {
  getSignal(): AbortSignal;
  getCachedDetail(speakerId: string): SpeakerDetail | undefined;
  ensureSpeakerDetail(speakerId: string): Promise<SpeakerDetail | null>;
  onSpeakersRemoved(ids: string[]): void;
  onSelectionCleared(): void;
  onDuplicateCountChange(count: number): void;
  onInfo(message: string): void;
  onReload(): Promise<void>;
}

export interface SpeakerModalSession {
  render(): void;
  cleanup?(opts?: { disposing?: boolean }): void;
}

export interface SpeakerModalContext {
  readonly modalEl: HTMLDialogElement;
  readonly audio: SpeakerAudioController;
  readonly host: SpeakerModalHost;
  showDialog(): void;
  close(): void;
  rerender(): void;
  openConsolidate(): void;
}

/**
 * Coordinates the 4 speaker management modal workflows (merge, review duplicates,
 * bulk merge, and delete confirmation) along with native dialog & key-suspension lifecycle.
 */
export class SpeakerModalController {
  private readonly modalEl: HTMLDialogElement;
  private readonly modal: ModalDialog;
  private readonly ctx: SpeakerModalContext;
  private readonly host: SpeakerModalHost;
  private activeSession: SpeakerModalSession | null = null;

  constructor(modalEl: HTMLDialogElement, audio: SpeakerAudioController, host: SpeakerModalHost) {
    this.modalEl = modalEl;
    this.host = host;

    this.modal = new ModalDialog(modalEl, {
      onClose: () => {
        const session = this.activeSession;
        this.activeSession = null;
        session?.cleanup?.();
      },
    });

    this.ctx = {
      modalEl,
      audio,
      host,
      showDialog: () => this.showDialog(),
      close: () => this.close(),
      rerender: () => this.rerender(),
      openConsolidate: () => this.openConsolidateModal(),
    };
  }

  public rerender(): void {
    this.activeSession?.render();
  }

  public close(): void {
    if (this.modal.isOpen) {
      this.modal.close();
    } else {
      this.modal.close();
      const session = this.activeSession;
      this.activeSession = null;
      session?.cleanup?.();
    }
  }

  public dispose(): void {
    const session = this.activeSession;
    this.activeSession = null;
    session?.cleanup?.({ disposing: true });
    this.modal.close();
  }

  private showDialog(): void {
    this.modal.open();
  }

  private activateSession(session: SpeakerModalSession): void {
    const prev = this.activeSession;
    this.activeSession = session;
    prev?.cleanup?.({ disposing: true });
  }

  public async openMergeModal(sp: Speaker, preselectedOther?: Speaker): Promise<void> {
    const session = new SpeakerMergeModal(this.ctx, sp, preselectedOther);
    this.activateSession(session);
    await session.start();
  }

  public openDuplicatesModal(): void {
    const session = new SpeakerDuplicatesModal(this.ctx);
    this.activateSession(session);
    session.start();
  }

  public openConsolidateModal(vectorReady = true): void {
    const session = new SpeakerConsolidateModal(this.ctx, vectorReady);
    this.activateSession(session);
    session.start();
  }

  public openBulkMergeModal(selected: Speaker[]): void {
    if (selected.length < 2) return;
    // Default to the first named speaker, or the one with the most airtime.
    const defaultTarget =
      selected.find((s) => Boolean(s.display_name)) ||
      [...selected].sort((a, b) => b.total_speech_sec - a.total_speech_sec)[0];
    let targetId = defaultTarget.id;
    let busy = false;
    let modalErr = '';

    const renderModal = () => {
      const target = selected.find((s) => s.id === targetId) || selected[0];
      const onSubmit = async (e: Event) => {
        e.preventDefault();
        if (busy) return;
        busy = true;
        modalErr = '';
        renderModal();
        try {
          const sources = selected.filter((s) => s.id !== target.id);
          for (const src of sources) {
            await mergeSpeaker(src.id, target.id);
            playerController.syncSpeakerMerge(src.id, target.id, target.label);
            this.host.onSpeakersRemoved([src.id]);
          }
          queryCache.invalidate(queryKeys.speakers);
          this.host.onSelectionCleared();
          this.close();
          this.host.onInfo(
            `Merged ${sources.length} speaker${sources.length === 1 ? '' : 's'} into ${target.label}.`,
          );
          await this.host.onReload();
        } catch (err) {
          modalErr = err instanceof Error ? err.message : 'Bulk merge failed';
          busy = false;
          renderModal();
        }
      };

      render(
        html`
          <div class="spk-modal-head">
            <h3>Merge ${selected.length} selected speakers</h3>
            <button type="button" class="spk-icon-btn" aria-label="Close" @click=${() => this.close()}>
              ${iconClose}
            </button>
          </div>
          <p class="meta">
            Choose which speaker profile to keep. All segments, voiceprints, and notes from the
            other ${selected.length - 1} speaker${selected.length - 1 === 1 ? '' : 's'} will be
            merged into it.
          </p>
          <form @submit=${onSubmit}>
            <div class="spk-field">
              <label for="bulk-merge-target">Speaker profile to keep</label>
              <select
                id="bulk-merge-target"
                .value=${targetId}
                @change=${(e: Event) => {
                  targetId = (e.target as HTMLSelectElement).value;
                  renderModal();
                }}
              >
                ${selected.map(
                  (s) =>
                    html`<option value=${s.id}>
                      ${s.label} (${formatHumanDuration(Math.round(s.total_speech_sec))})
                    </option>`,
                )}
              </select>
            </div>
            ${modalErr ? html`<div class="err" role="alert">${modalErr}</div>` : null}
            <div class="spk-modal-actions">
              <button type="button" class="btn sm" @click=${() => this.close()}>Cancel</button>
              <button type="submit" class="btn sm primary" ?disabled=${busy}>
                ${busy ? 'Merging…' : `Merge into ${target.label}`}
              </button>
            </div>
          </form>
        `,
        this.modalEl,
      );
    };

    this.activateSession({ render: renderModal });
    renderModal();
    this.showDialog();
  }

  public openConfirmDeleteModal(targets: Speaker[]): void {
    if (targets.length === 0) return;
    let busy = false;
    let modalErr = '';

    const renderModal = () => {
      const isBulk = targets.length > 1;
      const title = isBulk ? `Delete ${targets.length} speakers?` : `Delete ${targets[0].label}?`;
      const onConfirm = async () => {
        if (busy) return;
        busy = true;
        modalErr = '';
        renderModal();
        try {
          if (isBulk) {
            const ids = targets.map((t) => t.id);
            const res = await bulkDeleteSpeakers(ids);
            queryCache.invalidate(queryKeys.speakers);
            this.host.onSpeakersRemoved(ids);
            this.host.onInfo(`Deleted ${res.deleted} speaker${res.deleted === 1 ? '' : 's'}.`);
          } else {
            await deleteSpeaker(targets[0].id);
            queryCache.invalidate(queryKeys.speakers);
            this.host.onSpeakersRemoved([targets[0].id]);
            this.host.onInfo(`Deleted ${targets[0].label}.`);
          }
          this.close();
          await this.host.onReload();
        } catch (err) {
          modalErr = err instanceof Error ? err.message : 'Delete failed';
          busy = false;
          renderModal();
        }
      };

      render(
        html`
          <div class="spk-modal-head">
            <h3>${title}</h3>
            <button type="button" class="spk-icon-btn" aria-label="Close" @click=${() => this.close()}>
              ${iconClose}
            </button>
          </div>
          <p class="meta">
            All stored voiceprint embeddings for
            ${isBulk ? `these ${targets.length} speakers` : `"${targets[0].label}"`} will be
            removed. Transcript text is kept, but speaker tags for
            ${isBulk ? 'these voices' : 'this voice'} will be cleared.
          </p>
          ${modalErr ? html`<div class="err" role="alert">${modalErr}</div>` : null}
          <div class="spk-modal-actions">
            <button type="button" class="btn sm" @click=${() => this.close()}>Cancel</button>
            <button type="button" class="btn sm danger" ?disabled=${busy} @click=${() => void onConfirm()}>
              ${iconTrash} ${busy ? 'Deleting…' : isBulk ? `Delete ${targets.length}` : 'Delete'}
            </button>
          </div>
        `,
        this.modalEl,
      );
    };

    this.activateSession({ render: renderModal });
    renderModal();
    this.showDialog();
  }
}
