import { html, type TemplateResult } from 'lit-html';
import {
  iconActivity,
  iconBook,
  iconBookmark,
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
  iconSun,
  iconUsers,
} from '../../icons';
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
  readThemePreference,
  THEME_STORAGE_KEY,
  type ThemePreference,
  themeLabel,
} from '../../lib/theme';
import { playerController } from '../../player-controller';
import { createSheet, sharedStyles } from '../../shared-styles';
import appCSS from './otr-app.css?inline';
import type { OtrHelpDialog } from './otr-help-dialog';
import './otr-player-dock';
import type { OtrThemeDialog } from './otr-theme-dialog';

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

const appSheet = createSheet(appCSS);

export class OtrApp extends OtrElement {
  private navSeq = 0;
  private dialogSeq = 0;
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
  private helpDialogEl: OtrHelpDialog | null = null;
  private themeDialogEl: OtrThemeDialog | null = null;
  private helpDialogLoading: Promise<OtrHelpDialog> | null = null;
  private themeDialogLoading: Promise<OtrThemeDialog> | null = null;
  private themePref: ThemePreference = 'system';

  constructor() {
    super([sharedStyles, appSheet]);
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
    this.sectionLinks = this.$all<HTMLAnchorElement>('[data-section]');
    this.setMobileMenuOpen(false);
  }

  protected bindEvents(): void {
    const openTheme = () => void this.openThemeDialog();
    this.themeTopBtn.addEventListener('click', openTheme);
    this.themeSideBtn.addEventListener('click', openTheme);

    const openHelp = () => void this.openHelpDialog();
    this.helpTopBtn.addEventListener('click', openHelp);
    this.helpSideBtn.addEventListener('click', openHelp);

    this.root.addEventListener('theme-change', (e: Event) => {
      const next = (e as CustomEvent<{ theme: ThemePreference }>).detail?.theme;
      if (!next) return;
      this.themePref = next;
      this.renderThemeButtons();
    });

    // Restore global player shortcuts (Space / arrows) once all modal dialogs are closed.
    this.root.addEventListener('dialog-close', () => {
      if (!this.helpDialogEl?.isOpen && !this.themeDialogEl?.isOpen) {
        playerController.setGlobalKeysSuspended(false);
      }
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
          this.themeDialogEl?.setTheme(this.themePref);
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
            if (this.helpDialogEl?.isOpen) this.helpDialogEl.close();
            else void this.openHelpDialog();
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

  private async ensureHelpDialog(): Promise<OtrHelpDialog> {
    if (this.helpDialogEl) return this.helpDialogEl;
    if (!this.helpDialogLoading) {
      this.helpDialogLoading = import('./otr-help-dialog')
        .then(() => {
          if (!this.helpDialogEl) {
            const el = document.createElement('otr-help-dialog') as OtrHelpDialog;
            this.root.appendChild(el);
            this.helpDialogEl = el;
          }
          return this.helpDialogEl;
        })
        .catch((err) => {
          this.helpDialogLoading = null;
          throw err;
        });
    }
    return this.helpDialogLoading;
  }

  private async ensureThemeDialog(): Promise<OtrThemeDialog> {
    if (this.themeDialogEl) return this.themeDialogEl;
    if (!this.themeDialogLoading) {
      this.themeDialogLoading = import('./otr-theme-dialog')
        .then(() => {
          if (!this.themeDialogEl) {
            const el = document.createElement('otr-theme-dialog') as OtrThemeDialog;
            this.root.appendChild(el);
            this.themeDialogEl = el;
          }
          return this.themeDialogEl;
        })
        .catch((err) => {
          this.themeDialogLoading = null;
          throw err;
        });
    }
    return this.themeDialogLoading;
  }

  private async openHelpDialog(): Promise<void> {
    if (this.helpDialogEl?.isOpen) return;
    const seq = ++this.dialogSeq;
    this.themeDialogEl?.close();
    this.setMobileMenuOpen(false);
    let dialog: OtrHelpDialog;
    try {
      dialog = await this.ensureHelpDialog();
    } catch (err) {
      console.error('Failed to load help dialog:', err);
      return;
    }
    if (seq !== this.dialogSeq || !this.isConnected || dialog.isOpen) return;
    this.themeDialogEl?.close();
    playerController.setGlobalKeysSuspended(true);
    dialog.open();
  }

  private async openThemeDialog(): Promise<void> {
    if (this.themeDialogEl?.isOpen) return;
    const seq = ++this.dialogSeq;
    this.helpDialogEl?.close();
    this.setMobileMenuOpen(false);
    let dialog: OtrThemeDialog;
    try {
      dialog = await this.ensureThemeDialog();
    } catch (err) {
      console.error('Failed to load theme dialog:', err);
      return;
    }
    if (seq !== this.dialogSeq || !this.isConnected || dialog.isOpen) return;
    this.helpDialogEl?.close();
    playerController.setGlobalKeysSuspended(true);
    dialog.open(this.themePref);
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
