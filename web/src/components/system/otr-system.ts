import { html, type TemplateResult } from 'lit-html';
import { navigateTo } from '../../dom';
import { iconActivity, iconCpu, iconDatabase } from '../../icons';
import { appPathname } from '../../lib/base';
import { OtrElement } from '../../lib/element';
import { type SystemTab, systemTabForPath } from '../../lib/nav';
import { createSheet, sharedStyles } from '../../shared-styles';
import systemCSS from './otr-system.css?inline';

const SYSTEM_TABS: Record<
  SystemTab,
  { path: string; label: string; icon: TemplateResult; tag: string; load: () => Promise<unknown> }
> = {
  status: {
    path: '/system',
    label: 'Overview',
    icon: iconActivity,
    tag: 'otr-status',
    load: () => import('./otr-status'),
  },
  jobs: {
    path: '/system/pipelines',
    label: 'Pipelines & Jobs',
    icon: iconCpu,
    tag: 'otr-jobs',
    load: () => import('./otr-jobs'),
  },
  chunks: {
    path: '/system/chunks',
    label: 'Raw Chunks',
    icon: iconDatabase,
    tag: 'otr-chunks',
    load: () => import('./otr-chunks'),
  },
};

const TAB_ORDER: readonly SystemTab[] = ['status', 'jobs', 'chunks'];

const systemSheet = createSheet(systemCSS);

export class OtrSystem extends OtrElement {
  private loadSeq = 0;
  private activeTab: SystemTab | null = null;
  private tabLinks: HTMLAnchorElement[] = [];
  private panelEl!: HTMLElement;

  constructor() {
    super([sharedStyles, systemSheet]);
  }

  protected renderShell(): void {
    this.renderLit(html`
      <div class="stack">
        <section class="card subnav-card">
          <nav class="subnav" aria-label="System sections">
            ${TAB_ORDER.map((tab) => {
              const cfg = SYSTEM_TABS[tab];
              return html`<a class="subtab" href="${cfg.path}" data-sys-tab="${tab}"
                >${cfg.icon}<span>${cfg.label}</span></a
              >`;
            })}
          </nav>
        </section>
        <div id="sys-panel"></div>
      </div>
    `);

    this.tabLinks = this.$all<HTMLAnchorElement>('[data-sys-tab]');
    this.panelEl = this.$('#sys-panel');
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
      const link = (e.target as HTMLElement | null)?.closest<HTMLAnchorElement>('[data-sys-tab]');
      if (!link) return;
      e.preventDefault();
      const tab = link.dataset.sysTab as SystemTab;
      navigateTo(this, SYSTEM_TABS[tab].path);
    });

    const onPrefetch = (e: Event) => {
      const link = (e.target as HTMLElement | null)?.closest<HTMLAnchorElement>('[data-sys-tab]');
      if (!link) return;
      const cfg = SYSTEM_TABS[link.dataset.sysTab as SystemTab];
      if (!customElements.get(cfg.tag)) {
        void cfg.load().catch(() => {});
      }
    };
    this.root.addEventListener('pointerover', onPrefetch);
    this.root.addEventListener('focusin', onPrefetch);
  }

  protected onConnect(): void {
    void this.renderTab();
  }

  public syncRoute(): void {
    void this.renderTab();
  }

  private async renderTab(): Promise<void> {
    const tab = systemTabForPath(appPathname());
    const cfg = SYSTEM_TABS[tab];
    const seq = ++this.loadSeq;

    for (const a of this.tabLinks) {
      const isActive = a.dataset.sysTab === tab;
      a.classList.toggle('active', isActive);
      if (isActive) {
        a.setAttribute('aria-current', 'page');
      } else {
        a.removeAttribute('aria-current');
      }
    }

    if (
      this.activeTab === tab &&
      this.panelEl.firstElementChild?.tagName.toLowerCase() === cfg.tag
    ) {
      return;
    }

    if (!customElements.get(cfg.tag)) {
      try {
        await cfg.load();
      } catch (err) {
        if (seq !== this.loadSeq) return;
        const p = document.createElement('p');
        p.className = 'err';
        p.textContent = `Failed to load ${cfg.label}: ${(err as Error).message}`;
        this.panelEl.replaceChildren(p);
        return;
      }
      if (seq !== this.loadSeq) return;
    }

    this.activeTab = tab;
    this.panelEl.replaceChildren(document.createElement(cfg.tag));
  }
}

customElements.define('otr-system', OtrSystem);
