import { iconMonitor, iconMoon, iconSun } from '../icons';
import { OtrElement } from '../lib/element';
import {
  applyThemePreference,
  nextThemePreference,
  readThemePreference,
  setThemePreference,
  systemPrefersLight,
  THEME_STORAGE_KEY,
  type ThemePreference,
  themeLabel,
} from '../lib/theme';
import { playerController } from '../player-controller';
import { createSheet } from '../shared-styles';
import appCSS from './otr-app.css?inline';
import './otr-player-dock';

type Route = 'listen' | 'search' | 'clips' | 'mentions' | 'jobs' | 'status' | 'settings' | 'chunks';

const ROUTES: Record<Route, { tag: string; load: () => Promise<unknown> }> = {
  listen: { tag: 'otr-player', load: () => import('./otr-player') },
  search: { tag: 'otr-search', load: () => import('./otr-search') },
  clips: { tag: 'otr-clips', load: () => import('./otr-clips') },
  mentions: { tag: 'otr-mentions', load: () => import('./otr-mentions') },
  jobs: { tag: 'otr-jobs', load: () => import('./otr-jobs') },
  status: { tag: 'otr-status', load: () => import('./otr-status') },
  settings: { tag: 'otr-settings', load: () => import('./otr-settings') },
  chunks: { tag: 'otr-chunks', load: () => import('./otr-chunks') },
};

const appSheet = createSheet(appCSS);

export class OtrApp extends OtrElement {
  private navSeq = 0;
  private currentRoute: Route | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private outletEl!: HTMLElement;
  private navLinks: HTMLAnchorElement[] = [];
  private themeBtn!: HTMLButtonElement;
  private themePref: ThemePreference = 'system';

  constructor() {
    super([appSheet]);
  }

  protected renderShell(): void {
    this.root.innerHTML = `
      <header>
        <a class="brand" href="/" data-route="/">on<span>the</span>record</a>
        <div class="header-right">
          <nav>
            <a href="/listen" data-route="/listen">Listen</a>
            <a href="/search" data-route="/search">Search</a>
            <a href="/clips" data-route="/clips">Clips</a>
            <a href="/mentions" data-route="/mentions">Mentions</a>
            <a href="/jobs" data-route="/jobs">Jobs</a>
            <a href="/status" data-route="/status">Status</a>
            <a href="/settings" data-route="/settings">Settings</a>
            <a href="/chunks" data-route="/chunks">Raw Chunks</a>
          </nav>
          <button type="button" class="theme-btn" id="btn-theme" aria-label="Theme: Auto" title="Switch theme (Auto / Light / Dark)"></button>
        </div>
      </header>
      <main id="outlet"></main>
      <otr-player-dock></otr-player-dock>
    `;

    this.outletEl = this.$('#outlet');
    this.navLinks = this.$all<HTMLAnchorElement>('nav a');
    this.themeBtn = this.$<HTMLButtonElement>('#btn-theme');
  }

  protected bindEvents(): void {
    this.themeBtn.addEventListener('click', () => {
      const next = nextThemePreference(this.themePref, systemPrefersLight());
      this.themePref = setThemePreference(next);
      this.renderThemeButton();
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
  }

  protected onConnect(): void {
    this.themePref = readThemePreference();
    applyThemePreference(this.themePref);
    this.renderThemeButton();

    window.addEventListener(
      'storage',
      (e) => {
        if (e.key === THEME_STORAGE_KEY || e.key === null) {
          this.themePref = readThemePreference();
          applyThemePreference(this.themePref);
          this.renderThemeButton();
        }
      },
      { signal: this.signal },
    );

    playerController.bindGlobalKeys();
    this.observeChromeSizes();
    void this.renderRoute();
    window.addEventListener('popstate', () => void this.renderRoute(), { signal: this.signal });
  }

  private renderThemeButton(): void {
    const label = themeLabel(this.themePref);
    const icon =
      this.themePref === 'light' ? iconSun : this.themePref === 'dark' ? iconMoon : iconMonitor;
    this.themeBtn.innerHTML = `${icon}<span>${label}</span>`;
    this.themeBtn.setAttribute('aria-label', `Theme: ${label}. Click to switch.`);
    this.themeBtn.title = `Theme: ${label} (click to cycle Auto / Light / Dark)`;
  }

  protected onDisconnect(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }

  private observeChromeSizes(): void {
    this.resizeObserver?.disconnect();
    const header = this.$opt<HTMLElement>('header');
    const dock = this.$opt<HTMLElement>('otr-player-dock');
    const syncVars = () => {
      if (header) {
        document.documentElement.style.setProperty(
          '--header-height',
          `${Math.ceil(header.getBoundingClientRect().height)}px`,
        );
      }
      if (dock) {
        document.documentElement.style.setProperty(
          '--dock-height',
          `${Math.ceil(dock.getBoundingClientRect().height)}px`,
        );
      }
    };
    syncVars();
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(syncVars);
      if (header) this.resizeObserver.observe(header);
      if (dock) this.resizeObserver.observe(dock);
    }
  }

  private routeForPath(path: string): Route {
    if (path.startsWith('/search')) return 'search';
    if (path.startsWith('/clips')) return 'clips';
    if (path.startsWith('/mentions')) return 'mentions';
    if (path.startsWith('/jobs')) return 'jobs';
    if (path.startsWith('/status')) return 'status';
    if (path.startsWith('/settings')) return 'settings';
    if (path.startsWith('/chunks')) return 'chunks';
    return 'listen';
  }

  private navigate(path: string): void {
    window.history.pushState({}, '', path);
    void this.renderRoute();
  }

  private prefetch(path: string): void {
    const cfg = ROUTES[this.routeForPath(path)];
    if (!customElements.get(cfg.tag)) {
      void cfg.load().catch(() => {
        // Ignore transient prefetch errors; navigation will retry and report if needed.
      });
    }
  }

  private async renderRoute(): Promise<void> {
    const route = this.routeForPath(window.location.pathname);
    const prevRoute = this.currentRoute;
    const cfg = ROUTES[route];
    const seq = ++this.navSeq;

    for (const a of this.navLinks) {
      const target = a.dataset.route!.replace('/', '');
      a.classList.toggle('active', target === route);
    }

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
      prevRoute === route && this.outletEl.firstElementChild?.tagName.toLowerCase() === cfg.tag;
    this.currentRoute = route;

    if (!alreadyMounted) {
      this.outletEl.replaceChildren(document.createElement(cfg.tag));
      if (prevRoute != null) {
        window.scrollTo({ top: 0, behavior: 'auto' });
      }
    }

    if (route === 'listen') {
      if (prevRoute === 'settings') {
        void playerController.refreshStations().catch(() => {});
      }
      void playerController.openFromRouteSearch(window.location.search);
    } else {
      if (route === 'clips' && alreadyMounted) {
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
