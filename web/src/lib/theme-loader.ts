import {
  type FunTheme,
  isFunTheme,
  normalizeThemePreference,
  setThemePreference,
  type ThemePreference,
} from './theme';

const FUN_THEME_LOADERS: Record<FunTheme, () => Promise<unknown>> = {
  'on-air': () => import('../themes/on-air.generated.css'),
  synthwave: () => import('../themes/synthwave.generated.css'),
  phosphor: () => import('../themes/phosphor.generated.css'),
  newsprint: () => import('../themes/newsprint.generated.css'),
  matcha: () => import('../themes/matcha.generated.css'),
  bubblegum: () => import('../themes/bubblegum.generated.css'),
};

const loadedThemes = new Map<FunTheme, Promise<void>>();

/**
 * Loads the standalone stylesheet for a fun theme on demand (cached per session).
 * Built-in themes (`system`, `dark`, `light`) live in the base token stylesheet
 * and resolve immediately with no network request.
 */
export function ensureThemeLoaded(pref: ThemePreference): Promise<void> {
  if (!isFunTheme(pref)) return Promise.resolve();
  const existing = loadedThemes.get(pref);
  if (existing) return existing;

  const load = FUN_THEME_LOADERS[pref]()
    .then(() => undefined)
    .catch((err) => {
      loadedThemes.delete(pref);
      throw err;
    });
  loadedThemes.set(pref, load);
  return load;
}

/**
 * Ensures the theme's stylesheet is loaded before activating `data-theme`,
 * preventing a flash of fallback tokens when switching to a fun theme.
 */
export async function activateThemePreference(pref: ThemePreference): Promise<ThemePreference> {
  const normalized = normalizeThemePreference(pref);
  await ensureThemeLoaded(normalized);
  return setThemePreference(normalized);
}
