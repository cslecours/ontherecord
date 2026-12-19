import { html, type TemplateResult } from 'lit-html';
import { fetchSettings, fetchSpeakerDetail, fetchSpeakers } from '../../api';
import type { OtrCustomEvent, SettingsDirtyTab } from '../../dom';
import { iconBell, iconDownload, iconFileText, iconRadio } from '../../icons';
import { withBase } from '../../lib/base';
import { OtrElement } from '../../lib/element';
import { isAbortError } from '../../lib/http';
import { type SettingsTab, settingsTabForSearch } from '../../lib/nav';
import { queryCache, queryKeys } from '../../lib/query';
import { sharedStyles } from '../../shared-styles';
import type { OtrSettingsAliases } from './otr-settings-aliases';
import type { OtrSettingsBackup } from './otr-settings-backup';
import type { OtrSettingsGlossary } from './otr-settings-glossary';
import type { OtrSettingsStations } from './otr-settings-stations';
import type { OtrSettingsWatchlist } from './otr-settings-watchlist';
import { settingsStyles } from './settings-styles';
import './otr-settings-stations';
import './otr-settings-watchlist';
import './otr-settings-aliases';
import './otr-settings-glossary';
import './otr-settings-backup';

type DirtyTabs = Record<SettingsDirtyTab, boolean>;

export class OtrSettings extends OtrElement {
  private activeTab: SettingsTab = 'stations';
  private dirtyTabs: DirtyTabs = {
    stations: false,
    watchlist: false,
    aliases: false,
    glossary: false,
  };
  private loadError = '';

  constructor() {
    super([sharedStyles, settingsStyles]);
  }

  private get stationsEl(): OtrSettingsStations {
    return this.$<OtrSettingsStations>('otr-settings-stations');
  }

  private get watchlistEl(): OtrSettingsWatchlist {
    return this.$<OtrSettingsWatchlist>('otr-settings-watchlist');
  }

  private get aliasesEl(): OtrSettingsAliases {
    return this.$<OtrSettingsAliases>('otr-settings-aliases');
  }

  private get glossaryEl(): OtrSettingsGlossary {
    return this.$<OtrSettingsGlossary>('otr-settings-glossary');
  }

  private get backupEl(): OtrSettingsBackup {
    return this.$<OtrSettingsBackup>('otr-settings-backup');
  }

  private get intelDirty(): boolean {
    return this.dirtyTabs.watchlist || this.dirtyTabs.aliases;
  }

  private get hasUnsavedChanges(): boolean {
    return this.dirtyTabs.stations || this.intelDirty || this.dirtyTabs.glossary;
  }

  protected onConnect(): void {
    this.setActiveTab(settingsTabForSearch(window.location.search), false);
    window.addEventListener(
      'beforeunload',
      (e) => {
        if (this.hasUnsavedChanges) {
          e.preventDefault();
        }
      },
      { signal: this.signal },
    );

    const exampleRequested =
      new URLSearchParams(window.location.search).get('example') === 'watchlist';
    void this.load().then((loaded) => {
      if (loaded && exampleRequested && this.watchlistEl.watchlistCount === 0) {
        this.watchlistEl.addExampleWatchlistRule();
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
    this.activeTab = tab;
    this.renderView();
    if (updateURL) {
      const next = withBase(tab === 'stations' ? '/settings' : `/settings?tab=${tab}`);
      if (window.location.pathname + window.location.search !== next) {
        window.history.replaceState({}, '', next);
      }
    }
  }

  private onDirtyChange(e: OtrCustomEvent<'dirty-change'>): void {
    const detail = e.detail;
    if (!detail) return;
    if (this.dirtyTabs[detail.tab] !== detail.dirty) {
      this.dirtyTabs = { ...this.dirtyTabs, [detail.tab]: detail.dirty };
      this.renderView();
    }
  }

  private async load(): Promise<boolean> {
    const signal = this.nextRequestSignal('load');
    this.loadError = '';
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

      const namedSpeakers = spkRes?.speakers || [];
      const extraSpeakerLabels = new Map<string, string>();
      const knownIDs = new Set(namedSpeakers.map((s) => s.id));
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
            extraSpeakerLabels.set(res.value.speaker.id, res.value.speaker.label);
          }
        }
      }

      this.dirtyTabs = { stations: false, watchlist: false, aliases: false, glossary: false };
      this.renderView();
      this.stationsEl.setData(data.stations || []);
      this.watchlistEl.setData({
        watchlist: data.watchlist || [],
        namedSpeakers,
        extraSpeakerLabels,
        semanticAvailable: Boolean(data.semantic_available),
        speakersEnabled: data.speakers_enabled !== false,
      });
      this.aliasesEl.setData(data.aliases || []);
      this.glossaryEl.setData(data.glossary || []);
      return true;
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return false;
      const msg = `Failed to load settings: ${(err as Error).message}`;
      this.loadError = msg;
      this.backupEl.setFeedback(msg, true);
      this.renderView();
      return false;
    }
  }

  protected render(): TemplateResult {
    const tabs: Array<{
      id: SettingsTab;
      label: string;
      icon: TemplateResult;
      dirty?: boolean;
    }> = [
      {
        id: 'stations',
        label: 'Stations & Schedules',
        icon: iconRadio,
        dirty: this.dirtyTabs.stations,
      },
      {
        id: 'intel',
        label: 'Watchlist & Aliases',
        icon: iconBell,
        dirty: this.intelDirty,
      },
      {
        id: 'glossary',
        label: 'Whisper Glossary',
        icon: iconFileText,
        dirty: this.dirtyTabs.glossary,
      },
      { id: 'backup', label: 'Backup', icon: iconDownload },
    ];

    return html`
      <div class="stack">
        <section class="card subnav-card">
          <div class="subnav" role="tablist" aria-label="Settings sections">
            ${tabs.map(
              (t) => html`
                <button
                  type="button"
                  class=${`subtab ${this.activeTab === t.id ? 'active' : ''} ${t.dirty ? 'dirty' : ''}`}
                  role="tab"
                  aria-selected=${String(this.activeTab === t.id)}
                  @click=${() => this.setActiveTab(t.id, true)}
                >
                  ${t.icon}<span>${t.label}</span>
                  ${t.dirty !== undefined ? html`<span class="dirty-dot" aria-hidden="true"></span>` : null}
                </button>
              `,
            )}
          </div>
        </section>

        ${this.loadError ? html`<div class="err" role="alert">${this.loadError}</div>` : null}

        <div class=${`tab-panel ${this.activeTab === 'stations' ? '' : 'hidden'}`}>
          <otr-settings-stations
            @dirty-change=${(e: OtrCustomEvent<'dirty-change'>) => this.onDirtyChange(e)}
            @settings-saved=${() => void this.load()}
            @request-import-yaml=${() => {
              this.setActiveTab('backup', true);
              this.backupEl.triggerImport();
            }}
          ></otr-settings-stations>
        </div>

        <div class=${`tab-panel ${this.activeTab === 'intel' ? '' : 'hidden'}`}>
          <otr-settings-watchlist
            @dirty-change=${(e: OtrCustomEvent<'dirty-change'>) => this.onDirtyChange(e)}
          ></otr-settings-watchlist>
          <otr-settings-aliases
            @dirty-change=${(e: OtrCustomEvent<'dirty-change'>) => this.onDirtyChange(e)}
          ></otr-settings-aliases>
        </div>

        <div class=${`tab-panel ${this.activeTab === 'glossary' ? '' : 'hidden'}`}>
          <otr-settings-glossary
            @dirty-change=${(e: OtrCustomEvent<'dirty-change'>) => this.onDirtyChange(e)}
          ></otr-settings-glossary>
        </div>

        <div class=${`tab-panel ${this.activeTab === 'backup' ? '' : 'hidden'}`}>
          <otr-settings-backup
            @settings-imported=${() => void this.load()}
          ></otr-settings-backup>
        </div>
      </div>
    `;
  }
}

customElements.define('otr-settings', OtrSettings);
