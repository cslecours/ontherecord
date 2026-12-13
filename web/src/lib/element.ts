import { render as renderTemplate, type TemplateResult } from 'lit-html';
import { sharedStyles } from '../shared-styles';

/**
 * Lightweight base class for Shadow DOM Web Components.
 * Provides one-time shell rendering, typed DOM queries, automatic AbortSignal
 * cleanup on disconnect, per-key request cancellation, and visibility-aware polling.
 */
export abstract class OtrElement extends HTMLElement {
  protected readonly root: ShadowRoot;
  private initialized = false;
  private connectAC: AbortController | null = null;
  private requestACs = new Map<string, AbortController>();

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

  /** Renders static shadow DOM skeleton once on first connect. */
  protected abstract renderShell(): void;

  /** Renders a lit-html template into the component's shadow root. */
  protected renderLit(
    template: TemplateResult,
    container: HTMLElement | ShadowRoot = this.root,
  ): void {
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
