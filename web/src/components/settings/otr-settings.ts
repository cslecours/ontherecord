import { html } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import {
  fetchSettings,
  fetchSpeakerDetail,
  fetchSpeakers,
  importSettingsYAML,
  type SearchAlias,
  type Speaker,
  type StationConfig,
  saveAliases,
  saveGlossary,
  saveStations,
  saveWatchlist,
  type WatchlistRule,
} from '../../api';
import {
  iconBell,
  iconDownload,
  iconFileText,
  iconHelp,
  iconMic,
  iconPlus,
  iconRadio,
  iconTag,
  iconTrash,
  iconUpload,
} from '../../icons';
import { OtrElement } from '../../lib/element';
import { bindHelpPopovers } from '../../lib/help-popover';
import { isAbortError } from '../../lib/http';
import { type SettingsTab, settingsTabForSearch } from '../../lib/nav';
import { queryCache, queryKeys } from '../../lib/query';
import { createSheet, sharedStyles } from '../../shared-styles';
import settingsCSS from './otr-settings.css?inline';

const settingsSheet = createSheet(settingsCSS);

export class OtrSettings extends OtrElement {
  private stations: StationConfig[] = [];
  private glossary: string[] = [];
  private aliases: SearchAlias[] = [];
  private watchlist: WatchlistRule[] = [];
  private namedSpeakers: Speaker[] = [];
  private extraSpeakerLabels = new Map<string, string>();
  private semanticAvailable = false;
  private speakersEnabled = true;
  private stationsDirty = false;
  private glossaryDirty = false;
  private aliasesDirty = false;
  private watchlistDirty = false;

  private tabBtns: HTMLButtonElement[] = [];
  private tabPanels: HTMLElement[] = [];
  private glossaryInput!: HTMLTextAreaElement;
  private glossaryCountEl!: HTMLElement;
  private saveGlossaryBtn!: HTMLButtonElement;
  private aliasesCountEl!: HTMLElement;
  private saveAliasesBtn!: HTMLButtonElement;
  private aliasesListEl!: HTMLElement;
  private watchlistCountEl!: HTMLElement;
  private saveWatchlistBtn!: HTMLButtonElement;
  private watchlistListEl!: HTMLElement;
  private saveStationsBtn!: HTMLButtonElement;
  private stationListEl!: HTMLElement;

  constructor() {
    super([sharedStyles, settingsSheet]);
  }

  protected renderShell(): void {
    this.renderLit(html`
      <div class="stack">
        <section class="card subnav-card">
          <div class="subnav" role="tablist" aria-label="Settings sections">
            <button type="button" class="subtab" role="tab" data-settings-tab="stations">${iconRadio}<span>Stations &amp; Schedules</span><span class="dirty-dot" aria-hidden="true"></span></button>
            <button type="button" class="subtab" role="tab" data-settings-tab="intel">${iconBell}<span>Watchlist &amp; Aliases</span><span class="dirty-dot" aria-hidden="true"></span></button>
            <button type="button" class="subtab" role="tab" data-settings-tab="glossary">${iconFileText}<span>Whisper Glossary</span><span class="dirty-dot" aria-hidden="true"></span></button>
            <button type="button" class="subtab" role="tab" data-settings-tab="backup">${iconDownload}<span>Backup</span></button>
          </div>
        </section>

        <div class="tab-panel" data-settings-panel="stations">
          <section class="card">
            <div class="head-row">
              <div class="group">
                <h2>Stations &amp; Show Schedules</h2>
                <details class="help-tip help-tip-inline">
                  <summary aria-label="Settings concepts help" title="Settings concepts help">${iconHelp}</summary>
                  <div class="help-tip-body">
                    <p><strong>Whisper Glossary</strong> biases speech-to-text spelling for configured terms on new audio.</p>
                    <p><strong>Search Aliases</strong> expands Search queries and unifies entity mentions. <strong>Watchlist Rules</strong> log matching hits and can send email alerts.</p>
                  </div>
                </details>
              </div>
              <div class="group">
                <button type="button" class="btn sm" id="btn-add-station">${iconPlus} Add Station</button>
                <button type="button" class="btn sm primary" id="btn-save-stations">Save &amp; Reload Recorders</button>
              </div>
            </div>
            <div id="stations-feedback" class="feedback" style="margin-bottom:0.65rem;" role="status" aria-live="polite"></div>
            <div id="station-list" class="station-list"></div>
          </section>
        </div>

        <div class="tab-panel hidden" data-settings-panel="intel">
          <section class="card">
            <div class="head-row">
              <div class="group">
                <h2>${iconBell} Watchlist Alerts (<span id="watchlist-count">0 rules</span>)</h2>
                <details class="help-tip help-tip-inline">
                  <summary aria-label="Watchlist rules help" title="Watchlist rules help">${iconHelp}</summary>
                  <div class="help-tip-body">
                    <p>Rules log matching transcript hits to Mentions. When email is enabled, cooldowns suppress repeat alerts for the same rule and station while hits continue to be recorded.</p>
                  </div>
                </details>
              </div>
              <div class="group">
                <button type="button" class="btn sm" id="btn-add-watchlist">${iconPlus} Add Rule</button>
                <button type="button" class="btn sm primary" id="btn-save-watchlist">Save Watchlist</button>
              </div>
            </div>
            <p class="meta" style="margin:0 0 0.6rem;">
              Track keywords/aliases, voice-indexed speakers, or semantic concepts across new broadcasts. Hits log to the <strong>Mentions</strong> feed and optionally send cooldown-deduplicated SMTPS alert emails.
            </p>
            <div id="watchlist-feedback" class="feedback" style="margin-bottom:0.5rem;" role="status" aria-live="polite"></div>
            <div id="watchlist-list"></div>
          </section>

          <section class="card">
            <div class="head-row">
              <div class="group">
                <h2>${iconTag} Search Aliases (<span id="aliases-count">0 rules</span>)</h2>
                <details class="help-tip help-tip-inline">
                  <summary aria-label="Search aliases help" title="Search aliases help">${iconHelp}</summary>
                  <div class="help-tip-body">
                    <p>Aliases expand matching Search queries and merge alternate spellings under one canonical entity in Mentions. They do not change the stored transcript text.</p>
                  </div>
                </details>
              </div>
              <div class="group">
                <button type="button" class="btn sm" id="btn-add-alias">${iconPlus} Add Alias</button>
                <button type="button" class="btn sm primary" id="btn-save-aliases">Save Aliases</button>
              </div>
            </div>
            <p class="meta" style="margin:0 0 0.6rem;">
              Map a canonical name or organization to phonetic Whisper spellings or acronyms (comma-separated). Used to expand <strong>Search</strong> queries and unify <strong>Mentions</strong> counts.
            </p>
            <div id="aliases-feedback" class="feedback" style="margin-bottom:0.5rem;" role="status" aria-live="polite"></div>
            <div id="aliases-list"></div>
          </section>
        </div>

        <div class="tab-panel hidden" data-settings-panel="glossary">
          <section class="card">
            <div class="head-row">
              <div class="group">
                <h2>Whisper Glossary (<span id="glossary-count">0 terms</span>)</h2>
                <details class="help-tip help-tip-inline">
                  <summary aria-label="Whisper Glossary help" title="Whisper Glossary help">${iconHelp}</summary>
                  <div class="help-tip-body">
                    <p>Glossary terms bias Whisper’s spelling choices during speech-to-text for newly processed audio. They do not expand Search queries; use Search Aliases for that.</p>
                  </div>
                </details>
              </div>
              <button type="button" class="btn sm primary" id="btn-save-glossary">Save Glossary</button>
            </div>
            <p class="meta" style="margin:0 0 0.6rem;">
              One proper noun, host name, politician, team, or local institution per line. Passed as Whisper's prompt to improve spelling accuracy on every new chunk.
            </p>
            <textarea id="glossary-input" class="glossary-box" placeholder="Enter one term per line…"></textarea>
            <div id="glossary-feedback" class="feedback" style="margin-top:0.5rem;" role="status" aria-live="polite"></div>
          </section>
        </div>

        <div class="tab-panel hidden" data-settings-panel="backup">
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
              Stations, show schedules, Whisper glossary, search aliases, and watchlist alert rules are stored in PostgreSQL and hot-reloaded without restarting containers. Export a YAML snapshot anytime for backup.
            </p>
            <div id="global-feedback" class="feedback" style="margin-top:0.5rem;" role="status" aria-live="polite"></div>
          </section>
        </div>
      </div>
    `);

    this.tabBtns = this.$all<HTMLButtonElement>('[data-settings-tab]');
    this.tabPanels = this.$all<HTMLElement>('[data-settings-panel]');
    this.glossaryInput = this.$<HTMLTextAreaElement>('#glossary-input');
    this.glossaryCountEl = this.$('#glossary-count');
    this.saveGlossaryBtn = this.$<HTMLButtonElement>('#btn-save-glossary');
    this.aliasesCountEl = this.$('#aliases-count');
    this.saveAliasesBtn = this.$<HTMLButtonElement>('#btn-save-aliases');
    this.aliasesListEl = this.$('#aliases-list');
    this.watchlistCountEl = this.$('#watchlist-count');
    this.saveWatchlistBtn = this.$<HTMLButtonElement>('#btn-save-watchlist');
    this.watchlistListEl = this.$('#watchlist-list');
    this.saveStationsBtn = this.$<HTMLButtonElement>('#btn-save-stations');
    this.stationListEl = this.$('#station-list');
  }

  protected bindEvents(): void {
    this.root.addEventListener('click', (e) => {
      const tabBtn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>(
        '[data-settings-tab]',
      );
      if (!tabBtn) return;
      const tab = tabBtn.dataset.settingsTab as SettingsTab;
      this.setActiveTab(tab, true);
    });

    const fileInput = this.$<HTMLInputElement>('#file-import');
    this.$('#btn-import').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const res = await importSettingsYAML(text);
        queryCache.invalidate(queryKeys.settings);
        queryCache.invalidate(queryKeys.status);
        queryCache.invalidate(queryKeys.shows);
        queryCache.invalidate(queryKeys.mentionsRoot);
        queryCache.invalidate(queryKeys.speakers);
        this.setFeedback(
          '#global-feedback',
          `Imported ${res.stations} station(s), ${res.glossary} glossary term(s), ${res.aliases ?? 0} alias rule(s), and ${res.watchlist ?? 0} watchlist rule(s). Recorders reloaded.`,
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
        queryCache.invalidate(queryKeys.settings);
        this.glossary = res.glossary || terms;
        this.glossaryDirty = false;
        this.renderGlossary();
        this.syncDirtyUI();
        this.setFeedback('#glossary-feedback', `Saved ${res.count} glossary term(s).`);
      } catch (err) {
        this.setFeedback('#glossary-feedback', `Save failed: ${(err as Error).message}`, true);
      }
    });

    this.$('#btn-add-alias').addEventListener('click', () => {
      this.aliases.push({ canonical: '', entity_type: '', aliases: [] });
      this.aliasesDirty = true;
      this.syncDirtyUI();
      this.renderAliases();
    });

    this.saveAliasesBtn.addEventListener('click', async () => {
      try {
        const res = await saveAliases(this.aliases);
        queryCache.invalidate(queryKeys.settings);
        queryCache.invalidate(queryKeys.mentionsRoot);
        this.aliases = res.aliases || [];
        this.aliasesDirty = false;
        this.renderAliases();
        this.syncDirtyUI();
        this.setFeedback('#aliases-feedback', `Saved ${res.count} search alias rule(s).`);
      } catch (err) {
        this.setFeedback('#aliases-feedback', `Save failed: ${(err as Error).message}`, true);
      }
    });

    const onAliasEdit = (e: Event) => this.syncAliasFromEvent(e);
    this.aliasesListEl.addEventListener('input', onAliasEdit);
    this.aliasesListEl.addEventListener('change', onAliasEdit);
    this.aliasesListEl.addEventListener('click', (e) => {
      const rm = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>(
        '[data-remove-alias]',
      );
      if (!rm) return;
      this.aliases.splice(Number(rm.dataset.removeAlias), 1);
      this.aliasesDirty = true;
      this.syncDirtyUI();
      this.renderAliases();
    });

    this.$('#btn-add-watchlist').addEventListener('click', () => {
      this.watchlist.push({
        id: '',
        name: '',
        terms: [],
        speaker_ids: [],
        semantic_query: '',
        semantic_threshold: 0.62,
        station_ids: [],
        enabled: true,
        email_enabled: true,
        cooldown_minutes: 30,
      });
      this.watchlistDirty = true;
      this.syncDirtyUI();
      this.renderWatchlist();
    });

    this.saveWatchlistBtn.addEventListener('click', async () => {
      const emptyIdx = this.watchlist.findIndex(
        (w) =>
          (w.terms || []).length === 0 &&
          (w.speaker_ids || []).length === 0 &&
          !(w.semantic_query || '').trim(),
      );
      if (emptyIdx >= 0) {
        const label = (this.watchlist[emptyIdx].name || '').trim();
        const ruleDesc = label ? `Rule #${emptyIdx + 1} (“${label}”)` : `Rule #${emptyIdx + 1}`;
        this.setFeedback(
          '#watchlist-feedback',
          `${ruleDesc} needs at least one keyword, speaker, or semantic concept before saving (or remove it).`,
          true,
        );
        return;
      }
      try {
        const res = await saveWatchlist(this.watchlist);
        queryCache.invalidate(queryKeys.settings);
        queryCache.invalidate(queryKeys.mentionsRoot);
        this.watchlist = res.watchlist || [];
        this.watchlistDirty = false;
        this.renderWatchlist();
        this.syncDirtyUI();
        this.setFeedback('#watchlist-feedback', `Saved ${res.count} watchlist alert rule(s).`);
      } catch (err) {
        this.setFeedback('#watchlist-feedback', `Save failed: ${(err as Error).message}`, true);
      }
    });

    const onWatchEdit = (e: Event) => this.syncWatchlistFromEvent(e);
    this.watchlistListEl.addEventListener('input', onWatchEdit);
    this.watchlistListEl.addEventListener('change', onWatchEdit);
    this.watchlistListEl.addEventListener('click', (e) => {
      const addExample = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>(
        '[data-add-example-watchlist]',
      );
      if (addExample) {
        this.addExampleWatchlistRule();
        return;
      }
      const rmSpk = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>(
        '[data-remove-watch-speaker]',
      );
      if (rmSpk) {
        const card = rmSpk.closest<HTMLElement>('[data-watch-row]');
        const item = card ? this.watchlist[Number(card.dataset.watchRow)] : null;
        const sid = rmSpk.dataset.removeWatchSpeaker;
        if (item && sid) {
          item.speaker_ids = (item.speaker_ids || []).filter((id) => id !== sid);
          this.watchlistDirty = true;
          this.syncDirtyUI();
          this.renderWatchlist();
        }
        return;
      }
      const rm = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>(
        '[data-remove-watchlist]',
      );
      if (!rm) return;
      this.watchlist.splice(Number(rm.dataset.removeWatchlist), 1);
      this.watchlistDirty = true;
      this.syncDirtyUI();
      this.renderWatchlist();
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
        queryCache.invalidate(queryKeys.settings);
        queryCache.invalidate(queryKeys.status);
        queryCache.invalidate(queryKeys.shows);
        queryCache.invalidate(queryKeys.mentionsRoot);
        queryCache.invalidate(queryKeys.speakers);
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

      if (target.closest('[data-empty-add-station]')) {
        this.$<HTMLButtonElement>('#btn-add-station').click();
        return;
      }

      if (target.closest('[data-empty-import-yaml]')) {
        this.setActiveTab('backup', true);
        this.$<HTMLButtonElement>('#btn-import').click();
        return;
      }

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
    bindHelpPopovers(this.root, this.signal);
    this.setActiveTab(settingsTabForSearch(window.location.search), false);
    window.addEventListener(
      'beforeunload',
      (e) => {
        if (this.stationsDirty || this.glossaryDirty || this.aliasesDirty || this.watchlistDirty) {
          e.preventDefault();
        }
      },
      { signal: this.signal },
    );
    const exampleRequested =
      new URLSearchParams(window.location.search).get('example') === 'watchlist';
    void this.load().then((loaded) => {
      if (loaded && exampleRequested && this.watchlist.length === 0) {
        this.addExampleWatchlistRule();
      }
      if (exampleRequested) {
        const url = new URL(window.location.href);
        url.searchParams.delete('example');
        window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
      }
    });
  }

  public syncRoute(): void {
    this.setActiveTab(settingsTabForSearch(window.location.search), false);
  }

  private setActiveTab(tab: SettingsTab, updateURL: boolean): void {
    for (const btn of this.tabBtns) {
      const isActive = btn.dataset.settingsTab === tab;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
    }
    for (const panel of this.tabPanels) {
      panel.classList.toggle('hidden', panel.dataset.settingsPanel !== tab);
    }
    if (updateURL) {
      const next = tab === 'stations' ? '/settings' : `/settings?tab=${tab}`;
      if (window.location.pathname + window.location.search !== next) {
        window.history.replaceState({}, '', next);
      }
    }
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

  private syncAliasFromEvent(e: Event): void {
    const el = e.target as HTMLInputElement | HTMLSelectElement | null;
    const field = el?.dataset.af;
    if (!el || !field) return;
    const row = el.closest<HTMLTableRowElement>('tr[data-alias-row]');
    if (!row) return;
    const item = this.aliases[Number(row.dataset.aliasRow)];
    if (!item) return;

    switch (field) {
      case 'canonical':
        item.canonical = el.value;
        break;
      case 'entity_type':
        item.entity_type = el.value as '' | 'PERSON' | 'ORG';
        break;
      case 'aliases':
        item.aliases = el.value
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        break;
    }
    if (!this.aliasesDirty) {
      this.aliasesDirty = true;
      this.syncDirtyUI();
    }
  }

  private syncWatchlistFromEvent(e: Event): void {
    const el = e.target as HTMLInputElement | HTMLSelectElement | null;
    const field = el?.dataset.wf;
    if (!el || !field) return;
    const row = el.closest<HTMLElement>('[data-watch-row]');
    if (!row) return;
    const item = this.watchlist[Number(row.dataset.watchRow)];
    if (!item) return;

    let rerender = false;
    switch (field) {
      case 'name':
        item.name = el.value;
        break;
      case 'terms':
        item.terms = el.value
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        break;
      case 'add_speaker': {
        const sid = el.value.trim();
        if (sid) {
          const cur = item.speaker_ids || [];
          if (!cur.includes(sid)) {
            item.speaker_ids = [...cur, sid];
          }
          el.value = '';
          rerender = true;
        }
        break;
      }
      case 'semantic_query': {
        item.semantic_query = el.value;
        if (
          item.semantic_query.trim() &&
          !(item.semantic_threshold && item.semantic_threshold > 0)
        ) {
          item.semantic_threshold = 0.62;
        }
        const slider = row.querySelector<HTMLInputElement>('[data-wf="semantic_threshold"]');
        if (slider) {
          slider.disabled = !this.semanticAvailable && !item.semantic_query.trim();
        }
        break;
      }
      case 'semantic_threshold': {
        const v = Number(el.value);
        if (Number.isFinite(v) && v >= 0.3 && v <= 0.95) {
          item.semantic_threshold = Math.round(v * 100) / 100;
          const out = row.querySelector<HTMLElement>('[data-wf-threshold-val]');
          if (out) out.textContent = `${Math.round(item.semantic_threshold * 100)}%`;
        }
        break;
      }
      case 'station_ids':
        item.station_ids = el.value
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        break;
      case 'cooldown_minutes': {
        const n = Number(el.value);
        item.cooldown_minutes = Number.isFinite(n) && n > 0 ? Math.round(n) : 30;
        break;
      }
      case 'enabled':
        item.enabled = (el as HTMLInputElement).checked;
        break;
      case 'email_enabled':
        item.email_enabled = (el as HTMLInputElement).checked;
        break;
    }
    if (!this.watchlistDirty) {
      this.watchlistDirty = true;
      this.syncDirtyUI();
    }
    if (rerender) {
      this.renderWatchlist();
    }
  }

  private syncDirtyUI(): void {
    this.saveGlossaryBtn.textContent = this.glossaryDirty ? 'Save Glossary *' : 'Save Glossary';
    this.saveAliasesBtn.textContent = this.aliasesDirty ? 'Save Aliases *' : 'Save Aliases';
    this.saveWatchlistBtn.textContent = this.watchlistDirty ? 'Save Watchlist *' : 'Save Watchlist';
    this.saveStationsBtn.textContent = this.stationsDirty
      ? 'Save & Reload Recorders *'
      : 'Save & Reload Recorders';

    for (const btn of this.tabBtns) {
      const tab = btn.dataset.settingsTab as SettingsTab;
      const dirty =
        (tab === 'stations' && this.stationsDirty) ||
        (tab === 'intel' && (this.watchlistDirty || this.aliasesDirty)) ||
        (tab === 'glossary' && this.glossaryDirty);
      btn.classList.toggle('dirty', dirty);
    }
  }

  private async load(): Promise<boolean> {
    const signal = this.nextRequestSignal('load');
    try {
      const spkParams = { named: 'named' as const, sort: 'name' as const, limit: 500 };
      const [data, spkRes] = await Promise.all([
        queryCache.fetch(queryKeys.settings, fetchSettings, { signal, staleTimeMs: 30_000 }),
        queryCache
          .fetch(queryKeys.speakersList(spkParams), (s) => fetchSpeakers(spkParams, s), {
            signal,
            staleTimeMs: 30_000,
          })
          .catch(() => null),
      ]);
      if (signal.aborted) return false;
      this.namedSpeakers = spkRes?.speakers || [];
      this.extraSpeakerLabels.clear();
      const knownIDs = new Set(this.namedSpeakers.map((s) => s.id));
      const missingSpeakerIDs = new Set<string>();
      for (const w of data.watchlist || []) {
        for (const sid of w.speaker_ids || []) {
          if (sid && !knownIDs.has(sid)) missingSpeakerIDs.add(sid);
        }
      }
      if (missingSpeakerIDs.size > 0) {
        const lookups = await Promise.allSettled(
          Array.from(missingSpeakerIDs).map((id) =>
            queryCache.fetch(queryKeys.speakerDetail(id), (s) => fetchSpeakerDetail(id, s), {
              signal,
              staleTimeMs: 30_000,
            }),
          ),
        );
        if (signal.aborted) return false;
        for (const res of lookups) {
          if (res.status === 'fulfilled' && res.value?.speaker?.id) {
            this.extraSpeakerLabels.set(res.value.speaker.id, res.value.speaker.label);
          }
        }
      }
      this.semanticAvailable = Boolean(data.semantic_available);
      this.speakersEnabled = data.speakers_enabled !== false;
      this.stations = (data.stations || []).map((s) => ({
        ...s,
        enabled: s.enabled !== false,
        transcribe: s.transcribe !== false,
        transcribe_priority: s.transcribe_priority || 5,
        shows: (s.shows || []).map((sh) => ({ ...sh, record: sh.record !== false })),
      }));
      this.glossary = data.glossary || [];
      this.aliases = (data.aliases || []).map((a) => ({
        canonical: a.canonical || '',
        entity_type: a.entity_type || '',
        aliases: [...(a.aliases || [])],
      }));
      this.watchlist = (data.watchlist || []).map((w) => ({
        id: w.id || '',
        name: w.name || '',
        terms: [...(w.terms || [])],
        speaker_ids: [...(w.speaker_ids || [])],
        semantic_query: w.semantic_query || '',
        semantic_threshold: w.semantic_threshold || 0.62,
        semantic_model: w.semantic_model || '',
        station_ids: [...(w.station_ids || [])],
        enabled: w.enabled !== false,
        email_enabled: w.email_enabled !== false,
        cooldown_minutes: w.cooldown_minutes || 30,
      }));
      this.stationsDirty = false;
      this.glossaryDirty = false;
      this.aliasesDirty = false;
      this.watchlistDirty = false;
      this.syncDirtyUI();
      this.renderGlossary();
      this.renderAliases();
      this.renderWatchlist();
      this.renderStations();
      return true;
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return false;
      this.setFeedback(
        '#global-feedback',
        `Failed to load settings: ${(err as Error).message}`,
        true,
      );
      return false;
    }
  }

  private addExampleWatchlistRule(): void {
    this.watchlist.push({
      id: '',
      name: 'Example Authority',
      terms: ['Example Authority', 'outage'],
      station_ids: [],
      enabled: true,
      email_enabled: true,
      cooldown_minutes: 30,
    });
    this.watchlistDirty = true;
    this.syncDirtyUI();
    this.renderWatchlist();
    this.setFeedback(
      '#watchlist-feedback',
      'Example rule added as a draft. Review it and save to activate it.',
    );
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

  private renderAliases(): void {
    this.aliasesCountEl.textContent = `${this.aliases.length} rule${this.aliases.length === 1 ? '' : 's'}`;
    if (this.aliases.length === 0) {
      this.renderLit(
        html`<p class="meta" style="margin:0;">
          No alias rules configured yet. Example: <code>Example Authority</code> → <code>EA, Authority</code>.
        </p>`,
        this.aliasesListEl,
      );
      return;
    }

    this.renderLit(
      html`
      <table class="rules-table">
        <thead>
          <tr>
            <th>Canonical Name</th>
            <th class="col-type">Type</th>
            <th>Aliases (comma-separated)</th>
            <th class="col-act"></th>
          </tr>
        </thead>
        <tbody>
          ${this.aliases.map(
            (a, idx) => html`
            <tr data-alias-row=${idx}>
              <td><input type="text" data-af="canonical" .value=${live(a.canonical)} placeholder="Example Authority" aria-label="Canonical name" /></td>
              <td class="col-type">
                <select data-af="entity_type" aria-label="Entity type" .value=${live(a.entity_type || '')}>
                  <option value="" .selected=${live(!a.entity_type)}>Auto</option>
                  <option value="PERSON" .selected=${live(a.entity_type === 'PERSON')}>Person</option>
                  <option value="ORG" .selected=${live(a.entity_type === 'ORG')}>Org</option>
                </select>
              </td>
              <td><input type="text" data-af="aliases" .value=${live((a.aliases || []).join(', '))} placeholder="EA, Authority" aria-label="Aliases" /></td>
              <td class="col-act"><button type="button" class="btn sm danger" data-remove-alias=${idx} title="Remove alias" aria-label="Remove alias">${iconTrash}</button></td>
            </tr>
          `,
          )}
        </tbody>
      </table>
    `,
      this.aliasesListEl,
    );
  }

  private speakerLabelById(id: string): string {
    const found = this.namedSpeakers.find((s) => s.id === id);
    if (found) return found.label;
    return this.extraSpeakerLabels.get(id) || id;
  }

  private renderWatchlist(): void {
    this.watchlistCountEl.textContent = `${this.watchlist.length} rule${this.watchlist.length === 1 ? '' : 's'}`;
    if (this.watchlist.length === 0) {
      this.renderLit(
        html`<div class="empty-guide">
        <div class="empty-guide-copy">
          <span class="empty-guide-title">No watchlist rules yet</span>
          <span class="empty-guide-desc">Track keywords, named speaker voiceprints, or semantic concepts—or start with an example rule.</span>
        </div>
        <button type="button" class="btn sm" data-add-example-watchlist>${iconPlus} Add example rule</button>
      </div>`,
        this.watchlistListEl,
      );
      return;
    }

    this.renderLit(
      html`
      <div class="watch-list">
        ${this.watchlist.map((w, idx) => {
          const selectedSpeakerIds = w.speaker_ids || [];
          const availableSpeakers = this.namedSpeakers.filter(
            (sp) => !selectedSpeakerIds.includes(sp.id),
          );
          const thr =
            w.semantic_threshold && w.semantic_threshold > 0 ? w.semantic_threshold : 0.62;
          return html`
            <div class="watch-card" data-watch-row=${idx}>
              <div class="watch-card-head">
                <input
                  type="text"
                  class="watch-name-input"
                  data-wf="name"
                  .value=${live(w.name)}
                  placeholder="Rule Name (e.g. Housing Policy, Mayor Watch)"
                  aria-label="Rule name"
                />
                <div class="watch-head-controls">
                  <label class="check">
                    <input type="checkbox" data-wf="enabled" .checked=${live(w.enabled)} />
                    Enabled
                  </label>
                  <label class="check">
                    <input type="checkbox" data-wf="email_enabled" .checked=${live(w.email_enabled)} />
                    Email
                  </label>
                  <button
                    type="button"
                    class="btn sm danger"
                    data-remove-watchlist=${idx}
                    title="Remove rule"
                    aria-label="Remove rule"
                  >${iconTrash}</button>
                </div>
              </div>

              <div class="field-grid watch-grid">
                <label class="field wide">
                  Keywords &amp; Aliases (comma-separated)
                  <input
                    type="text"
                    data-wf="terms"
                    .value=${live((w.terms || []).join(', '))}
                    placeholder="Example Authority, outage"
                    aria-label="Match terms"
                  />
                </label>
                <label class="field">
                  Stations (blank = all)
                  <input
                    type="text"
                    data-wf="station_ids"
                    .value=${live((w.station_ids || []).join(', '))}
                    placeholder="All stations"
                    aria-label="Station IDs"
                  />
                </label>
                <label class="field">
                  Cooldown (min)
                  <input
                    type="number"
                    min="1"
                    max="1440"
                    data-wf="cooldown_minutes"
                    .value=${live(String(w.cooldown_minutes || 30))}
                    aria-label="Cooldown minutes"
                  />
                </label>
              </div>

              <div class="watch-triggers">
                <div class="field">
                  <span class="field-title-row">
                    <span>Voice Trigger (Speakers)</span>
                    ${!this.speakersEnabled ? html`<span class="meta">(diarizer disabled)</span>` : null}
                  </span>
                  <div class="watch-speaker-row">
                    ${selectedSpeakerIds.map(
                      (sid) => html`
                        <span class="watch-chip">
                          ${iconMic}
                          <span>${this.speakerLabelById(sid)}</span>
                          <button
                            type="button"
                            class="watch-chip-rm"
                            data-remove-watch-speaker=${sid}
                            aria-label=${`Remove ${this.speakerLabelById(sid)}`}
                          >✕</button>
                        </span>
                      `,
                    )}
                    <select
                      data-wf="add_speaker"
                      aria-label="Add speaker to watchlist rule"
                      ?disabled=${availableSpeakers.length === 0}
                    >
                      <option value="">
                        ${
                          this.namedSpeakers.length === 0
                            ? 'No named speakers yet (name voices in /speakers)'
                            : availableSpeakers.length === 0
                              ? 'All named speakers added'
                              : '+ Add named speaker…'
                        }
                      </option>
                      ${availableSpeakers.map(
                        (sp) => html`<option value=${sp.id}>${sp.label}</option>`,
                      )}
                    </select>
                  </div>
                </div>

                <div class="field">
                  <span class="field-title-row">
                    <span>Semantic Concept Trigger</span>
                    <span class="meta">
                      Min similarity: <strong data-wf-threshold-val>${Math.round(thr * 100)}%</strong>
                      ${
                        !this.semanticAvailable
                          ? ' · embeddings disabled'
                          : (w.semantic_query || '').trim()
                            ? w.semantic_model
                              ? ` · embedded (${w.semantic_model})`
                              : ' · pending embed'
                            : ''
                      }
                    </span>
                  </span>
                  <div class="watch-semantic-row">
                    <input
                      type="text"
                      data-wf="semantic_query"
                      .value=${live(w.semantic_query || '')}
                      placeholder="e.g. housing affordability and rent control debate"
                      aria-label="Semantic concept"
                    />
                    <input
                      type="range"
                      min="0.30"
                      max="0.95"
                      step="0.01"
                      data-wf="semantic_threshold"
                      .value=${live(String(thr))}
                      title="Minimum cosine similarity threshold"
                      aria-label="Semantic similarity threshold"
                      ?disabled=${!this.semanticAvailable && !w.semantic_query}
                    />
                  </div>
                </div>
              </div>
            </div>
          `;
        })}
      </div>
    `,
      this.watchlistListEl,
    );
  }

  private renderStations(): void {
    if (this.stations.length === 0) {
      this.renderLit(
        html`<div class="empty-guide">
        <div class="empty-guide-copy">
          <span class="empty-guide-title">No stations configured</span>
          <span class="empty-guide-desc">Add your first station or import an existing YAML settings backup.</span>
        </div>
        <div class="group">
          <button type="button" class="btn sm primary" data-empty-add-station>${iconPlus} Add a station</button>
          <button type="button" class="btn sm" data-empty-import-yaml>${iconUpload} Import YAML</button>
        </div>
      </div>`,
        this.stationListEl,
      );
      return;
    }

    this.renderLit(
      html`${this.stations.map(
        (st, idx) => html`
        <div class="station-card" data-st-idx=${idx}>
          <div class="station-top">
            <span class="station-title">${st.name || st.id || 'New Station'}</span>
            <button type="button" class="btn sm danger" data-remove-station=${idx}>${iconTrash} Remove</button>
          </div>

          <div class="field-grid">
            <label class="field">
              ID (slug)
              <input type="text" data-f="id" .value=${live(st.id)} placeholder="station-id" />
            </label>
            <label class="field">
              Display Name
              <input type="text" data-f="name" .value=${live(st.name)} placeholder="Station Name" />
            </label>
            <label class="field wide">
              Stream URL (Icecast / HLS .m3u8)
              <input type="url" data-f="stream_url" .value=${live(st.stream_url)} placeholder="https://example.com/stream.m3u8" />
            </label>
            <label class="field">
              Recording Mode
              <select data-f="recording_mode" .value=${live(st.recording_mode === 'all' ? 'all' : 'scheduled_shows_only')}>
                <option value="scheduled_shows_only" .selected=${live(st.recording_mode !== 'all')}>Scheduled Shows Only</option>
                <option value="all" .selected=${live(st.recording_mode === 'all')}>24/7 (All)</option>
              </select>
            </label>
            <div class="field">
              <div class="field-label-row">
                <label for=${`language-${idx}`}>Whisper Language</label>
                <details class="help-tip help-tip-inline">
                  <summary aria-label="Whisper language syntax help" title="Whisper language syntax help">${iconHelp}</summary>
                  <div class="help-tip-body">
                    <p>Use a language code such as <code>fr</code>, <code>en</code>, or <code>es</code>, or use <code>&lt;|auto|&gt;</code> to let Whisper detect it. Leave blank to use the worker default.</p>
                  </div>
                </details>
              </div>
              <input id=${`language-${idx}`} type="text" data-f="language" .value=${live(st.language || '')} placeholder="default (auto)" />
            </div>
            <label class="field">
              Transcribe Priority (1–10)
              <input type="number" min="1" max="10" data-f="transcribe_priority" .value=${live(String(st.transcribe_priority ?? 5))} />
            </label>
            <label class="field">
              Bitrate Override (kbps)
              <input type="number" min="0" max="320" data-f="bitrate_kbps" .value=${live(st.bitrate_kbps ? String(st.bitrate_kbps) : '')} placeholder="default (32)" />
            </label>
            <label class="field">
              Channels Override
              <input type="number" min="0" max="2" data-f="channels" .value=${live(st.channels ? String(st.channels) : '')} placeholder="default (1)" />
            </label>
          </div>

          <div class="checks">
            <label class="check">
              <input type="checkbox" data-f="enabled" .checked=${live(st.enabled !== false)} />
              Recording Enabled
            </label>
            <label class="check">
              <input type="checkbox" data-f="transcribe" .checked=${live(st.transcribe !== false)} />
              Transcribe Audio
            </label>
          </div>

          <div class="shows-box">
            <div class="head-row" style="margin-bottom:0.4rem;">
              <div class="meta field-label-row">
                <strong>Show Schedules</strong>
                <span>(days: weekdays, weekends, daily, mon..sun)</span>
                <details class="help-tip help-tip-inline">
                  <summary aria-label="Show schedule days help" title="Show schedule days help">${iconHelp}</summary>
                  <div class="help-tip-body">
                    <p>Enter <code>daily</code>, <code>weekdays</code>, <code>weekends</code>, or individual days <code>mon</code> through <code>sun</code>. Separate multiple days with commas.</p>
                  </div>
                </details>
              </div>
              <button type="button" class="btn sm" data-add-show=${idx}>${iconPlus} Add Show</button>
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
                ${(st.shows || []).map(
                  (sh, sIdx) => html`
                  <tr data-show-row=${sIdx}>
                    <td><input type="text" data-f="id" .value=${live(sh.id)} placeholder="morning-show" aria-label="Show ID" /></td>
                    <td><input type="text" data-f="name" .value=${live(sh.name)} placeholder="Morning Show" aria-label="Show Name" /></td>
                    <td><input type="text" data-f="days" .value=${live((sh.days || []).join(', '))} placeholder="weekdays" aria-label="Days" /></td>
                    <td><input type="time" data-f="start" .value=${live(sh.start)} aria-label="Start time" /></td>
                    <td><input type="time" data-f="end" .value=${live(sh.end)} aria-label="End time" /></td>
                    <td style="text-align:center;"><input type="checkbox" data-f="record" .checked=${live(sh.record !== false)} aria-label="Record show" /></td>
                    <td><button type="button" class="btn sm danger" data-remove-show=${`${idx}:${sIdx}`} title="Remove show" aria-label="Remove show">${iconTrash}</button></td>
                  </tr>
                `,
                )}
              </tbody>
            </table>
          </div>
        </div>
        `,
      )}`,
      this.stationListEl,
    );
  }
}

customElements.define('otr-settings', OtrSettings);
