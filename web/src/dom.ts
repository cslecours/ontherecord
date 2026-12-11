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

/**
 * Sanitizes a search headline snippet so only balanced literal <mark>...</mark>
 * tags remain HTML; all other tags and characters are escaped.
 */
export function sanitizeHeadline(raw: string): string {
  const parts = raw.split(/(<\/?mark>)/gi);
  let open = false;
  let out = '';
  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === '<mark>' && !open) {
      out += '<mark>';
      open = true;
    } else if (lower === '</mark>' && open) {
      out += '</mark>';
      open = false;
    } else {
      out += esc(part);
    }
  }
  if (open) out += '</mark>';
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
