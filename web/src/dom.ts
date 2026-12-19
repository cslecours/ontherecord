// Small DOM, navigation & safe highlight helpers for native Web Components.
import { html, type TemplateResult } from 'lit-html';
import type { ThemePreference } from './lib/theme';

export type MarkedPart = string | TemplateResult;

export type SettingsDirtyTab = 'stations' | 'watchlist' | 'aliases' | 'glossary';

/** Compile-time map of all custom DOM events dispatched across component boundaries. */
export interface OtrEventMap {
  navigate: { path: string };
  seek: { ms: number };
  'speed-change': { rate: number };
  'trim-change': { startMs: number; endMs: number };
  'player-deck-visibility': { visible: boolean };
  'theme-change': { theme: ThemePreference };
  'dialog-close': { kind: 'help' | 'theme' };
  'speakers-updated': { kind: 'rename' | 'reassign'; speakerId: string };
  'dirty-change': { tab: SettingsDirtyTab; dirty: boolean };
  'settings-saved': { source: SettingsDirtyTab };
  'settings-imported': undefined;
  'request-import-yaml': undefined;
}

export type OtrCustomEvent<K extends keyof OtrEventMap> = CustomEvent<OtrEventMap[K]>;

/**
 * Parses a search headline snippet so only balanced literal <mark>...</mark>
 * tags become <mark> templates; all other tags and characters stay plain text.
 */
export function renderHeadline(raw: string): MarkedPart[] {
  const parts = raw.split(/(<\/?mark>)/gi);
  const out: MarkedPart[] = [];
  let open = false;
  let buf = '';
  const flushPlain = () => {
    if (buf) {
      out.push(buf);
      buf = '';
    }
  };
  for (const part of parts) {
    if (!part) continue;
    const lower = part.toLowerCase();
    if (lower === '<mark>' && !open) {
      flushPlain();
      open = true;
    } else if (lower === '</mark>' && open) {
      out.push(html`<mark>${buf}</mark>`);
      buf = '';
      open = false;
    } else {
      buf += part;
    }
  }
  if (open) {
    out.push(html`<mark>${buf}</mark>`);
  } else {
    flushPlain();
  }
  return out;
}

/** Dispatches a typed, bubbling, shadow-crossing CustomEvent from an element. */
export function emit<K extends keyof OtrEventMap>(
  el: EventTarget,
  name: K,
  ...args: OtrEventMap[K] extends undefined ? [detail?: undefined] : [detail: OtrEventMap[K]]
): void {
  el.dispatchEvent(
    new CustomEvent<OtrEventMap[K]>(name, {
      detail: args[0] as OtrEventMap[K],
      bubbles: true,
      composed: true,
    }),
  );
}

/** Subscribes to a strongly-typed OTR custom DOM event; returns an unsubscribe callback. */
export function onOtrEvent<K extends keyof OtrEventMap>(
  target: EventTarget,
  name: K,
  listener: (detail: OtrEventMap[K], event: OtrCustomEvent<K>) => void,
  options?: AddEventListenerOptions | AbortSignal,
): () => void {
  const wrapped: EventListener = (event) => {
    const custom = event as OtrCustomEvent<K>;
    listener(custom.detail, custom);
  };
  const listenerOpts = options instanceof AbortSignal ? { signal: options } : options;
  target.addEventListener(name, wrapped, listenerOpts);
  return () => target.removeEventListener(name, wrapped, listenerOpts);
}

/** Emits a SPA navigation request handled by <otr-app>. */
export function navigateTo(el: EventTarget, path: string): void {
  emit(el, 'navigate', { path });
}
