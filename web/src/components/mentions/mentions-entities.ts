import { html, type TemplateResult } from 'lit-html';
import { unsafeHTML } from 'lit-html/directives/unsafe-html.js';
import type { EntitySummary, TranscriptEntity } from '../../api';
import { iconHelp, iconMic, iconPlay, iconSearch, iconUsers } from '../../icons';
import { formatClock, formatDateISO } from '../../lib/format';
import { highlightText } from '../../transcript-layout';

export interface MentionsEntitiesProps {
  date: string;
  days: number;
  timezone: string;
  stationNames: ReadonlyMap<string, string>;
  entities: readonly EntitySummary[];
  loadingInitial: boolean;
  expandedKey: string;
  loadingOccKey: string;
  occurrences: ReadonlyMap<string, TranscriptEntity[]>;
}

export interface MentionsEntitiesCallbacks {
  onToggleEntity(key: string, entityNorm: string, entityType: string): void;
  onPlayAt(stationId: string, startedAtUtc: string): void;
  onSearchEntity(query: string): void;
  onNavigate(path: string): void;
}

export function renderMentionsEntitiesSection(
  props: MentionsEntitiesProps,
  cb: MentionsEntitiesCallbacks,
): TemplateResult {
  const {
    date,
    days,
    timezone,
    stationNames,
    entities,
    loadingInitial,
    expandedKey,
    loadingOccKey,
    occurrences,
  } = props;

  const title = days === 1 ? `Mentioned on ${date || 'Today'}` : `Mentioned (Last ${days} Days)`;

  let body: TemplateResult;
  if (loadingInitial) {
    body = html`<div class="empty-state">Loading mentions…</div>`;
  } else if (entities.length === 0) {
    body = html`
      <div class="empty-state">
        No entity mentions found in this window.<br />
        <span class="meta">
          Transcribed chunks extract mentions automatically, or click <strong>Re-index</strong>
          above to scan existing transcripts.
        </span>
      </div>
    `;
  } else {
    const maxCount = Math.max(1, ...entities.map((e) => e.mention_count));
    body = html`
      ${entities.map((ent) =>
        renderEntityRow(
          ent,
          { maxCount, timezone, stationNames, expandedKey, loadingOccKey, occurrences },
          cb,
        ),
      )}
    `;
  }

  return html`
    <section class="card">
      <div class="head-row">
        <div class="group">
          <h2 class="title-icon">${iconUsers} <span>${title}</span></h2>
          <details class="help-tip help-tip-inline">
            <summary aria-label="Entity extraction help" title="Entity extraction help">
              ${iconHelp}
            </summary>
            <div class="help-tip-body">
              <p>
                Entities are matched in priority order: configured Search Aliases, Whisper Glossary
                terms, then FR/EN name and acronym heuristics. Overlapping matches prefer the
                configured terms.
              </p>
            </div>
          </details>
        </div>
        <span class="meta">
          Click any person or organization to inspect timestamps &amp; jump to audio
        </span>
      </div>
      <div class="entity-list">${body}</div>
    </section>
  `;
}

function renderEntityRow(
  ent: EntitySummary,
  ctx: {
    maxCount: number;
    timezone: string;
    stationNames: ReadonlyMap<string, string>;
    expandedKey: string;
    loadingOccKey: string;
    occurrences: ReadonlyMap<string, TranscriptEntity[]>;
  },
  cb: MentionsEntitiesCallbacks,
): TemplateResult {
  const key = `${ent.entity_norm}|${ent.entity_type}`;
  const expanded = ctx.expandedKey === key;
  const pct = Math.max(6, Math.round((ent.mention_count / ctx.maxCount) * 100));
  const badgeTone = ent.entity_type === 'PERSON' ? 'blue' : 'green';
  const badgeLabel = ent.entity_type === 'PERSON' ? 'Person' : 'Org';
  const lastMs = Date.parse(ent.last_seen_utc);
  const lastClock = formatClock(lastMs, ctx.timezone, false);
  const stBadges = (ent.stations || []).map(
    (id) => html`<span class="badge muted">${ctx.stationNames.get(id) || id}</span>`,
  );

  let occPanel: TemplateResult | null = null;
  if (expanded) {
    const items = ctx.occurrences.get(key);
    const occBody =
      ctx.loadingOccKey === key || !items
        ? html`<div class="meta">Loading occurrences…</div>`
        : items.length === 0
          ? html`<div class="meta">No occurrences found.</div>`
          : html`
              ${items.map((o) => {
                const ms = Date.parse(o.started_at_utc);
                const d = formatDateISO(ms, ctx.timezone);
                const c = formatClock(ms, ctx.timezone, true);
                const stName = ctx.stationNames.get(o.station_id) || o.station_id;
                return html`
                  <div class="occ-item">
                    <div class="hit-head">
                      <div class="hit-meta">
                        <span class="badge blue">${stName}</span>
                        ${o.show_name ? html`<span class="hit-show">${o.show_name}</span>` : null}
                        <span class="hit-time">${d} ${c}</span>
                        <span class="badge muted">${o.source}</span>
                      </div>
                      <button
                        type="button"
                        class="btn sm primary"
                        @click=${() => cb.onPlayAt(o.station_id, o.started_at_utc)}
                      >
                        ${iconPlay} Play
                      </button>
                    </div>
                    <div class="hit-text">${unsafeHTML(highlightText(o.snippet, ent.entity_text))}</div>
                  </div>
                `;
              })}
            `;

    const speakerPath = ent.linked_speaker_id
      ? `/speakers?id=${encodeURIComponent(ent.linked_speaker_id)}`
      : '';

    occPanel = html`
      <div class="occ-panel">
        <div class="occ-actions">
          <span class="meta">Showing timestamped mentions in current window</span>
          <div class="group">
            ${
              speakerPath
                ? html`
                    <a
                      class="btn sm primary"
                      href=${speakerPath}
                      title=${`Open voice profile for ${ent.linked_speaker_label || ent.entity_text}`}
                      @click=${(e: Event) => {
                        e.preventDefault();
                        cb.onNavigate(speakerPath);
                      }}
                    >
                      ${iconMic} Voice Profile
                    </a>
                  `
                : null
            }
            <button type="button" class="btn sm" @click=${() => cb.onSearchEntity(ent.entity_text)}>
              ${iconSearch} Search all history
            </button>
          </div>
        </div>
        ${occBody}
      </div>
    `;
  }

  return html`
    <article class=${`entity-row ${expanded ? 'expanded' : ''}`}>
      <button
        type="button"
        class="entity-summary"
        aria-expanded=${expanded ? 'true' : 'false'}
        @click=${() => cb.onToggleEntity(key, ent.entity_norm, ent.entity_type)}
      >
        <div class="entity-top">
          <div class="entity-name-wrap">
            <span class=${`badge ${badgeTone}`}>${badgeLabel}</span>
            <span class="entity-name">${ent.entity_text}</span>
            ${
              ent.linked_speaker_id
                ? html`
                    <span
                      class="badge voice-pill"
                      title=${`Linked to voice profile: ${ent.linked_speaker_label || ent.entity_text}`}
                    >
                      ${iconMic} Voice
                    </span>
                  `
                : null
            }
          </div>
          <div class="entity-stations">
            ${stBadges}
            <span class="meta">Last ${lastClock}</span>
          </div>
        </div>
        <div class="entity-bar-row">
          <div class="bar">
            <div
              class=${`fill ${ent.entity_type === 'ORG' ? 'green' : ''}`}
              style=${`width:${pct}%`}
            ></div>
          </div>
          <span class="entity-count">
            ${ent.mention_count} mention${ent.mention_count === 1 ? '' : 's'}
          </span>
        </div>
        ${ent.sample_snippet ? html`<div class="entity-snippet">${ent.sample_snippet}</div>` : null}
      </button>
      ${occPanel}
    </article>
  `;
}
