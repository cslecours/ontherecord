import './otr-player';
import './otr-search';
import './otr-jobs';
import './otr-status';
import './otr-settings';
import './otr-chunks';

type Route = 'listen' | 'search' | 'jobs' | 'status' | 'settings' | 'chunks';

export class OtrApp extends HTMLElement {
  private root: ShadowRoot;
  private popHandler = () => this.renderRoute();

  constructor() {
    super();
    this.root = this.attachShadow({ mode: 'open' });
  }

  connectedCallback(): void {
    this.renderShell();
    this.renderRoute();
    window.addEventListener('popstate', this.popHandler);
    this.root.addEventListener('navigate', (e: Event) => {
      const path = (e as CustomEvent<{ path: string }>).detail.path;
      this.navigate(path);
    });
  }

  disconnectedCallback(): void {
    window.removeEventListener('popstate', this.popHandler);
  }

  private currentRoute(): Route {
    const p = window.location.pathname;
    if (p.startsWith('/search')) return 'search';
    if (p.startsWith('/jobs')) return 'jobs';
    if (p.startsWith('/status')) return 'status';
    if (p.startsWith('/settings')) return 'settings';
    if (p.startsWith('/chunks')) return 'chunks';
    return 'listen';
  }

  private navigate(path: string): void {
    window.history.pushState({}, '', path);
    this.renderRoute();
  }

  private renderShell(): void {
    this.root.innerHTML = `
      <style>
        :host { display: block; min-height: 100vh; }
        header {
          display: flex;
          flex-wrap: wrap;
          justify-content: space-between;
          align-items: center;
          gap: 0.75rem;
          padding: 0.85rem 1.5rem;
          background: #141923;
          border-bottom: 1px solid #262f42;
        }
        .brand {
          font-size: 1.1rem;
          font-weight: 800;
          letter-spacing: 0.02em;
          cursor: pointer;
          color: #f8fafc;
          text-decoration: none;
        }
        .brand span { color: #60a5fa; }
        nav { display: flex; flex-wrap: wrap; gap: 1.2rem; }
        nav a {
          color: #8c96ad;
          text-decoration: none;
          font-weight: 600;
          font-size: 0.92rem;
          padding: 0.25rem 0;
          border-bottom: 2px solid transparent;
        }
        nav a:hover { color: #e8ecf5; }
        nav a.active { color: #fff; border-bottom-color: #60a5fa; }
        main {
          max-width: 1140px;
          margin: 1.4rem auto;
          padding: 0 1.25rem 2.5rem;
        }
      </style>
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
    `;

    this.root.querySelectorAll<HTMLAnchorElement>('[data-route]').forEach((a) => {
      a.addEventListener('click', (e) => {
        e.preventDefault();
        this.navigate(a.dataset.route!);
      });
    });
  }

  private renderRoute(): void {
    const route = this.currentRoute();
    this.root.querySelectorAll<HTMLAnchorElement>('nav a').forEach((a) => {
      const target = a.dataset.route!.replace('/', '');
      a.classList.toggle('active', target === route);
    });

    const outlet = this.root.querySelector('#outlet')!;
    outlet.innerHTML = '';
    if (route === 'search') {
      outlet.appendChild(document.createElement('otr-search'));
    } else if (route === 'jobs') {
      outlet.appendChild(document.createElement('otr-jobs'));
    } else if (route === 'status') {
      outlet.appendChild(document.createElement('otr-status'));
    } else if (route === 'settings') {
      outlet.appendChild(document.createElement('otr-settings'));
    } else if (route === 'chunks') {
      outlet.appendChild(document.createElement('otr-chunks'));
    } else {
      outlet.appendChild(document.createElement('otr-player'));
    }
  }
}

customElements.define('otr-app', OtrApp);
