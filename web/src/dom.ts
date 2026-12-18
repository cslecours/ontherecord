// Small DOM, navigation & safe highlight helpers for native Web Components.
import { html, type TemplateResult } from 'lit-html';

export type MarkedPart = string | TemplateResult;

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

/** Dispatches a bubbling, shadow-crossing CustomEvent from an element. */
export function emit<T>(el: EventTarget, name: string, detail: T): void {
  el.dispatchEvent(new CustomEvent<T>(name, { detail, bubbles: true, composed: true }));
}

/** Emits a SPA navigation request handled by <otr-app>. */
export function navigateTo(el: EventTarget, path: string): void {
  emit(el, 'navigate', { path });
}
