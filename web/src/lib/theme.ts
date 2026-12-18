export const BUILT_IN_THEMES = ['dark', 'light'] as const;
export const FUN_THEMES = [
  'on-air',
  'synthwave',
  'phosphor',
  'newsprint',
  'matcha',
  'bubblegum',
] as const;

export type BuiltInTheme = (typeof BUILT_IN_THEMES)[number];
export type FunTheme = (typeof FUN_THEMES)[number];
export type ResolvedTheme = BuiltInTheme | FunTheme;
export type ThemePreference = 'system' | ResolvedTheme;

export interface ThemeOption {
  readonly id: ThemePreference;
  readonly label: string;
  readonly tagline: string;
  readonly group: 'default' | 'fun';
  readonly scheme: 'auto' | 'dark' | 'light';
}

export const THEME_OPTIONS: readonly ThemeOption[] = [
  {
    id: 'system',
    label: 'Auto',
    tagline: 'Match OS light or dark',
    group: 'default',
    scheme: 'auto',
  },
  {
    id: 'dark',
    label: 'Dark',
    tagline: 'Classic studio slate dark',
    group: 'default',
    scheme: 'dark',
  },
  {
    id: 'light',
    label: 'Light',
    tagline: 'Crisp daylight studio slate',
    group: 'default',
    scheme: 'light',
  },
  {
    id: 'on-air',
    label: 'On Air',
    tagline: 'Late-night FM booth & warm VU glow',
    group: 'fun',
    scheme: 'dark',
  },
  {
    id: 'synthwave',
    label: 'Synthwave',
    tagline: '80s neon cassette & midnight violet',
    group: 'fun',
    scheme: 'dark',
  },
  {
    id: 'phosphor',
    label: 'Phosphor',
    tagline: 'Retro CRT oscilloscope & P31 green',
    group: 'fun',
    scheme: 'dark',
  },
  {
    id: 'newsprint',
    label: 'Newsprint',
    tagline: 'Archival broadsheet & press-ink warmth',
    group: 'fun',
    scheme: 'light',
  },
  {
    id: 'matcha',
    label: 'Matcha',
    tagline: 'Warm oat ceramic & whisked botanical green',
    group: 'fun',
    scheme: 'light',
  },
  {
    id: 'bubblegum',
    label: 'Bubblegum',
    tagline: 'Playful pop-candy pink & plum ink',
    group: 'fun',
    scheme: 'light',
  },
];

export const ALL_RESOLVED_THEMES: readonly ResolvedTheme[] = [...BUILT_IN_THEMES, ...FUN_THEMES];

const VALID_EXPLICIT_THEMES = new Set<string>(ALL_RESOLVED_THEMES);
const FUN_THEME_SET = new Set<string>(FUN_THEMES);
const THEME_BY_ID = new Map<ThemePreference, ThemeOption>(
  THEME_OPTIONS.map((opt) => [opt.id, opt]),
);

export const THEME_STORAGE_KEY = 'otr-theme';

export function isFunTheme(pref: ThemePreference): pref is FunTheme {
  return FUN_THEME_SET.has(pref);
}

export function normalizeThemePreference(raw: unknown): ThemePreference {
  if (typeof raw === 'string' && VALID_EXPLICIT_THEMES.has(raw)) {
    return raw as ResolvedTheme;
  }
  return 'system';
}

export function resolveTheme(pref: ThemePreference, systemPrefersLight: boolean): ResolvedTheme {
  if (pref !== 'system') return pref;
  return systemPrefersLight ? 'light' : 'dark';
}

/**
 * Cycles through all theme modes, ensuring the first step from `system`
 * flips away from the active OS scheme before visiting the fun themes.
 */
export function nextThemePreference(
  current: ThemePreference,
  systemPrefersLight: boolean,
): ThemePreference {
  const order: ThemePreference[] = systemPrefersLight
    ? ['system', 'dark', 'light', ...FUN_THEMES]
    : ['system', 'light', 'dark', ...FUN_THEMES];
  const idx = order.indexOf(current);
  if (idx === -1) return order[1];
  return order[(idx + 1) % order.length];
}

export function pickRandomFunTheme(
  exclude?: ThemePreference,
  rng: () => number = Math.random,
): FunTheme {
  const pool = FUN_THEMES.filter((id) => id !== exclude);
  const candidates = pool.length > 0 ? pool : FUN_THEMES;
  const idx = Math.min(candidates.length - 1, Math.max(0, Math.floor(rng() * candidates.length)));
  return candidates[idx];
}

export function themeOption(pref: ThemePreference): ThemeOption {
  return THEME_BY_ID.get(pref) ?? THEME_OPTIONS[0];
}

export function themeLabel(pref: ThemePreference): string {
  return themeOption(pref).label;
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
  if (pref === 'system') {
    delete root.dataset.theme;
  } else {
    root.dataset.theme = pref;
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
