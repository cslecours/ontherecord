const RAW_BASE =
  (typeof import.meta !== 'undefined' &&
    (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL) ||
  '/';

export const BASE_PATH = RAW_BASE.endsWith('/') ? RAW_BASE : `${RAW_BASE}/`;
const BASE_PREFIX = BASE_PATH === '/' ? '' : BASE_PATH.slice(0, -1);

/** Prefix an app-root path (`/api/status`, `/speakers`) with the configured Vite base path. */
export function withBase(path: string, basePath = BASE_PATH): string {
  const norm = basePath.endsWith('/') ? basePath : `${basePath}/`;
  const prefix = norm === '/' ? '' : norm.slice(0, -1);
  if (!prefix) return path;
  if (!path.startsWith('/')) return `${norm}${path}`;
  if (path === prefix || path.startsWith(`${prefix}/`)) return path;
  return `${prefix}${path}`;
}

/** Strip the configured Vite base path from a browser pathname, returning an app-root path. */
export function stripBase(pathname: string, basePath = BASE_PATH): string {
  const norm = basePath.endsWith('/') ? basePath : `${basePath}/`;
  const prefix = norm === '/' ? '' : norm.slice(0, -1);
  if (!prefix) return pathname || '/';
  if (pathname === prefix) return '/';
  if (pathname.startsWith(`${prefix}/`)) {
    return pathname.slice(prefix.length) || '/';
  }
  return pathname || '/';
}

/** Current browser pathname relative to the app root (stripped of BASE_PATH). */
export function appPathname(): string {
  return stripBase(window.location.pathname);
}

/** Returns true when the app was built in GitHub Pages / standalone mock-SW demo mode. */
export function isMockSwMode(): boolean {
  return (
    typeof import.meta !== 'undefined' &&
    (import.meta as { env?: { VITE_MOCK_SW?: string } }).env?.VITE_MOCK_SW === '1'
  );
}

export { BASE_PREFIX };
