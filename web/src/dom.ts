// Small zero-dependency DOM & safety helpers for native Web Components.

const ESC_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Escapes untrusted text before interpolating into HTML template strings. */
export function esc(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ESC_MAP[ch]);
}

/** Dispatches a bubbling, shadow-crossing CustomEvent from an element. */
export function emit<T>(el: EventTarget, name: string, detail: T): void {
  el.dispatchEvent(new CustomEvent<T>(name, { detail, bubbles: true, composed: true }));
}

/** Emits a SPA navigation request handled by <otr-app>. */
export function navigateTo(el: EventTarget, path: string): void {
  emit(el, 'navigate', { path });
}
