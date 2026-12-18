import { html, type TemplateResult } from 'lit-html';
import {
  iconActivity,
  iconBook,
  iconBookmark,
  iconCheck,
  iconClose,
  iconGitHub,
  iconHelp,
  iconMenu,
  iconMic,
  iconMonitor,
  iconMoon,
  iconPalette,
  iconPanelLeftClose,
  iconPanelLeftOpen,
  iconPlay,
  iconSearch,
  iconSettings,
  iconShows,
  iconSparkles,
  iconSun,
  iconUsers,
} from '../../icons';
import { POWER_TIPS, renderShortcutRows, SHORTCUT_SCOPES } from '../../lib/docs';
import { OtrElement } from '../../lib/element';
import {
  NAV_ITEMS,
  type NavSection,
  readSidebarCollapsed,
  SIDEBAR_COLLAPSED_KEY,
  sectionForPath,
  sectionLabel,
  writeSidebarCollapsed,
} from '../../lib/nav';
import {
  applyThemePreference,
  isFunTheme,
  normalizeThemePreference,
  pickRandomFunTheme,
  readThemePreference,
  setThemePreference,
  THEME_OPTIONS,
  THEME_STORAGE_KEY,
  type ThemeOption,
  type ThemePreference,
  themeLabel,
} from '../../lib/theme';
import { playerController } from '../../player-controller';
import { createSheet, sharedStyles } from '../../shared-styles';
import tokensCSS from '../../tokens.generated.css?inline';
import appCSS from './otr-app.css?inline';
import './otr-player-dock';

const ROUTES: Record<NavSection, { tag: string; load: () => Promise<unknown> }> = {
  listen: { tag: 'otr-player', load: () => import('../listen/otr-player') },
  shows: { tag: 'otr-shows', load: () => import('../shows/otr-shows') },
  search: { tag: 'otr-search', load: () => import('../search/otr-search') },
  clips: { tag: 'otr-clips', load: () => import('../clips/otr-clips') },
  mentions: { tag: 'otr-mentions', load: () => import('../mentions/otr-mentions') },
  speakers: { tag: 'otr-speakers', load: () => import('../speakers/otr-speakers') },
  system: { tag: 'otr-system', load: () => import('../system/otr-system') },
  settings: { tag: 'otr-settings', load: () => import('../settings/otr-settings') },
  help: { tag: 'otr-help', load: () => import('../help/otr-help') },
};

const SECTION_ICONS: Record<NavSection, TemplateResult> = {
  listen: iconPlay,
  shows: iconShows,
  search: iconSearch,
  clips: iconBookmark,
  mentions: iconUsers,
  speakers: iconMic,
  system: iconActivity,
  settings: iconSettings,
  help: iconBook,
};

const tokensPreviewSheet = createSheet(tokensCSS);
const appSheet = createSheet(appCSS);

export class OtrApp extends OtrElement {
  private navSeq = 0;
  private currentSection: NavSection | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private wideMql: MediaQueryList | null = null;
  private mobileMenuOpen = false;
  private sidebarCollapsed = false;
  private playerDeckVisible = false;
  private syncChromeVars: (() => void) | null = null;

  private outletEl!: HTMLElement;
  private dockEl!: HTMLElement;
  private sectionLinks: HTMLAnchorElement[] = [];
  private topbarEl!: HTMLElement;
  private mobileRouteLabelEl!: HTMLElement;
  private mobileMenuBtn!: HTMLButtonElement;
  private mobileDrawerEl!: HTMLElement;
  private sidebarCollapseBtn!: HTMLButtonElement;
  private themeTopBtn!: HTMLButtonElement;
  private themeSideBtn!: HTMLButtonElement;
  private helpTopBtn!: HTMLButtonElement;
  private helpSideBtn!: HTMLButtonElement;
  private helpDialog!: HTMLDialogElement;
  private themeDialog!: HTMLDialogElement;
  private themeCardBtns: HTMLButtonElement[] = [];
  private themePref: ThemePreference = 'system';

  constructor() {
    super([sharedStyles, tokensPreviewSheet, appSheet]);
  }

  protected renderShell(): void {
    const editorialItems = NAV_ITEMS.filter((i) => i.group === 'editorial');
    const adminItems = NAV_ITEMS.filter((i) => i.group === 'admin');
    const topbarPrimaryItems = NAV_ITEMS.filter((i) => i.section !== 'settings');

    const renderNavLinks = (items: typeof NAV_ITEMS, className: 'sidebar-link' | 'mobile-link') =>
      items.map(
        (item) => html`
          <a
            class=${className}
            href=${item.path}
            data-route=${item.path}
            data-section=${item.section}
            title=${item.label}
            >${SECTION_ICONS[item.section]}<span>${item.label}</span></a
          >
        `,
      );

    this.renderLit(html`
      <aside class="sidebar" id="sidebar" aria-label="Primary navigation">
        <div class="sidebar-head">
          <a class="brand sidebar-brand" href="/" data-route="/">on<span>the</span>record</a>
          <button type="button" class="icon-btn" id="btn-sidebar-collapse" aria-label="Collapse sidebar" title="Collapse sidebar"></button>
        </div>
        <div class="sidebar-scroll">
          <div class="sidebar-group">
            <span class="sidebar-group-lbl">Editorial</span>
            ${renderNavLinks(editorialItems, 'sidebar-link')}
          </div>
          <div class="sidebar-group">
            <span class="sidebar-group-lbl">Admin</span>
            ${renderNavLinks(adminItems, 'sidebar-link')}
          </div>
        </div>
        <div class="sidebar-foot">
          <a
            class="icon-btn foot-icon-btn"
            href="https://github.com/cslecours/ontherecord"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="GitHub repository"
            title="GitHub repository"
            >${iconGitHub}</a
          >
          <button type="button" class="icon-btn foot-icon-btn" id="btn-help-side" aria-label="Shortcuts and tips (?)" title="Shortcuts and tips (?)">${iconHelp}</button>
          <button type="button" class="theme-btn" id="btn-theme-side" aria-label="Theme: Auto" title="Choose theme"></button>
        </div>
      </aside>

      <header class="topbar" id="topbar">
        <div class="topbar-inner">
          <div class="topbar-left">
            <button type="button" class="icon-btn mobile-menu-btn" id="btn-mobile-menu" aria-expanded="false" aria-controls="mobile-drawer" aria-label="Open navigation menu" title="Menu"></button>
            <a class="brand" href="/" data-route="/">on<span>the</span>record</a>
            <button type="button" class="mobile-route-label" id="mobile-route-label" aria-expanded="false" aria-controls="mobile-drawer" aria-label="Open navigation menu">Listen</button>
          </div>

          <nav class="topbar-nav" aria-label="Primary navigation">
            ${topbarPrimaryItems.map(
              (item) => html`
                <a href=${item.path} data-route=${item.path} data-section=${item.section}>
                  ${item.label}
                </a>
              `,
            )}
          </nav>

          <div class="topbar-right">
            <a
              class="icon-btn"
              id="topbar-github"
              href="https://github.com/cslecours/ontherecord"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="GitHub repository"
              title="GitHub repository"
              >${iconGitHub}</a
            >
            <button type="button" class="icon-btn" id="btn-help-top" aria-label="Shortcuts and tips (?)" title="Shortcuts and tips (?)">${iconHelp}</button>
            <a class="icon-btn" id="topbar-settings" href="/settings" data-route="/settings" data-section="settings" aria-label="Settings" title="Settings">${iconSettings}</a>
            <button type="button" class="theme-btn" id="btn-theme-top" aria-label="Theme: Auto" title="Choose theme"></button>
          </div>
        </div>

        <nav class="mobile-drawer" id="mobile-drawer" aria-label="Mobile navigation">
          <div class="mobile-group">
            <span class="mobile-group-lbl">Editorial</span>
            <div class="mobile-links">${renderNavLinks(editorialItems, 'mobile-link')}</div>
          </div>
          <div class="mobile-group">
            <span class="mobile-group-lbl">Admin</span>
            <div class="mobile-links">${renderNavLinks(adminItems, 'mobile-link')}</div>
          </div>
        </nav>
      </header>

      <main>
        <div class="outlet" id="outlet"></div>
      </main>
      <dialog class="otr-dialog" id="help-dialog" aria-labelledby="help-title">
        <div class="dialog-head">
          <h2 id="help-title">${iconHelp} Guide &amp; Shortcuts</h2>
          <button type="button" class="icon-btn" id="btn-help-close" aria-label="Close shortcuts and tips">${iconClose}</button>
        </div>
        <div class="dialog-body help-dialog-body">
          <section>
            <h3>Keyboard Shortcuts</h3>
            ${SHORTCUT_SCOPES.map(
              (scope) => html`
                <div class="help-shortcut-group">
                  <h4>${scope}</h4>
                  <div class="help-shortcut-list">${renderShortcutRows(scope)}</div>
                </div>
              `,
            )}
          </section>
          <section>
            <h3>Power Tips</h3>
            <div class="help-tip-groups">
              ${(['Listen', 'Search', 'Clips', 'Mentions', 'System'] as const).map((area) => {
                const tips = POWER_TIPS.filter((tip) => tip.area === area);
                if (tips.length === 0) return null;
                return html`
                  <div class="help-tip-group">
                    <h4>${area}</h4>
                    ${tips.map(
                      (tip) => html`
                        <div class="help-tip-entry">
                          <strong>${tip.title}</strong>
                          <span>${tip.detail}</span>
                        </div>
                      `,
                    )}
                  </div>
                `;
              })}
            </div>
          </section>
        </div>
        <div class="dialog-foot">
          <span class="meta">Worker setup, deep links, and more live in the full guide.</span>
          <a class="btn sm" href="/help" data-route="/help" id="help-guide-link">${iconBook} Open Guide</a>
        </div>
      </dialog>
      <dialog class="otr-dialog theme-dialog" id="theme-dialog" aria-labelledby="theme-title">
        <div class="dialog-head">
          <h2 id="theme-title">${iconPalette} Themes</h2>
          <button type="button" class="icon-btn" id="btn-theme-close" aria-label="Close theme picker">${iconClose}</button>
        </div>
        <div class="dialog-body theme-dialog-body">
          ${this.renderThemeGroup(
            'Standard',
            THEME_OPTIONS.filter((t) => t.group === 'default'),
          )}
          ${this.renderThemeGroup(
            'Fun Themes',
            THEME_OPTIONS.filter((t) => t.group === 'fun'),
          )}
        </div>
        <div class="dialog-foot">
          <button type="button" class="btn sm" id="btn-theme-random">${iconSparkles} Surprise me</button>
          <button type="button" class="btn sm primary" id="btn-theme-done">Done</button>
        </div>
      </dialog>
      <otr-player-dock></otr-player-dock>
    `);

    this.outletEl = this.$('#outlet');
    this.dockEl = this.$<HTMLElement>('otr-player-dock');
    this.topbarEl = this.$('#topbar');
    this.mobileRouteLabelEl = this.$('#mobile-route-label');
    this.mobileMenuBtn = this.$<HTMLButtonElement>('#btn-mobile-menu');
    this.mobileDrawerEl = this.$('#mobile-drawer');
    this.sidebarCollapseBtn = this.$<HTMLButtonElement>('#btn-sidebar-collapse');
    this.themeTopBtn = this.$<HTMLButtonElement>('#btn-theme-top');
    this.themeSideBtn = this.$<HTMLButtonElement>('#btn-theme-side');
    this.helpTopBtn = this.$<HTMLButtonElement>('#btn-help-top');
    this.helpSideBtn = this.$<HTMLButtonElement>('#btn-help-side');
    this.helpDialog = this.$<HTMLDialogElement>('#help-dialog');
    this.themeDialog = this.$<HTMLDialogElement>('#theme-dialog');
    this.themeCardBtns = this.$all<HTMLButtonElement>('[data-theme-choice]');
    this.sectionLinks = this.$all<HTMLAnchorElement>('[data-section]');
    this.setMobileMenuOpen(false);
  }

  private renderThemeGroup(heading: string, options: readonly ThemeOption[]): TemplateResult {
    const schemeBadge = (scheme: ThemeOption['scheme']) =>
      scheme === 'auto' ? 'OS' : scheme === 'light' ? 'Light' : 'Dark';

    return html`
      <section class="theme-group">
        <h3>${heading}</h3>
        <div class="theme-grid">
          ${options.map(
            (opt) => html`
              <button
                type="button"
                class="theme-card"
                data-theme-choice=${opt.id}
                aria-pressed="false"
              >
                <div class="theme-preview" data-theme-preview=${opt.id} aria-hidden="true">
                  <div class="theme-preview-surface">
                    <div class="theme-preview-row">
                      <span class="theme-preview-sample">Aa</span>
                      <span class="theme-preview-lines">
                        <span class="theme-preview-bar"></span>
                        <span class="theme-preview-line"></span>
                      </span>
                    </div>
                    <span class="theme-preview-pills">
                      <span class="theme-preview-pill accent"></span>
                      <span class="theme-preview-pill band"></span>
                    </span>
                  </div>
                </div>
                <div class="theme-card-head">
                  <span class="theme-card-name">${opt.label}</span>
                  <span class="theme-card-meta">
                    <span class="theme-scheme-tag">${schemeBadge(opt.scheme)}</span>
                    <span class="theme-check" aria-hidden="true">${iconCheck}</span>
                  </span>
                </div>
                <span class="theme-card-tagline">${opt.tagline}</span>
              </button>
            `,
          )}
        </div>
      </section>
    `;
  }

  protected bindEvents(): void {
    const openTheme = () => this.openThemeDialog();
    this.themeTopBtn.addEventListener('click', openTheme);
    this.themeSideBtn.addEventListener('click', openTheme);
    this.$('#btn-theme-close').addEventListener('click', () => this.themeDialog.close());
    this.$('#btn-theme-done').addEventListener('click', () => this.themeDialog.close());
    this.themeDialog.addEventListener('click', (e) => {
      if (e.target === this.themeDialog) this.themeDialog.close();
    });
    this.themeDialog.addEventListener('close', () => {
      if (!this.helpDialog.open) playerController.setGlobalKeysSuspended(false);
    });
    for (const btn of this.themeCardBtns) {
      btn.addEventListener('click', () => {
        const choice = normalizeThemePreference(btn.dataset.themeChoice);
        this.themePref = setThemePreference(choice);
        this.renderThemeButtons();
      });
    }
    this.$('#btn-theme-random').addEventListener('click', () => {
      const next = pickRandomFunTheme(this.themePref);
      this.themePref = setThemePreference(next);
      this.renderThemeButtons();
    });

    const openHelp = () => this.openHelpDialog();
    this.helpTopBtn.addEventListener('click', openHelp);
    this.helpSideBtn.addEventListener('click', openHelp);
    this.$('#btn-help-close').addEventListener('click', () => this.helpDialog.close());
    this.helpDialog.addEventListener('click', (e) => {
      if (e.target === this.helpDialog) this.helpDialog.close();
    });
    this.$('#help-guide-link').addEventListener('click', () => this.helpDialog.close());
    // Suspend global player shortcuts (Space / arrows) while the modal is open.
    this.helpDialog.addEventListener('close', () => {
      if (!this.themeDialog.open) playerController.setGlobalKeysSuspended(false);
    });

    this.sidebarCollapseBtn.addEventListener('click', () => {
      this.sidebarCollapsed = !this.sidebarCollapsed;
      writeSidebarCollapsed(this.sidebarCollapsed);
      this.syncSidebarState();
    });

    this.mobileMenuBtn.addEventListener('click', () => {
      this.setMobileMenuOpen(!this.mobileMenuOpen);
    });
    this.mobileRouteLabelEl.addEventListener('click', () => {
      this.setMobileMenuOpen(!this.mobileMenuOpen);
    });

    this.root.addEventListener('click', (e) => {
      const me = e as MouseEvent;
      if (
        me.defaultPrevented ||
        me.button !== 0 ||
        me.metaKey ||
        me.ctrlKey ||
        me.shiftKey ||
        me.altKey
      ) {
        return;
      }
      const link = (e.target as HTMLElement | null)?.closest<HTMLAnchorElement>('[data-route]');
      if (!link) return;
      e.preventDefault();
      this.navigate(link.dataset.route!);
    });

    const onPrefetch = (e: Event) => {
      const link = (e.target as HTMLElement | null)?.closest<HTMLAnchorElement>('[data-route]');
      if (link) this.prefetch(link.dataset.route!);
    };
    this.root.addEventListener('pointerover', onPrefetch);
    this.root.addEventListener('focusin', onPrefetch);

    this.root.addEventListener('navigate', (e: Event) => {
      const path = (e as CustomEvent<{ path: string }>).detail.path;
      this.navigate(path);
    });

    this.root.addEventListener('player-deck-visibility', (e: Event) => {
      this.playerDeckVisible = Boolean((e as CustomEvent<{ visible: boolean }>).detail?.visible);
      this.syncDockVisibility();
    });
  }

  protected onConnect(): void {
    this.themePref = readThemePreference();
    applyThemePreference(this.themePref);
    this.renderThemeButtons();

    this.sidebarCollapsed = readSidebarCollapsed();
    this.syncSidebarState();

    window.addEventListener(
      'storage',
      (e) => {
        if (e.key === THEME_STORAGE_KEY || e.key === null) {
          this.themePref = readThemePreference();
          applyThemePreference(this.themePref);
          this.renderThemeButtons();
        }
        if (e.key === SIDEBAR_COLLAPSED_KEY || e.key === null) {
          this.sidebarCollapsed = readSidebarCollapsed();
          this.syncSidebarState();
        }
      },
      { signal: this.signal },
    );

    window.addEventListener(
      'pointerdown',
      (e) => {
        if (!this.mobileMenuOpen) return;
        const path = e.composedPath();
        if (!path.includes(this.topbarEl)) {
          this.setMobileMenuOpen(false);
        }
      },
      { signal: this.signal },
    );

    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key === '?' && !e.metaKey && !e.ctrlKey && !e.altKey) {
          const origin = (e.composedPath()[0] ?? e.target) as HTMLElement | null;
          if (
            origin?.tagName !== 'INPUT' &&
            origin?.tagName !== 'TEXTAREA' &&
            origin?.tagName !== 'SELECT' &&
            !origin?.isContentEditable
          ) {
            e.preventDefault();
            if (this.helpDialog.open) this.helpDialog.close();
            else this.openHelpDialog();
            return;
          }
        }
        if (e.key === 'Escape' && this.mobileMenuOpen) {
          this.setMobileMenuOpen(false);
          this.mobileMenuBtn.focus();
        }
      },
      { signal: this.signal },
    );

    playerController.bindGlobalKeys();
    this.observeChromeSizes();
    void this.renderRoute();
    window.addEventListener('popstate', () => void this.renderRoute(), { signal: this.signal });
  }

  protected onDisconnect(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.wideMql = null;
  }

  private openHelpDialog(): void {
    if (this.helpDialog.open) return;
    if (this.themeDialog.open) this.themeDialog.close();
    this.setMobileMenuOpen(false);
    playerController.setGlobalKeysSuspended(true);
    this.helpDialog.showModal();
  }

  private openThemeDialog(): void {
    if (this.themeDialog.open) return;
    if (this.helpDialog.open) this.helpDialog.close();
    this.setMobileMenuOpen(false);
    playerController.setGlobalKeysSuspended(true);
    this.renderThemeButtons();
    this.themeDialog.showModal();
  }

  private syncSidebarState(): void {
    this.toggleAttribute('sidebar-collapsed', this.sidebarCollapsed);
    this.renderLit(
      html`${this.sidebarCollapsed ? iconPanelLeftOpen : iconPanelLeftClose}`,
      this.sidebarCollapseBtn,
    );
    const label = this.sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar';
    this.sidebarCollapseBtn.setAttribute('aria-label', label);
    this.sidebarCollapseBtn.title = label;
  }

  private setMobileMenuOpen(open: boolean): void {
    this.mobileMenuOpen = open;
    this.mobileDrawerEl.classList.toggle('open', open);
    this.mobileMenuBtn.classList.toggle('active', open);
    this.mobileMenuBtn.setAttribute('aria-expanded', String(open));
    this.mobileRouteLabelEl.classList.toggle('active', open);
    this.mobileRouteLabelEl.setAttribute('aria-expanded', String(open));
    this.renderLit(html`${open ? iconClose : iconMenu}`, this.mobileMenuBtn);
    this.mobileMenuBtn.setAttribute(
      'aria-label',
      open ? 'Close navigation menu' : 'Open navigation menu',
    );
  }

  private renderThemeButtons(): void {
    const label = themeLabel(this.themePref);
    const fun = isFunTheme(this.themePref);
    const icon =
      this.themePref === 'light'
        ? iconSun
        : this.themePref === 'dark'
          ? iconMoon
          : fun
            ? iconPalette
            : iconMonitor;
    for (const btn of [this.themeTopBtn, this.themeSideBtn]) {
      this.renderLit(
        html`${icon}<span>${label}</span>${fun ? html`<i class="theme-active-dot" aria-hidden="true"></i>` : null}`,
        btn,
      );
      btn.setAttribute('aria-label', `Theme: ${label}. Click to choose theme.`);
      btn.title = `Theme: ${label} (click to choose theme)`;
    }
    for (const card of this.themeCardBtns) {
      const active = card.dataset.themeChoice === this.themePref;
      card.classList.toggle('active', active);
      card.setAttribute('aria-pressed', String(active));
    }
  }

  private syncDockVisibility(): void {
    const hideDock = this.currentSection === 'listen' && this.playerDeckVisible;
    this.dockEl?.toggleAttribute('dock-hidden', hideDock);
    this.syncChromeVars?.();
  }

  private observeChromeSizes(): void {
    this.resizeObserver?.disconnect();
    const header = this.topbarEl;
    const dock = this.dockEl;
    const syncVars = () => {
      const headerHeight = header ? Math.ceil(header.getBoundingClientRect().height) : 0;
      document.documentElement.style.setProperty('--header-height', `${headerHeight}px`);
      if (dock) {
        const dockHeight = dock.hasAttribute('dock-hidden')
          ? 0
          : Math.ceil(dock.getBoundingClientRect().height);
        document.documentElement.style.setProperty('--dock-height', `${dockHeight}px`);
      }
    };
    this.syncChromeVars = syncVars;
    syncVars();
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(syncVars);
      if (header) this.resizeObserver.observe(header);
      if (dock) this.resizeObserver.observe(dock);
    }
    if (typeof window.matchMedia === 'function') {
      this.wideMql = window.matchMedia('(min-width: 1280px)');
      this.wideMql.addEventListener(
        'change',
        () => {
          if (this.mobileMenuOpen) this.setMobileMenuOpen(false);
          syncVars();
        },
        { signal: this.signal },
      );
      const medMql = window.matchMedia('(min-width: 760px)');
      medMql.addEventListener(
        'change',
        (ev) => {
          if (ev.matches && this.mobileMenuOpen) this.setMobileMenuOpen(false);
          syncVars();
        },
        { signal: this.signal },
      );
    }
  }

  private navigate(path: string): void {
    this.setMobileMenuOpen(false);
    const current = window.location.pathname + window.location.search;
    if (path !== current) {
      window.history.pushState({}, '', path);
    }
    void this.renderRoute();
  }

  private prefetch(path: string): void {
    const pathname = path.split('?')[0] || '/';
    const cfg = ROUTES[sectionForPath(pathname)];
    if (!customElements.get(cfg.tag)) {
      void cfg.load().catch(() => {
        // Ignore transient prefetch errors; navigation will retry and report if needed.
      });
    }
  }

  private async renderRoute(): Promise<void> {
    const section = sectionForPath(window.location.pathname);
    const prevSection = this.currentSection;
    const cfg = ROUTES[section];
    const seq = ++this.navSeq;

    for (const a of this.sectionLinks) {
      const isActive = a.dataset.section === section;
      a.classList.toggle('active', isActive);
      if (isActive) {
        a.setAttribute('aria-current', 'page');
      } else {
        a.removeAttribute('aria-current');
      }
    }
    this.mobileRouteLabelEl.textContent = sectionLabel(section);

    if (!customElements.get(cfg.tag)) {
      try {
        await cfg.load();
      } catch (err) {
        if (seq !== this.navSeq) return;
        const p = document.createElement('p');
        p.className = 'route-err';
        p.textContent = `Failed to load view: ${(err as Error).message}`;
        this.outletEl.replaceChildren(p);
        return;
      }
      if (seq !== this.navSeq) return;
    }

    const alreadyMounted =
      prevSection === section && this.outletEl.firstElementChild?.tagName.toLowerCase() === cfg.tag;
    this.currentSection = section;

    if (!alreadyMounted) {
      this.outletEl.replaceChildren(document.createElement(cfg.tag));
      if (prevSection != null) {
        window.scrollTo({ top: 0, behavior: 'auto' });
      }
    }

    if (section === 'listen') {
      if (!alreadyMounted) {
        this.playerDeckVisible = true;
      }
      this.syncDockVisibility();
      if (prevSection === 'settings') {
        void playerController.refreshStations().catch(() => {});
      }
      void playerController.openFromRouteSearch(window.location.search);
    } else {
      this.playerDeckVisible = false;
      this.syncDockVisibility();
      if (alreadyMounted) {
        const el = this.outletEl.firstElementChild as
          | (HTMLElement & { syncRoute?: () => void })
          | null;
        el?.syncRoute?.();
      }
      void playerController.ensureInitialized();
    }
  }
}

customElements.define('otr-app', OtrApp);
