import { html, nothing } from 'lit-html';
import { fetchStatus } from '../../api';
import { navigateTo } from '../../dom';
import { iconBook, iconCopy } from '../../icons';
import {
  buildDeepLinkExamples,
  buildWorkerSnippets,
  type DeepLinkExample,
  renderShortcutRows,
} from '../../lib/docs';
import { OtrElement } from '../../lib/element';
import { isAbortError } from '../../lib/http';
import { queryCache, queryKeys } from '../../lib/query';
import { createSheet, sharedStyles } from '../../shared-styles';
import helpCSS from './otr-help.css?inline';

const helpSheet = createSheet(helpCSS);

export class OtrHelp extends OtrElement {
  private feedbackEl!: HTMLElement;
  private linksEl!: HTMLElement;
  private tocAnimations: Animation[] = [];
  private tocAnimationId = 0;
  private tocExpandedAtScrollY: number | null = null;

  constructor() {
    super([sharedStyles, helpSheet]);
  }

  protected renderShell(): void {
    const snippets = buildWorkerSnippets(window.location.origin);
    this.renderLit(html`
      <div class="stack help-page">
        <section class="card">
          <h1>${iconBook} Guide</h1>
          <p class="meta">Keyboard shortcuts and practical ways to get more from on the record. Press <kbd>?</kbd> anywhere for a quick overlay.</p>
        </section>

        <nav class="card help-toc" aria-label="Table of contents">
          <button type="button" class="btn sm help-toc-toggle" data-toc-toggle aria-controls="help-toc-list" aria-expanded="true" aria-hidden="true" inert hidden><span data-toc-current>Keyboard shortcuts</span></button>
          <div class="help-toc-content">
            <h2>On this page</h2>
            <ol id="help-toc-list">
              <li><a href="#shortcuts" data-toc="shortcuts">Keyboard shortcuts</a></li>
              <li>
                <a href="#workers" data-toc="workers">Connect a Worker</a>
                <ul>
                  ${snippets.map(
                    (snippet) => html`
                      <li>
                        <a href=${`#worker-${snippet.id}`} data-toc=${`worker-${snippet.id}`}>
                          ${snippet.label}
                        </a>
                      </li>
                    `,
                  )}
                </ul>
              </li>
              <li><a href="#useful-links" data-toc="useful-links">Useful Links</a></li>
            </ol>
          </div>
        </nav>

        <section class="card" id="shortcuts">
          <h2>Keyboard shortcuts</h2>
          <div class="help-shortcut-list">${renderShortcutRows()}</div>
        </section>

        <section class="card" id="workers">
          <h2>Connect a Worker</h2>
          <p class="meta">Run a worker on a machine with a supported transcription backend. Replace <code>&lt;WORKER_TOKEN&gt;</code> with the configured token.</p>
          <div class="help-worker-grid">
            ${snippets.map(
              (snippet) => html`
                  <article class="help-worker-card" id=${`worker-${snippet.id}`}>
                    <div class="head-row">
                      <div>
                        <h3>${snippet.label}</h3>
                        <p class="meta">${snippet.subtitle}</p>
                      </div>
                      <button type="button" class="btn sm" data-copy-worker=${snippet.id}>${iconCopy} Copy</button>
                    </div>
                    <div class="code-block">
                      <div class="code-head"><span>${snippet.shell}</span><span>${snippet.badge}</span></div>
                      <pre><code>${snippet.command}</code></pre>
                    </div>
                    <p class="meta">${snippet.notes}</p>
                  </article>
                `,
            )}
          </div>
          <p id="help-feedback" class="feedback" role="status" aria-live="polite"></p>
        </section>

        <section class="card" id="useful-links">
          <h2>Useful Links</h2>
          <div class="help-link-list" id="help-links"></div>
        </section>
      </div>
    `);
    this.feedbackEl = this.$('#help-feedback');
    this.linksEl = this.$('#help-links');
    this.renderLinks(buildDeepLinkExamples(window.location.origin));
  }

  protected bindEvents(): void {
    this.root.addEventListener('click', async (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      const tocToggle = target.closest<HTMLButtonElement>('[data-toc-toggle]');
      if (tocToggle) {
        this.tocExpandedAtScrollY = window.scrollY;
        this.setTocCollapsed(false);
        this.$<HTMLAnchorElement>('.help-toc a[data-toc]').focus();
        return;
      }

      const tocLink = target.closest<HTMLAnchorElement>('a[data-toc]');
      if (tocLink) {
        const me = e as MouseEvent;
        if (me.button !== 0 || me.metaKey || me.ctrlKey || me.shiftKey || me.altKey) return;
        e.preventDefault();
        this.tocExpandedAtScrollY = null;
        const sectionId = tocLink.dataset.toc;
        if (sectionId) this.root.getElementById(sectionId)?.scrollIntoView({ block: 'start' });
        return;
      }

      const navLink = target.closest<HTMLAnchorElement>('a[data-nav]');
      if (navLink) {
        const me = e as MouseEvent;
        if (me.button !== 0 || me.metaKey || me.ctrlKey || me.shiftKey || me.altKey) return;
        e.preventDefault();
        navigateTo(this, navLink.dataset.nav!);
        return;
      }

      const button = target.closest<HTMLButtonElement>('[data-copy-worker]');
      if (!button) return;
      const snippet = buildWorkerSnippets(window.location.origin).find(
        (item) => item.id === button.dataset.copyWorker,
      );
      if (!snippet) return;
      try {
        await navigator.clipboard.writeText(snippet.command);
        this.feedbackEl.textContent = `${snippet.label} instructions copied.`;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.feedbackEl.textContent = `Could not copy instructions: ${message}`;
      }
    });
  }

  protected onConnect(): void {
    this.tocExpandedAtScrollY = null;
    this.updateCurrentToc();
    const shouldCollapse = () => window.scrollY > 0 && window.innerWidth >= 760;
    this.setTocCollapsed(shouldCollapse(), false);

    window.addEventListener(
      'scroll',
      () => {
        this.updateCurrentToc();
        if (
          this.tocExpandedAtScrollY !== null &&
          Math.abs(window.scrollY - this.tocExpandedAtScrollY) < 48
        ) {
          return;
        }
        this.tocExpandedAtScrollY = null;
        this.setTocCollapsed(shouldCollapse());
      },
      { passive: true, signal: this.signal },
    );
    window.addEventListener(
      'resize',
      () => {
        this.tocExpandedAtScrollY = null;
        this.setTocCollapsed(shouldCollapse(), false);
      },
      { passive: true, signal: this.signal },
    );

    const hashId = window.location.hash ? decodeURIComponent(window.location.hash.slice(1)) : '';
    if (hashId) {
      requestAnimationFrame(() => {
        if (!this.signal.aborted) {
          this.root.getElementById(hashId)?.scrollIntoView({ block: 'start' });
        }
      });
    }
    void this.loadStationLinks();
  }

  protected onDisconnect(): void {
    this.tocAnimationId += 1;
    for (const animation of this.tocAnimations) animation.cancel();
    this.tocAnimations = [];
    this.tocExpandedAtScrollY = null;
  }

  private setTocCollapsed(collapsed: boolean, animate = true): void {
    const toc = this.$<HTMLElement>('.help-toc');
    const content = this.$<HTMLElement>('.help-toc-content');
    const toggle = this.$<HTMLButtonElement>('[data-toc-toggle]');
    if (toc.classList.contains('is-collapsed') === collapsed) return;

    const from = toc.getBoundingClientRect();
    for (const animation of this.tocAnimations) animation.cancel();
    this.tocAnimations = [];
    toc.classList.remove('is-animating');

    toc.classList.toggle('is-collapsed', collapsed);
    content.hidden = collapsed;
    toggle.hidden = !collapsed;
    const to = toc.getBoundingClientRect();

    content.hidden = false;
    toggle.hidden = false;
    content.inert = collapsed;
    content.setAttribute('aria-hidden', String(collapsed));
    toggle.inert = !collapsed;
    toggle.setAttribute('aria-hidden', String(!collapsed));
    toggle.setAttribute('aria-expanded', String(!collapsed));

    if (!animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      content.hidden = collapsed;
      toggle.hidden = !collapsed;
      return;
    }

    const animationId = ++this.tocAnimationId;
    const duration = 260;
    const easing = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
    const fullWidth = collapsed ? from.width : to.width;
    const fullHeight = collapsed ? from.height : to.height;
    const pillWidth = collapsed ? to.width : from.width;
    const pillHeight = collapsed ? to.height : from.height;
    const fullRadius = getComputedStyle(toc).getPropertyValue('--radius-xl').trim();
    const pillRadius = getComputedStyle(toc).getPropertyValue('--radius-full').trim();
    const fullClip = `inset(0px 0px 0px 0px round ${fullRadius})`;
    const pillClip = `inset(0px 0px ${Math.max(0, fullHeight - pillHeight)}px ${Math.max(0, fullWidth - pillWidth)}px round ${pillRadius})`;
    toc.style.width = `${fullWidth}px`;
    toc.style.height = `${fullHeight}px`;
    toc.classList.add('is-animating');
    this.tocAnimations = [
      toc.animate(
        collapsed
          ? [{ clipPath: fullClip }, { clipPath: pillClip }]
          : [{ clipPath: pillClip }, { clipPath: fullClip }],
        { duration, easing, fill: 'both' },
      ),
      content.animate(
        collapsed
          ? [
              { opacity: 1, transform: 'translateY(0)' },
              { opacity: 0, transform: 'translateY(-0.25rem)' },
            ]
          : [
              { opacity: 0, transform: 'translateY(-0.25rem)' },
              { opacity: 1, transform: 'translateY(0)' },
            ],
        { duration: collapsed ? 150 : 170, delay: collapsed ? 0 : 50, easing, fill: 'both' },
      ),
      toggle.animate(
        collapsed
          ? [
              { opacity: 0, transform: 'scale(0.9)' },
              { opacity: 1, transform: 'scale(1)' },
            ]
          : [
              { opacity: 1, transform: 'scale(1)' },
              { opacity: 0, transform: 'scale(0.9)' },
            ],
        { duration: collapsed ? 140 : 120, delay: collapsed ? 75 : 0, easing, fill: 'both' },
      ),
    ];

    void Promise.all(
      this.tocAnimations.map((animation) => animation.finished.catch(() => undefined)),
    ).then(() => {
      if (animationId !== this.tocAnimationId) return;
      content.hidden = collapsed;
      toggle.hidden = !collapsed;
      toc.classList.remove('is-animating');
      toc.style.removeProperty('width');
      toc.style.removeProperty('height');
      for (const animation of this.tocAnimations) animation.cancel();
      this.tocAnimations = [];
    });
  }

  private updateCurrentToc(): void {
    const links = this.$all<HTMLAnchorElement>('.help-toc a[data-toc]');
    const threshold = Math.min(window.innerHeight * 0.35, 240);
    let activeLink: HTMLAnchorElement | undefined;

    for (const link of links) {
      const sectionId = link.dataset.toc;
      const section = sectionId ? this.root.getElementById(sectionId) : null;
      if (section && section.getBoundingClientRect().top <= threshold) activeLink = link;
    }

    if (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1) {
      activeLink = links[links.length - 1];
    }
    activeLink ??= links[0];
    for (const link of links) link.removeAttribute('aria-current');
    activeLink?.setAttribute('aria-current', 'location');

    const hierarchy: string[] = [];
    let item = activeLink?.closest('li') ?? null;
    while (item) {
      const link = item.querySelector(':scope > a[data-toc]');
      const label = link?.textContent?.trim();
      if (label) hierarchy.unshift(label);
      item = item.parentElement?.closest('li') ?? null;
    }

    const currentLabel = hierarchy.join(' / ') || 'Contents';
    const current = this.$<HTMLSpanElement>('[data-toc-current]');
    current.textContent = currentLabel;
    current.title = currentLabel;
  }

  private async loadStationLinks(): Promise<void> {
    const signal = this.nextRequestSignal('status');
    try {
      const status = await queryCache.fetch(queryKeys.status, fetchStatus, { signal });
      if (signal.aborted) return;
      const stationId = status.Stations?.[0]?.ID;
      if (stationId) {
        this.renderLinks(buildDeepLinkExamples(window.location.origin, stationId));
      }
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return;
      // Keep the station-independent links if status is unavailable.
    }
  }

  private renderLinks(examples: DeepLinkExample[]): void {
    const origin = window.location.origin;
    this.renderLit(
      html`${examples.map((example) => {
        const isAppRoute = example.url.startsWith(`${origin}/listen`);
        return html`
          <a
            class="help-link-card"
            href=${example.url}
            data-nav=${isAppRoute ? example.url.slice(origin.length) : nothing}
          >
            <strong>${example.label}</strong>
            <code>${example.url}</code>
            <span class="meta">${example.description}</span>
          </a>
        `;
      })}`,
      this.linksEl,
    );
  }
}

customElements.define('otr-help', OtrHelp);
