export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'otr-theme';

export function normalizeThemePreference(raw: unknown): ThemePreference {
  if (raw === 'light' || raw === 'dark') return raw;
  return 'system';
}

export function resolveTheme(pref: ThemePreference, systemPrefersLight: boolean): ResolvedTheme {
  if (pref === 'light' || pref === 'dark') return pref;
  return systemPrefersLight ? 'light' : 'dark';
}

/**
 * Cycles through all three theme modes (`system`, `light`, `dark`), ensuring
 * the first click from `system` always flips away from the current OS scheme.
 */
export function nextThemePreference(
  current: ThemePreference,
  systemPrefersLight: boolean,
): ThemePreference {
  if (systemPrefersLight) {
    if (current === 'system') return 'dark';
    if (current === 'dark') return 'light';
    return 'system';
  }
  if (current === 'system') return 'light';
  if (current === 'light') return 'dark';
  return 'system';
}

export function themeLabel(pref: ThemePreference): string {
  switch (pref) {
    case 'light':
      return 'Light';
    case 'dark':
      return 'Dark';
    default:
      return 'Auto';
  }
}

export function systemPrefersLight(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: light)').matches
  );
}

export function readThemePreference(): ThemePreference {
  try {
    return normalizeThemePreference(window.localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return 'system';
  }
}

export function applyThemePreference(pref: ThemePreference): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (pref === 'light' || pref === 'dark') {
    root.dataset.theme = pref;
  } else {
    delete root.dataset.theme;
  }
}

export function setThemePreference(pref: ThemePreference): ThemePreference {
  const normalized = normalizeThemePreference(pref);
  try {
    if (normalized === 'system') {
      window.localStorage.removeItem(THEME_STORAGE_KEY);
    } else {
      window.localStorage.setItem(THEME_STORAGE_KEY, normalized);
    }
  } catch {
    // Ignore storage quota / private-browsing failures.
  }
  applyThemePreference(normalized);
  return normalized;
}
