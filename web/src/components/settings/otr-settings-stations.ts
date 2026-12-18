import { html, type TemplateResult } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import { type ShowConfig, type StationConfig, saveStations } from '../../api';
import { emit } from '../../dom';
import { iconHelp, iconPlus, iconTrash, iconUpload } from '../../icons';
import { OtrElement } from '../../lib/element';
import { bindHelpPopovers } from '../../lib/help-popover';
import { queryCache, queryKeys } from '../../lib/query';
import { sharedStyles } from '../../shared-styles';
import { settingsStyles } from './settings-styles';

interface ShowDraft extends ShowConfig {
  daysText: string;
}

interface StationDraft extends Omit<StationConfig, 'shows'> {
  priorityText: string;
  bitrateText: string;
  channelsText: string;
  shows: ShowDraft[];
}

interface FeedbackState {
  msg: string;
  isErr: boolean;
}

function toStationDraft(s: StationConfig): StationDraft {
  const priority = s.transcribe_priority || 5;
  return {
    ...s,
    enabled: s.enabled !== false,
    recording_mode: s.recording_mode === 'all' ? 'all' : 'scheduled_shows_only',
    transcribe: s.transcribe !== false,
    transcribe_priority: priority,
    priorityText: String(priority),
    bitrateText: s.bitrate_kbps ? String(s.bitrate_kbps) : '',
    channelsText: s.channels ? String(s.channels) : '',
    shows: (s.shows || []).map((sh) => ({
      ...sh,
      days: [...(sh.days || [])],
      daysText: (sh.days || []).join(', '),
      record: sh.record !== false,
    })),
  };
}

function parsePositiveInt(raw: string): number | undefined {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

const ALLOWED_STREAM_PROTOCOLS = new Set(['http:', 'https:', 'rtmp:', 'rtmps:', 'rtsp:']);

export function validateStationDrafts(stations: readonly StationDraft[]): string | null {
  for (let i = 0; i < stations.length; i++) {
    const st = stations[i];
    const label = st.name.trim() || st.id.trim() || `Station #${i + 1}`;
    const rawUrl = st.stream_url.trim();
    if (!rawUrl) {
      return `${label} needs a stream URL before saving.`;
    }
    try {
      const parsed = new URL(rawUrl);
      if (!ALLOWED_STREAM_PROTOCOLS.has(parsed.protocol)) {
        return `${label} stream URL must use http://, https://, rtmp://, or rtsp://.`;
      }
    } catch {
      return `${label} has an invalid stream URL.`;
    }
  }
  return null;
}

export class OtrSettingsStations extends OtrElement {
  private stations: StationDraft[] = [];
  private dirty = false;
  private saving = false;
  private feedback: FeedbackState | null = null;

  constructor() {
    super([sharedStyles, settingsStyles]);
  }

  public get isDirty(): boolean {
    return this.dirty;
  }

  public setData(stations: StationConfig[]): void {
    this.stations = stations.map(toStationDraft);
    this.setDirty(false);
    this.renderView();
  }

  protected onConnect(): void {
    bindHelpPopovers(this.root, this.signal);
    this.renderView();
  }

  private setDirty(next: boolean): void {
    if (this.dirty === next) return;
    this.dirty = next;
    emit(this, 'dirty-change', { tab: 'stations', dirty: next });
  }

  private markDirty(): void {
    this.setDirty(true);
  }

  private addStation(): void {
    this.stations = [
      ...this.stations,
      toStationDraft({
        id: `station-${this.stations.length + 1}`,
        name: 'New Station',
        stream_url: '',
        enabled: true,
        recording_mode: 'scheduled_shows_only',
        transcribe: true,
        transcribe_priority: 5,
        shows: [],
      }),
    ];
    this.markDirty();
    this.renderView();
  }

  private removeStation(idx: number): void {
    const st = this.stations[idx];
    const label = st?.name || st?.id || 'this station';
    if (!window.confirm(`Remove "${label}" and its show schedules?`)) return;
    this.stations.splice(idx, 1);
    this.markDirty();
    this.renderView();
  }

  private addShow(stIdx: number): void {
    const st = this.stations[stIdx];
    if (!st) return;
    st.shows.push({
      id: `show-${st.shows.length + 1}`,
      name: 'New Show',
      days: ['weekdays'],
      daysText: 'weekdays',
      start: '06:00',
      end: '09:00',
      record: true,
    });
    this.markDirty();
    this.renderView();
  }

  private removeShow(stIdx: number, shIdx: number): void {
    this.stations[stIdx]?.shows.splice(shIdx, 1);
    this.markDirty();
    this.renderView();
  }

  private normalizeStationsForSave(): StationConfig[] {
    return this.stations.map((s) => {
      const priority = parsePositiveInt(s.priorityText) ?? 5;
      const bitrate = parsePositiveInt(s.bitrateText);
      const channels = parsePositiveInt(s.channelsText);
      const out: StationConfig = {
        id: s.id.trim(),
        name: s.name.trim(),
        stream_url: s.stream_url.trim(),
        enabled: s.enabled !== false,
        recording_mode: s.recording_mode === 'all' ? 'all' : 'scheduled_shows_only',
        transcribe: s.transcribe !== false,
        transcribe_priority: priority,
        shows: s.shows.map((sh) => ({
          id: sh.id.trim(),
          name: sh.name.trim(),
          days: sh.daysText
            .split(',')
            .map((d) => d.trim())
            .filter(Boolean),
          start: sh.start.trim(),
          end: sh.end.trim(),
          record: sh.record !== false,
        })),
      };
      if (bitrate) out.bitrate_kbps = bitrate;
      if (channels) out.channels = channels;
      if (s.language?.trim()) out.language = s.language.trim();
      if (s.headers && Object.keys(s.headers).length > 0) out.headers = s.headers;
      return out;
    });
  }

  private async handleSave(): Promise<void> {
    if (this.saving) return;
    const validationErr = validateStationDrafts(this.stations);
    if (validationErr) {
      this.feedback = { msg: `Validation / save error: ${validationErr}`, isErr: true };
      this.renderView();
      return;
    }

    const payload = this.normalizeStationsForSave();
    this.saving = true;
    this.renderView();
    try {
      const res = await saveStations(payload);
      queryCache.invalidate(queryKeys.settings);
      queryCache.invalidate(queryKeys.status);
      queryCache.invalidate(queryKeys.shows);
      queryCache.invalidate(queryKeys.mentionsRoot);
      queryCache.invalidate(queryKeys.speakers);
      this.setDirty(false);
      this.feedback = {
        msg: `Saved ${res.count} station(s) and live-reloaded active recorders.`,
        isErr: false,
      };
      emit(this, 'settings-saved', { source: 'stations' });
    } catch (err) {
      this.feedback = {
        msg: `Validation / save error: ${(err as Error).message}`,
        isErr: true,
      };
    } finally {
      this.saving = false;
      this.renderView();
    }
  }

  protected render(): TemplateResult {
    return html`
      <section class="card">
        <div class="head-row">
          <div class="group">
            <h2>Stations &amp; Show Schedules</h2>
            <details class="help-tip help-tip-inline">
              <summary aria-label="Settings concepts help" title="Settings concepts help">
                ${iconHelp}
              </summary>
              <div class="help-tip-body">
                <p>
                  <strong>Whisper Glossary</strong> biases speech-to-text spelling for configured
                  terms on new audio.
                </p>
                <p>
                  <strong>Search Aliases</strong> expands Search queries and unifies entity
                  mentions. <strong>Watchlist Rules</strong> log matching hits and can send email
                  alerts.
                </p>
              </div>
            </details>
          </div>
          <div class="group">
            <button type="button" class="btn sm" @click=${() => this.addStation()}>
              ${iconPlus} Add Station
            </button>
            <button
              type="button"
              class="btn sm primary"
              ?disabled=${this.saving}
              @click=${() => void this.handleSave()}
            >
              ${
                this.saving
                  ? 'Saving…'
                  : this.dirty
                    ? 'Save & Reload Recorders *'
                    : 'Save & Reload Recorders'
              }
            </button>
          </div>
        </div>
        <div
          class=${`feedback ${this.feedback ? (this.feedback.isErr ? 'err' : 'ok') : ''}`}
          style="margin-bottom:0.65rem;"
          role="status"
          aria-live="polite"
        >
          ${this.feedback?.msg ?? ''}
        </div>
        <div class="station-list">
          ${
            this.stations.length === 0
              ? html`
                  <div class="empty-guide">
                    <div class="empty-guide-copy">
                      <span class="empty-guide-title">No stations configured</span>
                      <span class="empty-guide-desc">
                        Add your first station or import an existing YAML settings backup.
                      </span>
                    </div>
                    <div class="group">
                      <button
                        type="button"
                        class="btn sm primary"
                        @click=${() => this.addStation()}
                      >
                        ${iconPlus} Add a station
                      </button>
                      <button
                        type="button"
                        class="btn sm"
                        @click=${() => emit(this, 'request-import-yaml', {})}
                      >
                        ${iconUpload} Import YAML
                      </button>
                    </div>
                  </div>
                `
              : this.stations.map((st, idx) => this.renderStationCard(st, idx))
          }
        </div>
      </section>
    `;
  }

  private renderStationCard(st: StationDraft, idx: number): TemplateResult {
    return html`
      <div class="station-card">
        <div class="station-top">
          <span class="station-title">${st.name.trim() || st.id.trim() || 'New Station'}</span>
          <button
            type="button"
            class="btn sm danger"
            @click=${() => this.removeStation(idx)}
          >
            ${iconTrash} Remove
          </button>
        </div>

        <div class="field-grid">
          <label class="field">
            ID (slug)
            <input
              type="text"
              .value=${live(st.id)}
              placeholder="station-id"
              @input=${(e: Event) => {
                st.id = (e.target as HTMLInputElement).value;
                this.markDirty();
                this.renderView();
              }}
            />
          </label>
          <label class="field">
            Display Name
            <input
              type="text"
              .value=${live(st.name)}
              placeholder="Station Name"
              @input=${(e: Event) => {
                st.name = (e.target as HTMLInputElement).value;
                this.markDirty();
                this.renderView();
              }}
            />
          </label>
          <label class="field wide">
            Stream URL (Icecast / HLS .m3u8)
            <input
              type="url"
              .value=${live(st.stream_url)}
              placeholder="https://example.com/stream.m3u8"
              @input=${(e: Event) => {
                st.stream_url = (e.target as HTMLInputElement).value;
                this.markDirty();
                this.renderView();
              }}
            />
          </label>
          <label class="field">
            Recording Mode
            <select
              .value=${live(st.recording_mode === 'all' ? 'all' : 'scheduled_shows_only')}
              @change=${(e: Event) => {
                st.recording_mode = (e.target as HTMLSelectElement).value as
                  | 'all'
                  | 'scheduled_shows_only';
                this.markDirty();
                this.renderView();
              }}
            >
              <option value="scheduled_shows_only" .selected=${live(st.recording_mode !== 'all')}>
                Scheduled Shows Only
              </option>
              <option value="all" .selected=${live(st.recording_mode === 'all')}>24/7 (All)</option>
            </select>
          </label>
          <div class="field">
            <div class="field-label-row">
              <label for=${`language-${idx}`}>Whisper Language</label>
              <details class="help-tip help-tip-inline">
                <summary aria-label="Whisper language syntax help" title="Whisper language syntax help">
                  ${iconHelp}
                </summary>
                <div class="help-tip-body">
                  <p>
                    Use a language code such as <code>fr</code>, <code>en</code>, or
                    <code>es</code>, or use <code>&lt;|auto|&gt;</code> to let Whisper detect it.
                    Leave blank to use the worker default.
                  </p>
                </div>
              </details>
            </div>
            <input
              id=${`language-${idx}`}
              type="text"
              .value=${live(st.language || '')}
              placeholder="default (auto)"
              @input=${(e: Event) => {
                st.language = (e.target as HTMLInputElement).value || undefined;
                this.markDirty();
                this.renderView();
              }}
            />
          </div>
          <label class="field">
            Transcribe Priority (1–10)
            <input
              type="number"
              min="1"
              max="10"
              .value=${live(st.priorityText)}
              @input=${(e: Event) => {
                st.priorityText = (e.target as HTMLInputElement).value;
                this.markDirty();
                this.renderView();
              }}
            />
          </label>
          <label class="field">
            Bitrate Override (kbps)
            <input
              type="number"
              min="0"
              max="320"
              .value=${live(st.bitrateText)}
              placeholder="default (32)"
              @input=${(e: Event) => {
                st.bitrateText = (e.target as HTMLInputElement).value;
                this.markDirty();
                this.renderView();
              }}
            />
          </label>
          <label class="field">
            Channels Override
            <input
              type="number"
              min="0"
              max="2"
              .value=${live(st.channelsText)}
              placeholder="default (1)"
              @input=${(e: Event) => {
                st.channelsText = (e.target as HTMLInputElement).value;
                this.markDirty();
                this.renderView();
              }}
            />
          </label>
        </div>

        <div class="checks">
          <label class="check">
            <input
              type="checkbox"
              .checked=${live(st.enabled !== false)}
              @change=${(e: Event) => {
                st.enabled = (e.target as HTMLInputElement).checked;
                this.markDirty();
                this.renderView();
              }}
            />
            Recording Enabled
          </label>
          <label class="check">
            <input
              type="checkbox"
              .checked=${live(st.transcribe !== false)}
              @change=${(e: Event) => {
                st.transcribe = (e.target as HTMLInputElement).checked;
                this.markDirty();
                this.renderView();
              }}
            />
            Transcribe Audio
          </label>
        </div>

        <div class="shows-box">
          <div class="head-row" style="margin-bottom:0.4rem;">
            <div class="meta field-label-row">
              <strong>Show Schedules</strong>
              <span>(days: weekdays, weekends, daily, mon..sun)</span>
              <details class="help-tip help-tip-inline">
                <summary aria-label="Show schedule days help" title="Show schedule days help">
                  ${iconHelp}
                </summary>
                <div class="help-tip-body">
                  <p>
                    Enter <code>daily</code>, <code>weekdays</code>, <code>weekends</code>, or
                    individual days <code>mon</code> through <code>sun</code>. Separate multiple
                    days with commas.
                  </p>
                </div>
              </details>
            </div>
            <button type="button" class="btn sm" @click=${() => this.addShow(idx)}>
              ${iconPlus} Add Show
            </button>
          </div>
          <table class="shows-table">
            <thead>
              <tr>
                <th>Show ID</th>
                <th>Show Name</th>
                <th>Days</th>
                <th>Start</th>
                <th>End</th>
                <th>Record</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              ${st.shows.map(
                (sh, sIdx) => html`
                  <tr>
                    <td>
                      <input
                        type="text"
                        .value=${live(sh.id)}
                        placeholder="morning-show"
                        aria-label="Show ID"
                        @input=${(e: Event) => {
                          sh.id = (e.target as HTMLInputElement).value;
                          this.markDirty();
                          this.renderView();
                        }}
                      />
                    </td>
                    <td>
                      <input
                        type="text"
                        .value=${live(sh.name)}
                        placeholder="Morning Show"
                        aria-label="Show Name"
                        @input=${(e: Event) => {
                          sh.name = (e.target as HTMLInputElement).value;
                          this.markDirty();
                          this.renderView();
                        }}
                      />
                    </td>
                    <td>
                      <input
                        type="text"
                        .value=${live(sh.daysText)}
                        placeholder="weekdays"
                        aria-label="Days"
                        @input=${(e: Event) => {
                          sh.daysText = (e.target as HTMLInputElement).value;
                          this.markDirty();
                          this.renderView();
                        }}
                      />
                    </td>
                    <td>
                      <input
                        type="time"
                        .value=${live(sh.start)}
                        aria-label="Start time"
                        @input=${(e: Event) => {
                          sh.start = (e.target as HTMLInputElement).value;
                          this.markDirty();
                          this.renderView();
                        }}
                      />
                    </td>
                    <td>
                      <input
                        type="time"
                        .value=${live(sh.end)}
                        aria-label="End time"
                        @input=${(e: Event) => {
                          sh.end = (e.target as HTMLInputElement).value;
                          this.markDirty();
                          this.renderView();
                        }}
                      />
                    </td>
                    <td style="text-align:center;">
                      <input
                        type="checkbox"
                        .checked=${live(sh.record !== false)}
                        aria-label="Record show"
                        @change=${(e: Event) => {
                          sh.record = (e.target as HTMLInputElement).checked;
                          this.markDirty();
                          this.renderView();
                        }}
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        class="btn sm danger"
                        title="Remove show"
                        aria-label="Remove show"
                        @click=${() => this.removeShow(idx, sIdx)}
                      >
                        ${iconTrash}
                      </button>
                    </td>
                  </tr>
                `,
              )}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }
}

customElements.define('otr-settings-stations', OtrSettingsStations);
