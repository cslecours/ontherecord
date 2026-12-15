export type NavSection =
  | 'listen'
  | 'shows'
  | 'search'
  | 'clips'
  | 'mentions'
  | 'speakers'
  | 'system'
  | 'settings'
  | 'help';
export type NavGroup = 'editorial' | 'admin';
export type SystemTab = 'status' | 'jobs' | 'chunks';
export type SettingsTab = 'stations' | 'intel' | 'glossary' | 'backup';

export interface NavItem {
  section: NavSection;
  path: string;
  label: string;
  group: NavGroup;
}

export const SIDEBAR_COLLAPSED_KEY = 'otr-sidebar-collapsed';

export const NAV_ITEMS: readonly NavItem[] = [
  { section: 'listen', path: '/listen', label: 'Listen', group: 'editorial' },
  { section: 'shows', path: '/shows', label: 'Shows', group: 'editorial' },
  { section: 'search', path: '/search', label: 'Search', group: 'editorial' },
  { section: 'clips', path: '/clips', label: 'Clips', group: 'editorial' },
  { section: 'mentions', path: '/mentions', label: 'Mentions', group: 'editorial' },
  { section: 'speakers', path: '/speakers', label: 'Speakers', group: 'editorial' },
  { section: 'system', path: '/status', label: 'System', group: 'admin' },
  { section: 'settings', path: '/settings', label: 'Settings', group: 'admin' },
  { section: 'help', path: '/help', label: 'Guide', group: 'admin' },
] as const;

export function sectionForPath(pathname: string): NavSection {
  if (pathname.startsWith('/shows')) return 'shows';
  if (pathname.startsWith('/search')) return 'search';
  if (pathname.startsWith('/clips')) return 'clips';
  if (pathname.startsWith('/mentions')) return 'mentions';
  if (pathname.startsWith('/speakers')) return 'speakers';
  if (
    pathname.startsWith('/status') ||
    pathname.startsWith('/jobs') ||
    pathname.startsWith('/chunks') ||
    pathname.startsWith('/system')
  ) {
    return 'system';
  }
  if (pathname.startsWith('/settings')) return 'settings';
  if (pathname.startsWith('/help')) return 'help';
  return 'listen';
}

export function systemTabForPath(pathname: string): SystemTab {
  if (pathname.startsWith('/jobs')) return 'jobs';
  if (pathname.startsWith('/chunks')) return 'chunks';
  return 'status';
}

export function settingsTabForSearch(search: string): SettingsTab {
  const raw = new URLSearchParams(search).get('tab')?.trim().toLowerCase() || '';
  if (raw === 'intel' || raw === 'watchlist' || raw === 'aliases') return 'intel';
  if (raw === 'glossary') return 'glossary';
  if (raw === 'backup') return 'backup';
  return 'stations';
}

export function sectionLabel(section: NavSection): string {
  return NAV_ITEMS.find((i) => i.section === section)?.label ?? 'Listen';
}

export function readSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeSidebarCollapsed(collapsed: boolean): void {
  try {
    if (collapsed) {
      window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, '1');
    } else {
      window.localStorage.removeItem(SIDEBAR_COLLAPSED_KEY);
    }
  } catch {
    // ignore storage errors in private browsing
  }
}
