import {
  fetchSettings,
  importSettingsYAML,
  saveGlossary,
  saveStations,
  type ShowConfig,
  type StationConfig,
} from '../api';
import { esc } from '../dom';
import { iconDownload, iconPlus, iconTrash, iconUpload } from '../icons';
import { createSheet, sharedStyles } from '../shared-styles';

const settingsSheet = createSheet(`
  :host { display: block; }
  .header-row {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.75rem;
    margin-bottom: 0.85rem;
  }
  .header-row h2 { margin: 0; }
  .feedback { min-height: 1.25rem; font-size: 0.84rem; }
  textarea.glossary-box {
    width: 100%;
    min-height: 140px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.85rem;
    line-height: 1.45;
    resize: vertical;
  }
  .station-list { display: grid; gap: 0.9rem; }
  .station-card {
    background: #0f141e;
    border: 1px solid var(--border, #262f42);
    border-radius: 10px;
    padding: 0.95rem 1rem;
  }
  .station-top {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.6rem;
    margin-bottom: 0.75rem;
  }
  .station-title { font-weight: 700; font-size: 0.98rem; color: #f8fafc; }
  .field-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
    gap: 0.65rem;
    margin-bottom: 0.75rem;
  }
  .field { display: flex; flex-direction: column; gap: 0.25rem; }
  .field.wide { grid-column: span 2; }
  @media (max-width: 720px) { .field.wide { grid-column: span 1; } }
  .field label {
    font-size: 0.73rem;
    color: var(--muted, #8c96ad);
    text-transform: uppercase;
    letter-spacing: 0.05em;
    font-weight: 600;
  }
  .checks { display: flex; flex-wrap: wrap; gap: 1rem; align-items: center; margin-bottom: 0.85rem; }
  .check {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    font-size: 0.85rem;
    cursor: pointer;
    color: #cbd5e1;
  }
  .shows-box {
    margin-top: 0.6rem;
    padding-top: 0.65rem;
    border-top: 1px solid var(--border, #262f42);
  }
  .shows-table input[type="text"], .shows-table input[type="time"] {
    width: 100%;
    padding: 0.3rem 0.45rem;
    font-size: 0.82rem;
  }
  .shows-table th, .shows-table td { padding: 0.38rem 0.35rem; }
  input[type="file"] { display: none; }
`);

export class OtrSettings extends HTMLElement {
  private root: ShadowRoot;
  private stations: StationConfig[] = [];
  private glossary: string[] = [];

  constructor() {
    super();
    this.root = this.attachShadow({ mode: 'open' });
    this.root.adoptedStyleSheets = [sharedStyles, settingsSheet];
  }

  connectedCallback(): void {
    this.renderShell();
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const data = await fetchSettings();
      this.stations = (data.stations || []).map((s) => ({
        ...s,
        enabled: s.enabled !== false,
        transcribe: s.transcribe !== false,
        transcribe_priority: s.transcribe_priority || 5,
        shows: (s.shows || []).map((sh) => ({ ...sh, record: sh.record !== false })),
      }));
      this.glossary = data.glossary || [];
      this.renderGlossary();
      this.renderStations();
    } catch (err) {
      this.setFeedback('#global-feedback', `Failed to load settings: ${(err as Error).message}`, true);
    }
  }

  private setFeedback(selector: string, msg: string, isErr = false): void {
    const el = this.root.querySelector<HTMLElement>(selector);
    if (!el) return;
    el.className = `feedback ${isErr ? 'err' : 'ok'}`;
    el.textContent = msg;
  }

  private renderGlossary(): void {
    const ta = this.root.querySelector<HTMLTextAreaElement>('#glossary-input');
    const count = this.root.querySelector<HTMLElement>('#glossary-count');
    if (ta) ta.value = this.glossary.join('\n');
    if (count) count.textContent = `${this.glossary.length} term${this.glossary.length === 1 ? '' : 's'}`;
  }

  private collectStationsFromDOM(): StationConfig[] {
    const cards = Array.from(this.root.querySelectorAll<HTMLElement>('.station-card'));
    return cards.map((card, i) => {
      const existing = this.stations[i];
      const val = (sel: string) => card.querySelector<HTMLInputElement | HTMLSelectElement>(sel)!.value.trim();
      const checked = (sel: string) => card.querySelector<HTMLInputElement>(sel)!.checked;
      const num = (sel: string) => {
        const n = Number(val(sel));
        return Number.isFinite(n) ? n : 0;
      };

      const shows: ShowConfig[] = Array.from(card.querySelectorAll<HTMLTableRowElement>('tbody tr[data-show-row]')).map(
        (tr) => {
          const daysRaw = tr.querySelector<HTMLInputElement>('[data-f="days"]')!.value;
          const days = daysRaw
            .split(',')
            .map((d) => d.trim())
            .filter(Boolean);
          return {
            id: tr.querySelector<HTMLInputElement>('[data-f="id"]')!.value.trim(),
            name: tr.querySelector<HTMLInputElement>('[data-f="name"]')!.value.trim(),
            days,
            start: tr.querySelector<HTMLInputElement>('[data-f="start"]')!.value.trim(),
            end: tr.querySelector<HTMLInputElement>('[data-f="end"]')!.value.trim(),
            record: tr.querySelector<HTMLInputElement>('[data-f="record"]')!.checked,
          };
        },
      );

      const st: StationConfig = {
        id: val('[data-f="id"]'),
        name: val('[data-f="name"]'),
        stream_url: val('[data-f="stream_url"]'),
        enabled: checked('[data-f="enabled"]'),
        recording_mode: val('[data-f="recording_mode"]') as 'all' | 'scheduled_shows_only',
        transcribe: checked('[data-f="transcribe"]'),
        transcribe_priority: num('[data-f="transcribe_priority"]') || 5,
        shows,
      };
      const bitrate = num('[data-f="bitrate_kbps"]');
      if (bitrate > 0) st.bitrate_kbps = bitrate;
      const channels = num('[data-f="channels"]');
      if (channels > 0) st.channels = channels;
      const lang = val('[data-f="language"]');
      if (lang) st.language = lang;
      if (existing?.headers && Object.keys(existing.headers).length > 0) {
        st.headers = existing.headers;
      }
      return st;
    });
  }

  private renderStations(): void {
    const list = this.root.querySelector<HTMLDivElement>('#station-list')!;
    if (this.stations.length === 0) {
      list.innerHTML = `<p class="meta">No stations configured yet. Add a station below or import a YAML backup.</p>`;
      return;
    }

    list.innerHTML = this.stations
      .map(
        (st, idx) => `
        <div class="station-card" data-st-idx="${idx}">
          <div class="station-top">
            <span class="station-title">${esc(st.name || st.id || 'New Station')}</span>
            <button type="button" class="btn sm danger" data-remove-station="${idx}">${iconTrash} Remove</button>
          </div>

          <div class="field-grid">
            <div class="field">
              <label>ID (slug)</label>
              <input type="text" data-f="id" value="${esc(st.id)}" placeholder="station-id" />
            </div>
            <div class="field">
              <label>Display Name</label>
              <input type="text" data-f="name" value="${esc(st.name)}" placeholder="Station Name" />
            </div>
            <div class="field wide">
              <label>Stream URL (Icecast / HLS .m3u8)</label>
              <input type="url" data-f="stream_url" value="${esc(st.stream_url)}" placeholder="https://example.com/stream.m3u8" />
            </div>
            <div class="field">
              <label>Recording Mode</label>
              <select data-f="recording_mode">
                <option value="scheduled_shows_only" ${st.recording_mode !== 'all' ? 'selected' : ''}>Scheduled Shows Only</option>
                <option value="all" ${st.recording_mode === 'all' ? 'selected' : ''}>24/7 (All)</option>
              </select>
            </div>
            <div class="field">
              <label>Whisper Language</label>
              <input type="text" data-f="language" value="${esc(st.language || '')}" placeholder="default (<|fr|>)" />
            </div>
            <div class="field">
              <label>Transcribe Priority (1–10)</label>
              <input type="number" min="1" max="10" data-f="transcribe_priority" value="${st.transcribe_priority ?? 5}" />
            </div>
            <div class="field">
              <label>Bitrate Override (kbps)</label>
              <input type="number" min="0" max="320" data-f="bitrate_kbps" value="${st.bitrate_kbps || ''}" placeholder="default (32)" />
            </div>
            <div class="field">
              <label>Channels Override</label>
              <input type="number" min="0" max="2" data-f="channels" value="${st.channels || ''}" placeholder="default (1)" />
            </div>
          </div>

          <div class="checks">
            <label class="check">
              <input type="checkbox" data-f="enabled" ${st.enabled !== false ? 'checked' : ''} />
              Recording Enabled
            </label>
            <label class="check">
              <input type="checkbox" data-f="transcribe" ${st.transcribe !== false ? 'checked' : ''} />
              Transcribe Audio
            </label>
          </div>

          <div class="shows-box">
            <div class="header-row" style="margin-bottom:0.4rem;">
              <span class="meta"><strong>Show Schedules</strong> (days: weekdays, weekends, daily, mon..sun)</span>
              <button type="button" class="btn sm" data-add-show="${idx}">${iconPlus} Add Show</button>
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
                ${(st.shows || [])
                  .map(
                    (sh, sIdx) => `
                  <tr data-show-row="${sIdx}">
                    <td><input type="text" data-f="id" value="${esc(sh.id)}" placeholder="morning-show" /></td>
                    <td><input type="text" data-f="name" value="${esc(sh.name)}" placeholder="Morning Show" /></td>
                    <td><input type="text" data-f="days" value="${esc((sh.days || []).join(', '))}" placeholder="weekdays" /></td>
                    <td><input type="time" data-f="start" value="${esc(sh.start)}" /></td>
                    <td><input type="time" data-f="end" value="${esc(sh.end)}" /></td>
                    <td style="text-align:center;"><input type="checkbox" data-f="record" ${sh.record !== false ? 'checked' : ''} /></td>
                    <td><button type="button" class="btn sm danger" data-remove-show="${idx}:${sIdx}" title="Remove show">${iconTrash}</button></td>
                  </tr>
                `,
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        </div>
      `,
      )
      .join('');

    list.querySelectorAll<HTMLButtonElement>('[data-remove-station]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.stations = this.collectStationsFromDOM();
        this.stations.splice(Number(btn.dataset.removeStation), 1);
        this.renderStations();
      });
    });

    list.querySelectorAll<HTMLButtonElement>('[data-add-show]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.stations = this.collectStationsFromDOM();
        const st = this.stations[Number(btn.dataset.addShow)];
        if (!st) return;
        st.shows = st.shows || [];
        st.shows.push({
          id: `show-${st.shows.length + 1}`,
          name: 'New Show',
          days: ['weekdays'],
          start: '06:00',
          end: '09:00',
          record: true,
        });
        this.renderStations();
      });
    });

    list.querySelectorAll<HTMLButtonElement>('[data-remove-show]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.stations = this.collectStationsFromDOM();
        const [stIdx, shIdx] = btn.dataset.removeShow!.split(':').map(Number);
        this.stations[stIdx]?.shows?.splice(shIdx, 1);
        this.renderStations();
      });
    });
  }

  private renderShell(): void {
    this.root.innerHTML = `
      <div class="stack">
        <section class="card">
          <div class="header-row">
            <h2>Backup &amp; Restore</h2>
            <div class="group">
              <a class="btn sm" href="/api/settings/export.yaml" download="ontherecord-settings.yaml">${iconDownload} Export YAML</a>
              <button type="button" class="btn sm" id="btn-import">${iconUpload} Import YAML</button>
              <input type="file" id="file-import" accept=".yaml,.yml,text/yaml,application/x-yaml" />
            </div>
          </div>
          <p class="meta" style="margin:0;">
            Stations, show schedules, and your Whisper glossary are stored in PostgreSQL and hot-reloaded without restarting the container. Export a YAML snapshot anytime for backup.
          </p>
          <div id="global-feedback" class="feedback" style="margin-top:0.5rem;"></div>
        </section>

        <section class="card">
          <div class="header-row">
            <h2>Whisper Glossary (<span id="glossary-count">0 terms</span>)</h2>
            <button type="button" class="btn sm primary" id="btn-save-glossary">Save Glossary</button>
          </div>
          <p class="meta" style="margin:0 0 0.6rem;">
            One proper noun, host name, politician, team, or local institution per line. Passed as Whisper's prompt to improve spelling accuracy on every new chunk.
          </p>
          <textarea id="glossary-input" class="glossary-box" placeholder="Enter one term per line…"></textarea>
          <div id="glossary-feedback" class="feedback" style="margin-top:0.5rem;"></div>
        </section>

        <section class="card">
          <div class="header-row">
            <h2>Stations &amp; Show Schedules</h2>
            <div class="group">
              <button type="button" class="btn sm" id="btn-add-station">${iconPlus} Add Station</button>
              <button type="button" class="btn sm primary" id="btn-save-stations">Save &amp; Reload Recorders</button>
            </div>
          </div>
          <div id="stations-feedback" class="feedback" style="margin-bottom:0.65rem;"></div>
          <div id="station-list" class="station-list"></div>
        </section>
      </div>
    `;

    const fileInput = this.root.querySelector<HTMLInputElement>('#file-import')!;
    this.root.querySelector('#btn-import')!.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const res = await importSettingsYAML(text);
        this.setFeedback(
          '#global-feedback',
          `Imported ${res.stations} station(s) and ${res.glossary} glossary term(s). Recorders reloaded.`,
        );
        await this.load();
      } catch (err) {
        this.setFeedback('#global-feedback', `Import failed: ${(err as Error).message}`, true);
      } finally {
        fileInput.value = '';
      }
    });

    this.root.querySelector('#btn-save-glossary')!.addEventListener('click', async () => {
      const raw = this.root.querySelector<HTMLTextAreaElement>('#glossary-input')!.value;
      const terms = raw
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      try {
        const res = await saveGlossary(terms);
        this.glossary = res.glossary || terms;
        this.renderGlossary();
        this.setFeedback('#glossary-feedback', `Saved ${res.count} glossary term(s).`);
      } catch (err) {
        this.setFeedback('#glossary-feedback', `Save failed: ${(err as Error).message}`, true);
      }
    });

    this.root.querySelector('#btn-add-station')!.addEventListener('click', () => {
      this.stations = this.collectStationsFromDOM();
      this.stations.push({
        id: `station-${this.stations.length + 1}`,
        name: 'New Station',
        stream_url: '',
        enabled: true,
        recording_mode: 'scheduled_shows_only',
        transcribe: true,
        transcribe_priority: 5,
        shows: [],
      });
      this.renderStations();
    });

    this.root.querySelector('#btn-save-stations')!.addEventListener('click', async () => {
      this.stations = this.collectStationsFromDOM();
      try {
        const res = await saveStations(this.stations);
        this.setFeedback(
          '#stations-feedback',
          `Saved ${res.count} station(s) and live-reloaded active recorders.`,
        );
        await this.load();
      } catch (err) {
        this.setFeedback('#stations-feedback', `Validation / save error: ${(err as Error).message}`, true);
      }
    });
  }
}

customElements.define('otr-settings', OtrSettings);
