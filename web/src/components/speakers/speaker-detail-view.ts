import { html, type TemplateResult } from 'lit-html';
import { unsafeHTML } from 'lit-html/directives/unsafe-html.js';
import type { Speaker, SpeakerDetail, TranscriptEntity, TranscriptSegment } from '../../api';
import { iconMerge, iconPlay, iconSearch } from '../../icons';
import { formatClock, formatDateISO, formatHumanDuration } from '../../lib/format';
import { highlightText } from '../../transcript-layout';
import { pickOrderedSamples, segmentDurationSec } from './speaker-helpers';

export const ENTITY_LINK_DISABLED = '-';

export interface SpeakerDetailViewProps {
  speaker: Speaker;
  detail: SpeakerDetail | undefined;
  isLoading: boolean;
  timezone: string;
  stationNames: ReadonlyMap<string, string>;
  notesSaving: boolean;
  linkSaving: boolean;
}

export interface SpeakerDetailCallbacks {
  onSaveNotes(speaker: Speaker, notes: string): void;
  onSaveEntityLink(speaker: Speaker, rawEntity: string): void;
  onCompareSpeaker(speaker: Speaker, other: Speaker): void;
  onPlaySegment(speakerId: string, seg: TranscriptSegment): void;
  onOpenSegmentListen(seg: TranscriptSegment): void;
  onPlayMention(occ: TranscriptEntity): void;
  onOpenMentionListen(occ: TranscriptEntity): void;
  onSearchSpeaker(speakerId: string): void;
  onSearchMentions(query: string): void;
}

export function renderSpeakerDetailView(
  props: SpeakerDetailViewProps,
  cb: SpeakerDetailCallbacks,
): TemplateResult {
  const { speaker: sp, detail, isLoading, timezone, stationNames, notesSaving, linkSaving } = props;

  if (isLoading && !detail) {
    return html`<div class="spk-detail"><span class="meta">Loading speaker profile…</span></div>`;
  }
  if (!detail) {
    return html`<div class="spk-detail"><span class="meta">Could not load speaker details.</span></div>`;
  }

  const samples = pickOrderedSamples(detail.recent_segments).slice(0, 5);
  const showBreakdown = detail.show_breakdown || [];
  const maxShowSec = Math.max(1, ...showBreakdown.map((s) => s.speech_sec || 0));
  const mentions = detail.mentions;
  const recentMentions = mentions?.recent_mentions || [];
  const firstMs = Date.parse(sp.first_seen_at_utc);
  const firstText = Number.isFinite(firstMs)
    ? `${formatDateISO(firstMs, timezone)} ${formatClock(firstMs, timezone, false)}`
    : '';
  const notesFormId = `spk-notes-${sp.id}`;
  const linkFormId = `spk-link-${sp.id}`;

  const onNotesSubmit = (e: Event) => {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    const ta = form.querySelector<HTMLTextAreaElement>('textarea');
    cb.onSaveNotes(sp, ta?.value || '');
  };

  const onLinkSubmit = (e: Event) => {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    const input = form.querySelector<HTMLInputElement>('input[name="linked_entity"]');
    cb.onSaveEntityLink(sp, input?.value || '');
  };

  return html`
    <div class="spk-detail">
      <div class="spk-detail-grid">
        <div class="spk-detail-box">
          <span class="spk-detail-label">Profile & Notes</span>
          <div class="spk-meta-row meta">
            ${firstText ? html`<span>First seen: ${firstText}</span>` : null}
            <span>${sp.sample_count} voiceprint sample${sp.sample_count === 1 ? '' : 's'}</span>
            ${sp.embedding_model ? html`<code>${sp.embedding_model}</code>` : null}
          </div>
          <form id=${notesFormId} @submit=${onNotesSubmit}>
            <textarea
              rows="2"
              style="width:100%;"
              placeholder="Role, show, affiliation…"
              .value=${sp.notes || ''}
            ></textarea>
            <div class="group" style="margin-top:var(--space-1-5);justify-content:flex-end;">
              <button type="submit" class="btn sm" ?disabled=${notesSaving}>
                ${notesSaving ? 'Saving…' : 'Save notes'}
              </button>
            </div>
          </form>
        </div>

        <div class="spk-detail-box">
          <span class="spk-detail-label">
            Closest voice matches (${detail.similar.length})
          </span>
          ${
            detail.similar.length === 0
              ? html`<span class="meta">No similar voiceprints detected.</span>`
              : html`
                  <div class="spk-quote-list">
                    ${detail.similar.slice(0, 4).map(
                      (sim) => html`
                        <div class="spk-quote-row">
                          <div class="spk-quote-body">
                            <strong>${sim.speaker.label}</strong>
                            <span class="spk-quote-meta">
                              ${Math.round(sim.similarity * 100)}% similarity ·
                              ${formatHumanDuration(Math.round(sim.speaker.total_speech_sec))}
                            </span>
                          </div>
                          <button
                            type="button"
                            class="btn sm"
                            @click=${() => cb.onCompareSpeaker(sp, sim.speaker)}
                          >
                            ${iconMerge} Compare
                          </button>
                        </div>
                      `,
                    )}
                  </div>
                `
          }
        </div>
      </div>

      ${
        showBreakdown.length > 0
          ? html`
              <div class="spk-detail-box">
                <div class="spk-detail-head">
                  <span class="spk-detail-label">Airtime by show (${showBreakdown.length})</span>
                  <button
                    type="button"
                    class="btn sm"
                    @click=${() => cb.onSearchSpeaker(sp.id)}
                  >
                    ${iconSearch} Search everything they said
                  </button>
                </div>
                <div class="spk-show-bars">
                  ${showBreakdown.slice(0, 6).map((row) => {
                    const pct = Math.max(4, Math.round((row.speech_sec / maxShowSec) * 100));
                    const stName = stationNames.get(row.station_id) || row.station_id;
                    const showLabel = row.show_name || row.show_id || 'Unscheduled';
                    return html`
                      <div class="spk-show-row">
                        <div class="spk-show-row-top">
                          <span class="spk-show-title">
                            <strong>${showLabel}</strong>
                            <span class="meta">· ${stName}</span>
                          </span>
                          <span class="meta">
                            ${formatHumanDuration(Math.round(row.speech_sec))} · ${row.segment_count} seg${row.segment_count === 1 ? '' : 's'}
                          </span>
                        </div>
                        <div class="spk-show-track">
                          <div class="spk-show-fill" style=${`width:${pct}%`}></div>
                        </div>
                      </div>
                    `;
                  })}
                </div>
              </div>
            `
          : null
      }

      <div class="spk-detail-box">
        <div class="spk-detail-head">
          <span class="spk-detail-label">Voice samples (${samples.length})</span>
          ${
            showBreakdown.length === 0
              ? html`
                  <button
                    type="button"
                    class="btn sm"
                    @click=${() => cb.onSearchSpeaker(sp.id)}
                  >
                    ${iconSearch} Search everything they said
                  </button>
                `
              : null
          }
        </div>
        ${
          samples.length === 0
            ? html`<span class="meta">No recent transcript segments available.</span>`
            : html`
                <div class="spk-quote-list">
                  ${samples.map((seg) => {
                    const ms = Date.parse(seg.started_at_utc);
                    const ts = Number.isFinite(ms)
                      ? `${formatDateISO(ms, timezone)} ${formatClock(ms, timezone, false)}`
                      : '';
                    const dur = Math.round(segmentDurationSec(seg));
                    const stName = stationNames.get(seg.station_id) || seg.station_id;
                    return html`
                      <div class="spk-quote-row">
                        <div class="spk-quote-body">
                          <span class="spk-quote-meta">
                            ${ts}${stName ? ` · ${stName}` : ''}${seg.show_name ? ` · ${seg.show_name}` : ''}${dur > 0 ? ` · ${dur}s` : ''}
                          </span>
                          <span class="spk-quote-text">“${seg.text}”</span>
                        </div>
                        <div class="group">
                          <button
                            type="button"
                            class="btn sm"
                            title="Play this clip in the player dock"
                            @click=${() => cb.onPlaySegment(sp.id, seg)}
                          >
                            ${iconPlay}
                          </button>
                          <button
                            type="button"
                            class="btn sm"
                            title="Open in Listen view"
                            @click=${() => cb.onOpenSegmentListen(seg)}
                          >
                            Listen
                          </button>
                        </div>
                      </div>
                    `;
                  })}
                </div>
              `
        }
      </div>

      <div class="spk-detail-box">
        <div class="spk-detail-head">
          <div class="group">
            <span class="spk-detail-label">
              Mentioned on air${mentions ? ` (${mentions.total_mentions.toLocaleString()} total · ${mentions.mentions_30d.toLocaleString()} in 30d)` : ''}
            </span>
          </div>
          ${
            mentions?.entity_text || mentions?.entity_norm
              ? html`
                  <button
                    type="button"
                    class="btn sm"
                    @click=${() =>
                      cb.onSearchMentions(
                        mentions.entity_text || mentions.entity_norm || sp.display_name,
                      )}
                  >
                    ${iconSearch} Search mentions
                  </button>
                `
              : null
          }
        </div>

        <form id=${linkFormId} class="spk-link-form" @submit=${onLinkSubmit}>
          <input
            type="text"
            name="linked_entity"
            placeholder=${
              sp.linked_entity_norm === ENTITY_LINK_DISABLED
                ? 'Mention auto-matching disabled (enter an entity to link…)'
                : sp.display_name
                  ? `Auto-matched to “${sp.display_name}” (override entity…)`
                  : 'Name speaker or enter a mention entity to link…'
            }
            .value=${sp.linked_entity_norm && sp.linked_entity_norm !== ENTITY_LINK_DISABLED ? sp.linked_entity_norm : ''}
          />
          <button type="submit" class="btn sm" ?disabled=${linkSaving}>
            ${linkSaving ? 'Linking…' : 'Link entity'}
          </button>
          ${
            sp.linked_entity_norm
              ? html`
                  <button
                    type="button"
                    class="btn sm"
                    title="Reset to automatic name/alias mention matching"
                    ?disabled=${linkSaving}
                    @click=${() => cb.onSaveEntityLink(sp, '')}
                  >
                    Auto
                  </button>
                `
              : null
          }
          ${
            sp.linked_entity_norm !== ENTITY_LINK_DISABLED &&
            (sp.display_name || sp.linked_entity_norm)
              ? html`
                  <button
                    type="button"
                    class="btn sm"
                    title="Disable automatic mention matching for this speaker"
                    ?disabled=${linkSaving}
                    @click=${() => cb.onSaveEntityLink(sp, ENTITY_LINK_DISABLED)}
                  >
                    Unlink
                  </button>
                `
              : null
          }
        </form>

        ${
          !mentions
            ? html`<span class="meta">${
                sp.linked_entity_norm === ENTITY_LINK_DISABLED
                  ? 'Auto-matching is disabled for this speaker. Click Auto or enter an entity above to re-enable mentions.'
                  : 'Name this speaker (or set an explicit linked entity above) to see when other broadcasts talk about them.'
              }</span>`
            : recentMentions.length === 0
              ? html`<span class="meta">No on-air mentions recorded for “${mentions.entity_text || mentions.entity_norm}” yet.</span>`
              : html`
                  <div class="spk-quote-list">
                    ${recentMentions.slice(0, 6).map((occ) => {
                      const ms = Date.parse(occ.started_at_utc);
                      const ts = Number.isFinite(ms)
                        ? `${formatDateISO(ms, timezone)} ${formatClock(ms, timezone, false)}`
                        : '';
                      const stName = stationNames.get(occ.station_id) || occ.station_id;
                      return html`
                        <div class="spk-quote-row">
                          <div class="spk-quote-body">
                            <span class="spk-quote-meta">
                              ${ts}${stName ? ` · ${stName}` : ''}${occ.show_name ? ` · ${occ.show_name}` : ''}
                            </span>
                            <span class="spk-quote-text">${unsafeHTML(highlightText(occ.snippet, occ.entity_text))}</span>
                          </div>
                          <div class="group">
                            <button
                              type="button"
                              class="btn sm"
                              title="Play mention in the player dock"
                              @click=${() => cb.onPlayMention(occ)}
                            >
                              ${iconPlay}
                            </button>
                            <button
                              type="button"
                              class="btn sm"
                              title="Open in Listen view"
                              @click=${() => cb.onOpenMentionListen(occ)}
                            >
                              Listen
                            </button>
                          </div>
                        </div>
                      `;
                    })}
                  </div>
                `
        }
      </div>
    </div>
  `;
}
