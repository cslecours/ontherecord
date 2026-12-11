import {
  fetchSettings,
  importSettingsYAML,
  type StationConfig,
  saveGlossary,
  saveStations,
} from '../api';
import { esc } from '../dom';
import { iconDownload, iconPlus, iconTrash, iconUpload } from '../icons';
import { OtrElement } from '../lib/element';
import { isAbortError } from '../lib/http';
import { createSheet, sharedStyles } from '../shared-styles';

const settingsSheet = createSheet(`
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
    background: var(--surface-card-inner, #0f141e);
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
  .station-title { font-weight: 700; font-size: 0.98rem; color: var(--text-strong, #f8fafc); }
  .field-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
    gap: 0.65rem;
    margin-bottom: 0.75rem;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    font-size: 0.73rem;
    color: var(--muted, #8c96ad);
    text-transform: uppercase;
    letter-spacing: 0.05em;
    font-weight: 600;
  }
  .field input, .field select {
    text-transform: none;
    letter-spacing: normal;
    font-weight: 400;
  }
  .field.wide { grid-column: span 2; }
  @media (max-width: 720px) { .field.wide { grid-column: span 1; } }
  .checks { display: flex; flex-wrap: wrap; gap: 1rem; align-items: center; margin-bottom: 0.85rem; }
  .check {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    font-size: 0.85rem;
    cursor: pointer;
    color: var(--text-soft, #cbd5e1);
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

export class OtrSettings extends OtrElement {
  private stations: StationConfig[] = [];
  private glossary: string[] = [];
  private stationsDirty = false;
  private glossaryDirty = false;

  private glossaryInput!: HTMLTextAreaElement;
  private glossaryCountEl!: HTMLElement;
  private saveGlossaryBtn!: HTMLButtonElement;
  private saveStationsBtn!: HTMLButtonElement;
  private stationListEl!: HTMLElement;

  constructor() {
    super([sharedStyles, settingsSheet]);
  }

  protected renderShell(): void {
    this.root.innerHTML = `
      <div class="stack">
        <section class="card">
          <div class="head-row">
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
          <div id="global-feedback" class="feedback" style="margin-top:0.5rem;" role="status" aria-live="polite"></div>
        </section>

        <section class="card">
          <div class="head-row">
            <h2>Whisper Glossary (<span id="glossary-count">0 terms</span>)</h2>
            <button type="button" class="btn sm primary" id="btn-save-glossary">Save Glossary</button>
          </div>
          <p class="meta" style="margin:0 0 0.6rem;">
            One proper noun, host name, politician, team, or local institution per line. Passed as Whisper's prompt to improve spelling accuracy on every new chunk.
          </p>
          <textarea id="glossary-input" class="glossary-box" placeholder="Enter one term per line…"></textarea>
          <div id="glossary-feedback" class="feedback" style="margin-top:0.5rem;" role="status" aria-live="polite"></div>
        </section>

        <section class="card">
          <div class="head-row">
            <h2>Stations &amp; Show Schedules</h2>
            <div class="group">
              <button type="button" class="btn sm" id="btn-add-station">${iconPlus} Add Station</button>
              <button type="button" class="btn sm primary" id="btn-save-stations">Save &amp; Reload Recorders</button>
            </div>
          </div>
          <div id="stations-feedback" class="feedback" style="margin-bottom:0.65rem;" role="status" aria-live="polite"></div>
          <div id="station-list" class="station-list"></div>
        </section>
      </div>
    `;

    this.glossaryInput = this.$<HTMLTextAreaElement>('#glossary-input');
    this.glossaryCountEl = this.$('#glossary-count');
    this.saveGlossaryBtn = this.$<HTMLButtonElement>('#btn-save-glossary');
    this.saveStationsBtn = this.$<HTMLButtonElement>('#btn-save-stations');
    this.stationListEl = this.$('#station-list');
  }

  protected bindEvents(): void {
    const fileInput = this.$<HTMLInputElement>('#file-import');
    this.$('#btn-import').addEventListener('click', () => fileInput.click());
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

    this.glossaryInput.addEventListener('input', () => {
      this.glossaryDirty = true;
      this.syncDirtyUI();
    });

    this.saveGlossaryBtn.addEventListener('click', async () => {
      const terms = this.glossaryInput.value
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      try {
        const res = await saveGlossary(terms);
        this.glossary = res.glossary || terms;
        this.glossaryDirty = false;
        this.renderGlossary();
        this.syncDirtyUI();
        this.setFeedback('#glossary-feedback', `Saved ${res.count} glossary term(s).`);
      } catch (err) {
        this.setFeedback('#glossary-feedback', `Save failed: ${(err as Error).message}`, true);
      }
    });

    this.$('#btn-add-station').addEventListener('click', () => {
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
      this.stationsDirty = true;
      this.syncDirtyUI();
      this.renderStations();
    });

    this.saveStationsBtn.addEventListener('click', async () => {
      const payload = this.normalizeStationsForSave();
      try {
        const res = await saveStations(payload);
        this.stationsDirty = false;
        this.syncDirtyUI();
        this.setFeedback(
          '#stations-feedback',
          `Saved ${res.count} station(s) and live-reloaded active recorders.`,
        );
        await this.load();
      } catch (err) {
        this.setFeedback(
          '#stations-feedback',
          `Validation / save error: ${(err as Error).message}`,
          true,
        );
      }
    });

    // Live model sync for all station & show fields without scraping the DOM on save.
    const onFieldEdit = (e: Event) => this.syncFieldFromEvent(e);
    this.stationListEl.addEventListener('input', onFieldEdit);
    this.stationListEl.addEventListener('change', onFieldEdit);

    this.stationListEl.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      const rmStation = target.closest<HTMLButtonElement>('[data-remove-station]');
      if (rmStation) {
        const idx = Number(rmStation.dataset.removeStation);
        const st = this.stations[idx];
        const label = st?.name || st?.id || 'this station';
        if (!window.confirm(`Remove "${label}" and its show schedules?`)) return;
        this.stations.splice(idx, 1);
        this.stationsDirty = true;
        this.syncDirtyUI();
        this.renderStations();
        return;
      }

      const addShow = target.closest<HTMLButtonElement>('[data-add-show]');
      if (addShow) {
        const st = this.stations[Number(addShow.dataset.addShow)];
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
        this.stationsDirty = true;
        this.syncDirtyUI();
        this.renderStations();
        return;
      }

      const rmShow = target.closest<HTMLButtonElement>('[data-remove-show]');
      if (rmShow) {
        const [stIdx, shIdx] = rmShow.dataset.removeShow!.split(':').map(Number);
        this.stations[stIdx]?.shows?.splice(shIdx, 1);
        this.stationsDirty = true;
        this.syncDirtyUI();
        this.renderStations();
      }
    });
  }

  protected onConnect(): void {
    window.addEventListener(
      'beforeunload',
      (e) => {
        if (this.stationsDirty || this.glossaryDirty) {
          e.preventDefault();
        }
      },
      { signal: this.signal },
    );
    void this.load();
  }

  private syncFieldFromEvent(e: Event): void {
    const el = e.target as HTMLInputElement | HTMLSelectElement | null;
    const field = el?.dataset.f;
    if (!el || !field) return;

    const card = el.closest<HTMLElement>('.station-card');
    if (!card) return;
    const st = this.stations[Number(card.dataset.stIdx)];
    if (!st) return;

    const showRow = el.closest<HTMLTableRowElement>('tr[data-show-row]');
    if (showRow) {
      const sh = st.shows?.[Number(showRow.dataset.showRow)];
      if (!sh) return;
      switch (field) {
        case 'id':
          sh.id = el.value;
          break;
        case 'name':
          sh.name = el.value;
          break;
        case 'days':
          sh.days = el.value
            .split(',')
            .map((d) => d.trim())
            .filter(Boolean);
          break;
        case 'start':
          sh.start = el.value;
          break;
        case 'end':
          sh.end = el.value;
          break;
        case 'record':
          sh.record = (el as HTMLInputElement).checked;
          break;
      }
    } else {
      switch (field) {
        case 'id':
          st.id = el.value;
          this.updateCardTitle(card, st);
          break;
        case 'name':
          st.name = el.value;
          this.updateCardTitle(card, st);
          break;
        case 'stream_url':
          st.stream_url = el.value;
          break;
        case 'recording_mode':
          st.recording_mode = el.value as 'all' | 'scheduled_shows_only';
          break;
        case 'language':
          st.language = el.value || undefined;
          break;
        case 'transcribe_priority': {
          const n = Number(el.value);
          st.transcribe_priority = Number.isFinite(n) && n > 0 ? n : 5;
          break;
        }
        case 'bitrate_kbps': {
          const n = Number(el.value);
          st.bitrate_kbps = Number.isFinite(n) && n > 0 ? n : undefined;
          break;
        }
        case 'channels': {
          const n = Number(el.value);
          st.channels = Number.isFinite(n) && n > 0 ? n : undefined;
          break;
        }
        case 'enabled':
          st.enabled = (el as HTMLInputElement).checked;
          break;
        case 'transcribe':
          st.transcribe = (el as HTMLInputElement).checked;
          break;
      }
    }

    if (!this.stationsDirty) {
      this.stationsDirty = true;
      this.syncDirtyUI();
    }
  }

  private updateCardTitle(card: HTMLElement, st: StationConfig): void {
    const titleEl = card.querySelector('.station-title');
    if (titleEl) {
      titleEl.textContent = st.name.trim() || st.id.trim() || 'New Station';
    }
  }

  private normalizeStationsForSave(): StationConfig[] {
    return this.stations.map((s) => {
      const out: StationConfig = {
        id: s.id.trim(),
        name: s.name.trim(),
        stream_url: s.stream_url.trim(),
        enabled: s.enabled !== false,
        recording_mode: s.recording_mode === 'all' ? 'all' : 'scheduled_shows_only',
        transcribe: s.transcribe !== false,
        transcribe_priority: s.transcribe_priority || 5,
        shows: (s.shows || []).map((sh) => ({
          id: sh.id.trim(),
          name: sh.name.trim(),
          days: (sh.days || []).map((d) => d.trim()).filter(Boolean),
          start: sh.start.trim(),
          end: sh.end.trim(),
          record: sh.record !== false,
        })),
      };
      if (s.bitrate_kbps && s.bitrate_kbps > 0) out.bitrate_kbps = s.bitrate_kbps;
      if (s.channels && s.channels > 0) out.channels = s.channels;
      if (s.language?.trim()) out.language = s.language.trim();
      if (s.headers && Object.keys(s.headers).length > 0) out.headers = s.headers;
      return out;
    });
  }

  private syncDirtyUI(): void {
    this.saveGlossaryBtn.textContent = this.glossaryDirty ? 'Save Glossary *' : 'Save Glossary';
    this.saveStationsBtn.textContent = this.stationsDirty
      ? 'Save & Reload Recorders *'
      : 'Save & Reload Recorders';
  }

  private async load(): Promise<void> {
    const signal = this.nextRequestSignal('load');
    try {
      const data = await fetchSettings(signal);
      if (signal.aborted) return;
      this.stations = (data.stations || []).map((s) => ({
        ...s,
        enabled: s.enabled !== false,
        transcribe: s.transcribe !== false,
        transcribe_priority: s.transcribe_priority || 5,
        shows: (s.shows || []).map((sh) => ({ ...sh, record: sh.record !== false })),
      }));
      this.glossary = data.glossary || [];
      this.stationsDirty = false;
      this.glossaryDirty = false;
      this.syncDirtyUI();
      this.renderGlossary();
      this.renderStations();
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return;
      this.setFeedback(
        '#global-feedback',
        `Failed to load settings: ${(err as Error).message}`,
        true,
      );
    }
  }

  private setFeedback(selector: string, msg: string, isErr = false): void {
    const el = this.$opt<HTMLElement>(selector);
    if (!el) return;
    el.className = `feedback ${isErr ? 'err' : 'ok'}`;
    el.textContent = msg;
  }

  private renderGlossary(): void {
    this.glossaryInput.value = this.glossary.join('\n');
    this.glossaryCountEl.textContent = `${this.glossary.length} term${this.glossary.length === 1 ? '' : 's'}`;
  }

  private renderStations(): void {
    if (this.stations.length === 0) {
      this.stationListEl.innerHTML = `<p class="meta">No stations configured yet. Add a station below or import a YAML backup.</p>`;
      return;
    }

    this.stationListEl.innerHTML = this.stations
      .map(
        (st, idx) => `
        <div class="station-card" data-st-idx="${idx}">
          <div class="station-top">
            <span class="station-title">${esc(st.name || st.id || 'New Station')}</span>
            <button type="button" class="btn sm danger" data-remove-station="${idx}">${iconTrash} Remove</button>
          </div>

          <div class="field-grid">
            <label class="field">
              ID (slug)
              <input type="text" data-f="id" value="${esc(st.id)}" placeholder="station-id" />
            </label>
            <label class="field">
              Display Name
              <input type="text" data-f="name" value="${esc(st.name)}" placeholder="Station Name" />
            </label>
            <label class="field wide">
              Stream URL (Icecast / HLS .m3u8)
              <input type="url" data-f="stream_url" value="${esc(st.stream_url)}" placeholder="https://example.com/stream.m3u8" />
            </label>
            <label class="field">
              Recording Mode
              <select data-f="recording_mode">
                <option value="scheduled_shows_only" ${st.recording_mode !== 'all' ? 'selected' : ''}>Scheduled Shows Only</option>
                <option value="all" ${st.recording_mode === 'all' ? 'selected' : ''}>24/7 (All)</option>
              </select>
            </label>
            <label class="field">
              Whisper Language
              <input type="text" data-f="language" value="${esc(st.language || '')}" placeholder="default (<|fr|>)" />
            </label>
            <label class="field">
              Transcribe Priority (1–10)
              <input type="number" min="1" max="10" data-f="transcribe_priority" value="${st.transcribe_priority ?? 5}" />
            </label>
            <label class="field">
              Bitrate Override (kbps)
              <input type="number" min="0" max="320" data-f="bitrate_kbps" value="${st.bitrate_kbps || ''}" placeholder="default (32)" />
            </label>
            <label class="field">
              Channels Override
              <input type="number" min="0" max="2" data-f="channels" value="${st.channels || ''}" placeholder="default (1)" />
            </label>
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
            <div class="head-row" style="margin-bottom:0.4rem;">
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
                    <td><input type="text" data-f="id" value="${esc(sh.id)}" placeholder="morning-show" aria-label="Show ID" /></td>
                    <td><input type="text" data-f="name" value="${esc(sh.name)}" placeholder="Morning Show" aria-label="Show Name" /></td>
                    <td><input type="text" data-f="days" value="${esc((sh.days || []).join(', '))}" placeholder="weekdays" aria-label="Days" /></td>
                    <td><input type="time" data-f="start" value="${esc(sh.start)}" aria-label="Start time" /></td>
                    <td><input type="time" data-f="end" value="${esc(sh.end)}" aria-label="End time" /></td>
                    <td style="text-align:center;"><input type="checkbox" data-f="record" ${sh.record !== false ? 'checked' : ''} aria-label="Record show" /></td>
                    <td><button type="button" class="btn sm danger" data-remove-show="${idx}:${sIdx}" title="Remove show" aria-label="Remove show">${iconTrash}</button></td>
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
  }
}

customElements.define('otr-settings', OtrSettings);
