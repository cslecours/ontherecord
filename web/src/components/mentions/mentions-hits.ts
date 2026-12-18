import { html, type TemplateResult } from 'lit-html';
import { unsafeHTML } from 'lit-html/directives/unsafe-html.js';
import type { WatchlistHit } from '../../api';
import { iconBell, iconHelp, iconMic, iconPlay } from '../../icons';
import { formatClock, formatDateISO } from '../../lib/format';
import { highlightText } from '../../transcript-layout';

export type HitKindFilter = '' | 'term' | 'speaker' | 'semantic';

export interface MentionsHitsProps {
  allHits: readonly WatchlistHit[];
  filteredHits: readonly WatchlistHit[] | null;
  hitKindFilter: HitKindFilter;
  loadingInitial: boolean;
  loadingHits: boolean;
  watchlistRuleCount: number | null;
  timezone: string;
  stationNames: ReadonlyMap<string, string>;
}

export interface MentionsHitsCallbacks {
  onKindChange(kind: HitKindFilter): void;
  onPlayAt(stationId: string, startedAtUtc: string): void;
  onNavigate(path: string): void;
}

const HIT_KINDS: ReadonlyArray<{ value: HitKindFilter; label: string }> = [
  { value: '', label: 'All' },
  { value: 'term', label: 'Keyword' },
  { value: 'speaker', label: 'Voice' },
  { value: 'semantic', label: 'Semantic' },
];

export function renderMentionsHitsSection(
  props: MentionsHitsProps,
  cb: MentionsHitsCallbacks,
): TemplateResult {
  const {
    allHits,
    filteredHits,
    hitKindFilter,
    loadingInitial,
    loadingHits,
    watchlistRuleCount,
    timezone,
    stationNames,
  } = props;

  const hits = hitKindFilter
    ? (filteredHits ?? allHits.filter((h) => (h.match_kind || 'term') === hitKindFilter))
    : allHits;

  const countText =
    hitKindFilter && hits.length !== allHits.length && hits.length <= allHits.length
      ? `${hits.length} / ${allHits.length}`
      : String(hits.length);

  const onNavClick = (path: string) => (e: Event) => {
    e.preventDefault();
    cb.onNavigate(path);
  };

  let body: TemplateResult;
  if (loadingInitial || (loadingHits && filteredHits === null)) {
    body = html`<div class="meta">Loading watchlist hits…</div>`;
  } else if (!hitKindFilter && allHits.length === 0) {
    body =
      watchlistRuleCount === 0
        ? html`
            <div class="empty-guide">
              <div class="empty-guide-copy">
                <span class="empty-guide-title">No watchlist rules yet</span>
                <span class="empty-guide-desc">
                  Example: track “Example Authority” and “outage” with a 30-minute email cooldown.
                  Add the example as a draft in Settings, then save it when ready.
                </span>
              </div>
              <a
                class="btn sm primary"
                href="/settings?tab=intel&example=watchlist"
                @click=${onNavClick('/settings?tab=intel&example=watchlist')}
              >
                Add example rule
              </a>
            </div>
          `
        : html`
            <div class="empty-inline">
              <span>
                No watchlist hits in this window. Add tracked keywords, speakers, or semantic
                concepts in Settings to log hits and trigger SMTPS alerts.
              </span>
              <a
                class="btn sm"
                href="/settings?tab=intel"
                @click=${onNavClick('/settings?tab=intel')}
              >
                Configure Watchlist
              </a>
            </div>
          `;
  } else if (hits.length === 0) {
    const kindLabel =
      hitKindFilter === 'term'
        ? 'keyword'
        : hitKindFilter === 'speaker'
          ? 'voice'
          : hitKindFilter === 'semantic'
            ? 'semantic'
            : '';
    body = html`<div class="empty-inline"><span>No ${kindLabel} watchlist hits in this window.</span></div>`;
  } else {
    body = html`${hits.map((h) => renderHitCard(h, timezone, stationNames, cb))}`;
  }

  return html`
    <section class="card">
      <div class="head-row">
        <div class="group">
          <h2 class="title-icon">${iconBell} Watchlist Hits (<span>${countText}</span>)</h2>
          <details class="help-tip help-tip-inline">
            <summary aria-label="Watchlist cooldown help" title="Watchlist cooldown help">
              ${iconHelp}
            </summary>
            <div class="help-tip-body">
              <p>
                Every matching segment is logged. The cooldown suppresses repeat email alerts for
                the same rule and station; it does not hide Mentions or stop hit logging.
              </p>
            </div>
          </details>
        </div>
        <div class="group">
          <div class="seg-group" role="group" aria-label="Watchlist match type">
            ${HIT_KINDS.map(
              (k) => html`
                <button
                  type="button"
                  class=${`seg-btn ${hitKindFilter === k.value ? 'active' : ''}`}
                  @click=${() => cb.onKindChange(k.value)}
                >
                  ${k.label}
                </button>
              `,
            )}
          </div>
          <a
            class="btn sm"
            href="/settings?tab=intel"
            @click=${onNavClick('/settings?tab=intel')}
          >
            Manage Rules
          </a>
        </div>
      </div>
      <div class="hits-list">${body}</div>
    </section>
  `;
}

function renderHitCard(
  h: WatchlistHit,
  timezone: string,
  stationNames: ReadonlyMap<string, string>,
  cb: MentionsHitsCallbacks,
): TemplateResult {
  const startMs = Date.parse(h.started_at_utc);
  const dateStr = formatDateISO(startMs, timezone);
  const clockStr = formatClock(startMs, timezone, true);
  const stName = stationNames.get(h.station_id) || h.station_id;
  const kind = h.match_kind || 'term';
  const scorePct = h.match_score ? Math.round(h.match_score * 100) : 0;

  let kindBadge = html`<span class="badge muted">Keyword</span>`;
  if (kind === 'speaker') {
    const spkPath = h.speaker_id ? `/speakers?id=${encodeURIComponent(h.speaker_id)}` : '';
    kindBadge = spkPath
      ? html`
          <a
            class="badge voice-pill"
            href=${spkPath}
            title="Open voice profile"
            @click=${(e: Event) => {
              e.preventDefault();
              cb.onNavigate(spkPath);
            }}
          >
            ${iconMic} Voice: ${h.matched_term}${scorePct > 0 ? ` · ${scorePct}%` : ''}
          </a>
        `
      : html`<span class="badge voice-pill">${iconMic} Voice: ${h.matched_term}</span>`;
  } else if (kind === 'semantic') {
    const concept = (h.matched_term || '').trim();
    const conceptShort = concept.length > 42 ? `${concept.slice(0, 41)}…` : concept;
    kindBadge = html`
      <span
        class="badge green"
        title=${concept ? `Concept: ${concept}` : 'Semantic concept match'}
      >
        Semantic${scorePct > 0 ? ` ${scorePct}%` : ''}${conceptShort ? ` · ${conceptShort}` : ''}
      </span>
    `;
  }

  return html`
    <article class="hit-card">
      <div class="hit-head">
        <div class="hit-meta">
          <span class="badge amber">${h.rule_name}</span>
          ${kindBadge}
          <span class="badge blue">${stName}</span>
          ${h.show_name ? html`<span class="hit-show">${h.show_name}</span>` : null}
          <span class="hit-time">${dateStr} ${clockStr}</span>
          <span class=${`badge ${h.notified ? 'green' : 'muted'}`}>
            ${h.notified ? 'Emailed' : 'Logged'}
          </span>
        </div>
        <button
          type="button"
          class="btn sm primary"
          @click=${() => cb.onPlayAt(h.station_id, h.started_at_utc)}
        >
          ${iconPlay} Play
        </button>
      </div>
      <div class="hit-text">
        ${kind === 'term' ? unsafeHTML(highlightText(h.snippet, h.matched_term)) : h.snippet}
      </div>
    </article>
  `;
}
