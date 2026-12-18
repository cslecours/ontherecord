import { html, type TemplateResult } from 'lit-html';
import type { StoriesResponse, StoryCluster } from '../../api';
import { iconHelp, iconPlay, iconRadio, iconSearch } from '../../icons';
import { formatClock, formatDateISO } from '../../lib/format';

export interface MentionsStoriesProps {
  date: string;
  days: number;
  timezone: string;
  stationFilter: string;
  stationNames: ReadonlyMap<string, string>;
  storyMinStations: 1 | 2;
  loading: boolean;
  error: string;
  data: StoriesResponse | null;
  expandedStorySpans: ReadonlySet<string>;
}

export interface MentionsStoriesCallbacks {
  onScopeChange(minStations: 1 | 2): void;
  onRetry(): void;
  onToggleSpans(storyId: string): void;
  onPlayAt(stationId: string, startedAtUtc: string): void;
  onSearchEntity(query: string): void;
}

export function renderMentionsStoriesSection(
  props: MentionsStoriesProps,
  cb: MentionsStoriesCallbacks,
): TemplateResult {
  const {
    date,
    days,
    timezone,
    stationFilter,
    stationNames,
    storyMinStations,
    loading,
    error,
    data,
    expandedStorySpans,
  } = props;

  const title = days === 1 ? `Story Radar · ${date || 'Today'}` : `Story Radar (Last ${days}d)`;
  const stories: StoryCluster[] = data?.stories || [];
  const countText = loading ? '…' : error ? '—' : String(stories.length);
  const singleStation = Boolean(stationFilter);
  const effectiveMin = singleStation ? 1 : storyMinStations;

  let body: TemplateResult;
  if (loading) {
    body = html`<div class="meta">Clustering embedded coverage…</div>`;
  } else if (error) {
    body = html`
      <div class="empty-inline story-error">
        <span>Failed to load Story Radar: ${error}</span>
        <button type="button" class="btn sm" @click=${() => cb.onRetry()}>Retry</button>
      </div>
    `;
  } else if (data && !data.semantic_available) {
    body = html`
      <div class="empty-inline">
        <span>
          Enable semantic embeddings (<code>services/embedder</code>) to automatically cluster
          shared stories across stations—no external LLM required.
        </span>
      </div>
    `;
  } else if (stories.length === 0) {
    const analyzed = data?.analyzed_windows || 0;
    const msg =
      analyzed === 0
        ? 'No embedded transcript windows in this date range yet.'
        : !stationFilter && storyMinStations > 1
          ? `Analyzed ${analyzed.toLocaleString()} windows — no stories spanned 2+ stations in this window. Try switching to “All (1+)”.`
          : `Analyzed ${analyzed.toLocaleString()} windows — no recurring story clusters found in this window.`;
    body = html`<div class="empty-inline"><span>${msg}</span></div>`;
  } else {
    body = html`
      ${stories.map((story) =>
        renderStoryCard(story, { days, timezone, stationNames, expandedStorySpans }, cb),
      )}
    `;
  }

  return html`
    <section class="card">
      <div class="head-row">
        <div class="group">
          <h2 class="title-icon">${iconRadio} <span>${title}</span> (<span>${countText}</span>)</h2>
          <details class="help-tip help-tip-inline">
            <summary aria-label="Story Radar help" title="Story Radar help">${iconHelp}</summary>
            <div class="help-tip-body">
              <p>
                Automatically clusters embedded transcript passages by cosine similarity across
                stations and labels each cluster using NER entities and distinctive keyphrases—zero
                external LLM required.
              </p>
            </div>
          </details>
        </div>
        <div class="seg-group" role="group" aria-label="Story scope">
          <button
            type="button"
            class=${`seg-btn ${effectiveMin === 2 ? 'active' : ''}`}
            ?disabled=${singleStation}
            title=${singleStation ? 'Clear station filter to compare across 2+ stations' : ''}
            @click=${() => cb.onScopeChange(2)}
          >
            Cross-Station (2+)
          </button>
          <button
            type="button"
            class=${`seg-btn ${effectiveMin === 1 ? 'active' : ''}`}
            @click=${() => cb.onScopeChange(1)}
          >
            All (1+)
          </button>
        </div>
      </div>
      <div class="stories-list">${body}</div>
    </section>
  `;
}

function renderStoryCard(
  story: StoryCluster,
  ctx: {
    days: number;
    timezone: string;
    stationNames: ReadonlyMap<string, string>;
    expandedStorySpans: ReadonlySet<string>;
  },
  cb: MentionsStoriesCallbacks,
): TemplateResult {
  const firstMs = Date.parse(story.first_seen_utc);
  const lastMs = Date.parse(story.last_seen_utc);
  const timeRange =
    Number.isFinite(firstMs) && Number.isFinite(lastMs)
      ? `${formatClock(firstMs, ctx.timezone, false)}–${formatClock(lastMs, ctx.timezone, false)}`
      : '';
  const searchTerm = story.entities[0] || story.keywords[0] || story.title;
  const maxCollapsedSpans = 8;
  const spansExpanded = ctx.expandedStorySpans.has(story.id);
  const visibleSpans = spansExpanded ? story.spans : story.spans.slice(0, maxCollapsedSpans);
  const hiddenCount = story.spans.length - visibleSpans.length;

  return html`
    <article class="story-card">
      <div class="story-head">
        <div class="story-title-group">
          <h3 class="story-title">${story.title}</h3>
          <div class="story-meta">
            <span class="badge blue">
              ${story.station_count} station${story.station_count === 1 ? '' : 's'}
            </span>
            <span class="badge muted">
              ${story.span_count} segment${story.span_count === 1 ? '' : 's'}
            </span>
            ${timeRange ? html`<span class="meta">${timeRange}</span>` : null}
          </div>
        </div>
        <button type="button" class="btn sm" @click=${() => cb.onSearchEntity(searchTerm)}>
          ${iconSearch} Search
        </button>
      </div>

      ${
        story.entities.length > 0 || story.keywords.length > 0
          ? html`
              <div class="story-tags">
                ${story.entities.map((e) => html`<span class="badge blue">${e}</span>`)}
                ${story.keywords.map((k) => html`<span class="badge muted">${k}</span>`)}
              </div>
            `
          : null
      }

      ${
        story.summary_excerpt ? html`<p class="story-excerpt">“${story.summary_excerpt}”</p>` : null
      }

      <div class="story-spans" role="list" aria-label="Station coverage timestamps">
        ${visibleSpans.map((sp) => {
          const ms = Date.parse(sp.started_at_utc);
          const clock = Number.isFinite(ms) ? formatClock(ms, ctx.timezone, false) : '';
          const dateLabel =
            ctx.days > 1 && Number.isFinite(ms)
              ? `${formatDateISO(ms, ctx.timezone).slice(5)} `
              : '';
          const stName = ctx.stationNames.get(sp.station_id) || sp.station_id;
          const tip = [stName, sp.show_name, sp.excerpt].filter(Boolean).join(' · ');
          return html`
            <button
              type="button"
              class="story-span-btn"
              title=${tip}
              @click=${() => cb.onPlayAt(sp.station_id, sp.started_at_utc)}
            >
              ${iconPlay}
              <strong>${stName}</strong>
              ${sp.show_name ? html`<span class="story-span-show">${sp.show_name}</span>` : null}
              <span class="story-span-time">${dateLabel}${clock}</span>
            </button>
          `;
        })}
        ${
          story.spans.length > maxCollapsedSpans
            ? html`
                <button
                  type="button"
                  class="story-span-btn story-span-more"
                  aria-expanded=${spansExpanded ? 'true' : 'false'}
                  @click=${() => cb.onToggleSpans(story.id)}
                >
                  ${spansExpanded ? 'Show fewer' : `+${hiddenCount} more`}
                </button>
              `
            : null
        }
      </div>
    </article>
  `;
}
