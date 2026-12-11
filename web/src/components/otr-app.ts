import { OtrElement } from '../lib/element';
import { playerController } from '../player-controller';
import { createSheet } from '../shared-styles';
import './otr-player-dock';

type Route = 'listen' | 'search' | 'jobs' | 'status' | 'settings' | 'chunks';

const ROUTES: Record<Route, { tag: string; load: () => Promise<unknown> }> = {
  listen: { tag: 'otr-player', load: () => import('./otr-player') },
  search: { tag: 'otr-search', load: () => import('./otr-search') },
  jobs: { tag: 'otr-jobs', load: () => import('./otr-jobs') },
  status: { tag: 'otr-status', load: () => import('./otr-status') },
  settings: { tag: 'otr-settings', load: () => import('./otr-settings') },
  chunks: { tag: 'otr-chunks', load: () => import('./otr-chunks') },
};

const appSheet = createSheet(`
  :host { display: block; min-height: 100vh; }
  header {
    position: sticky;
    top: 0;
    z-index: 90;
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.75rem;
    padding: 0.85rem 1.5rem;
    background: rgba(20, 25, 35, 0.94);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
    border-bottom: 1px solid var(--border, #262f42);
  }
  .brand {
    font-size: 1.1rem;
    font-weight: 800;
    letter-spacing: 0.02em;
    cursor: pointer;
    color: var(--text-strong, #f8fafc);
    text-decoration: none;
  }
  .brand span { color: var(--accent, #60a5fa); }
  nav { display: flex; flex-wrap: wrap; gap: 1.2rem; }
  nav a {
    color: var(--muted, #8c96ad);
    text-decoration: none;
    font-weight: 600;
    font-size: 0.92rem;
    padding: 0.25rem 0;
    border-bottom: 2px solid transparent;
  }
  nav a:hover { color: var(--text, #e8ecf5); }
  nav a.active { color: #fff; border-bottom-color: var(--accent, #60a5fa); }
  :is(a, button):focus-visible {
    outline: 2px solid var(--accent, #60a5fa);
    outline-offset: 3px;
    border-radius: 4px;
  }
  main {
    max-width: 1140px;
    margin: 1.4rem auto 0;
    padding: 0 1.25rem calc(var(--dock-height, 130px) + 1.75rem);
  }
  .route-err { color: var(--red, #ef4444); font-size: 0.9rem; }
`);

export class OtrApp extends OtrElement {
  private navSeq = 0;
  private currentRoute: Route | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private outletEl!: HTMLElement;
  private navLinks: HTMLAnchorElement[] = [];

  constructor() {
    super([appSheet]);
  }

  protected renderShell(): void {
    this.root.innerHTML = `
      <header>
        <a class="brand" href="/" data-route="/">on<span>the</span>record</a>
        <nav>
          <a href="/listen" data-route="/listen">Listen</a>
          <a href="/search" data-route="/search">Search</a>
          <a href="/jobs" data-route="/jobs">Jobs</a>
          <a href="/status" data-route="/status">Status</a>
          <a href="/settings" data-route="/settings">Settings</a>
          <a href="/chunks" data-route="/chunks">Raw Chunks</a>
        </nav>
      </header>
      <main id="outlet"></main>
      <otr-player-dock></otr-player-dock>
    `;

    this.outletEl = this.$('#outlet');
    this.navLinks = this.$all<HTMLAnchorElement>('nav a');
  }

  protected bindEvents(): void {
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
    playerController.bindGlobalKeys();
    this.observeChromeSizes();
    void this.renderRoute();
    window.addEventListener('popstate', () => void this.renderRoute(), { signal: this.signal });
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
      void playerController.ensureInitialized();
    }
  }
}

customElements.define('otr-app', OtrApp);
