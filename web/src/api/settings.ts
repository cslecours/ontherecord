import { requestJSON } from '../lib/http';
import type { SearchAlias, SettingsPayload, StationConfig, WatchlistRule } from './types';

export function fetchSettings(signal?: AbortSignal): Promise<SettingsPayload> {
  return requestJSON<SettingsPayload>('/api/settings', { signal, fallbackError: 'Settings error' });
}

export function saveStations(
  stations: StationConfig[],
): Promise<{ status: string; count: number }> {
  return requestJSON('/api/settings/stations', {
    method: 'PUT',
    json: { stations },
    fallbackError: 'Save failed',
  });
}

export function saveGlossary(
  glossary: string[],
): Promise<{ status: string; count: number; glossary: string[] }> {
  return requestJSON('/api/settings/glossary', {
    method: 'PUT',
    json: { glossary },
    fallbackError: 'Save failed',
  });
}

export function saveAliases(
  aliases: SearchAlias[],
): Promise<{ status: string; count: number; aliases: SearchAlias[] }> {
  return requestJSON('/api/settings/aliases', {
    method: 'PUT',
    json: { aliases },
    fallbackError: 'Save failed',
  });
}

export function saveWatchlist(
  watchlist: WatchlistRule[],
): Promise<{ status: string; count: number; watchlist: WatchlistRule[] }> {
  return requestJSON('/api/settings/watchlist', {
    method: 'PUT',
    json: { watchlist },
    fallbackError: 'Save failed',
  });
}

export function importSettingsYAML(yamlText: string): Promise<{
  status: string;
  stations: number;
  glossary: number;
  aliases?: number;
  watchlist?: number;
}> {
  return requestJSON('/api/settings/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/yaml' },
    body: yamlText,
    fallbackError: 'Import failed',
  });
}
