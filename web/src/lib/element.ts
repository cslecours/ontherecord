import { render as renderTemplate, type TemplateResult } from 'lit-html';
import { sharedStyles } from '../shared-styles';

/**
 * Lightweight base class for Shadow DOM Web Components.
 *
 * Supports two rendering modes:
 * 1. **Declarative single-root (`render()`)**: override `render()` and call
 *    `this.renderView()` whenever component state changes. Best for data-driven
 *    views (dashboards, tables, lists).
 * 2. **Shell + targeted updates (`renderShell()`)**: override `renderShell()`
 *    for components with high-frequency imperative updates (60fps scrubber,
 *    audio playhead clock, large transcript highlight) or persistent child
 *    outlets / native dialogs / Web Animations.
 *
 * Contract for `renderLit(template, container)`:
 * - Any sub-container passed to `renderLit` MUST start empty (no initial
 *   children in `renderShell()`), because `lit-html` appends rather than
 *   clearing pre-existing DOM nodes.
 * - Never mutate a `renderLit`-managed container with `.textContent` or
 *   `.innerHTML`, which destroys `lit-html`'s comment markers.
 */
export abstract class OtrElement extends HTMLElement {
  protected readonly root: ShadowRoot;
  private initialized = false;
  private connectAC: AbortController | null = null;
  private requestACs = new Map<string, AbortController>();
  private litContainers = new WeakSet<HTMLElement | ShadowRoot>();

  constructor(sheets: CSSStyleSheet[] = [sharedStyles]) {
    super();
    this.root = this.attachShadow({ mode: 'open' });
    this.root.adoptedStyleSheets = sheets;
  }

  protected get signal(): AbortSignal {
    if (!this.connectAC) {
      this.connectAC = new AbortController();
    }
    return this.connectAC.signal;
  }

  connectedCallback(): void {
    this.connectAC?.abort();
    this.connectAC = new AbortController();
    if (!this.initialized) {
      this.renderShell();
      this.bindEvents();
      this.initialized = true;
    }
    this.onConnect();
  }

  disconnectedCallback(): void {
    this.onDisconnect();
    for (const ac of this.requestACs.values()) {
      ac.abort();
    }
    this.requestACs.clear();
    this.connectAC?.abort();
    this.connectAC = null;
  }

  /** Renders static shadow DOM skeleton once on first connect (defaults to `renderView()`). */
  protected renderShell(): void {
    this.renderView();
  }

  /** Optional single-root declarative template; re-render via `this.renderView()`. */
  protected render(): TemplateResult | null {
    return null;
  }

  /** Re-renders `this.render()` into `this.root`. */
  protected renderView(): void {
    const tpl = this.render();
    if (tpl !== null) {
      this.renderLit(tpl, this.root);
    }
  }

  /**
   * Renders a lit-html template into `container` (defaults to `this.root`).
   * Enforces the empty-container contract on first render to prevent silent
   * DOM duplication when mixing `renderShell()` and sub-container `renderLit()`.
   */
  protected renderLit(
    template: TemplateResult,
    container: HTMLElement | ShadowRoot = this.root,
  ): void {
    if (!this.litContainers.has(container)) {
      if (container !== this.root && container.childNodes.length > 0) {
        throw new Error(
          `<${this.tagName.toLowerCase()}> renderLit() target must start empty; found ${container.childNodes.length} pre-existing node(s).`,
        );
      }
      this.litContainers.add(container);
    }
    renderTemplate(template, container);
  }

  /** Binds permanent DOM listeners on the rendered skeleton once. */
  protected bindEvents(): void {}

  /** Runs on every connect; use `this.signal` for external subscriptions. */
  protected onConnect(): void {}

  /** Runs before disconnect cleanup. */
  protected onDisconnect(): void {}

  protected $<T extends Element = HTMLElement>(selector: string): T {
    const el = this.root.querySelector<T>(selector);
    if (!el) {
      throw new Error(`<${this.tagName.toLowerCase()}> missing element "${selector}"`);
    }
    return el;
  }

  protected $opt<T extends Element = HTMLElement>(selector: string): T | null {
    return this.root.querySelector<T>(selector);
  }

  protected $all<T extends Element = HTMLElement>(selector: string): T[] {
    return Array.from(this.root.querySelectorAll<T>(selector));
  }

  /**
   * Aborts any previous in-flight request for `key` and returns a new AbortSignal
   * that also aborts automatically if the component disconnects.
   */
  protected nextRequestSignal(key = 'default'): AbortSignal {
    this.requestACs.get(key)?.abort();
    const ac = new AbortController();
    this.requestACs.set(key, ac);
    return AbortSignal.any([ac.signal, this.signal]);
  }

  /**
   * Runs `fn` on an interval and when the page becomes active or reconnects.
   * Pauses while hidden, coalesces overlapping runs, and stops on disconnect or `stop()`.
   */
  protected startPolling(fn: () => void | Promise<void>, intervalMs: number): () => void {
    const pollAC = new AbortController();
    const signal = AbortSignal.any([pollAC.signal, this.signal]);
    let running = false;

    const run = async () => {
      if (document.hidden || running) return;
      running = true;
      try {
        await fn();
      } finally {
        running = false;
      }
    };

    const timer = window.setInterval(() => void run(), intervalMs);
    const onVisibility = () => void run();
    document.addEventListener('visibilitychange', onVisibility, { signal });
    window.addEventListener('focus', onVisibility, { signal });
    window.addEventListener('online', onVisibility, { signal });

    signal.addEventListener(
      'abort',
      () => {
        window.clearInterval(timer);
      },
      { once: true },
    );

    return () => pollAC.abort();
  }
}
