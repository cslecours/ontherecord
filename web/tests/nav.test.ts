import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { stripBase, withBase } from '../src/lib/base';
import {
  NAV_ITEMS,
  sectionForPath,
  sectionLabel,
  settingsTabForSearch,
  systemTabForPath,
} from '../src/lib/nav';

describe('navigation registry and routing helpers', () => {
  it('resolves all application paths to the 9 consolidated sections', () => {
    assert.equal(sectionForPath('/'), 'listen');
    assert.equal(sectionForPath('/listen'), 'listen');
    assert.equal(sectionForPath('/shows'), 'shows');
    assert.equal(sectionForPath('/shows/station-alpha/morning'), 'shows');
    assert.equal(sectionForPath('/search'), 'search');
    assert.equal(sectionForPath('/clips'), 'clips');
    assert.equal(sectionForPath('/clips/abc123def0'), 'clips');
    assert.equal(sectionForPath('/mentions'), 'mentions');
    assert.equal(sectionForPath('/speakers'), 'speakers');
    assert.equal(sectionForPath('/system'), 'system');
    assert.equal(sectionForPath('/system/pipelines'), 'system');
    assert.equal(sectionForPath('/system/chunks'), 'system');
    assert.equal(sectionForPath('/settings'), 'settings');
    assert.equal(sectionForPath('/help'), 'help');
  });

  it('maps system sub-routes to the matching System tab', () => {
    assert.equal(systemTabForPath('/system'), 'status');
    assert.equal(systemTabForPath('/system/pipelines'), 'jobs');
    assert.equal(systemTabForPath('/system/chunks'), 'chunks');
  });

  it('parses Settings tab query parameter with safe fallback', () => {
    assert.equal(settingsTabForSearch(''), 'stations');
    assert.equal(settingsTabForSearch('?tab=stations'), 'stations');
    assert.equal(settingsTabForSearch('?tab=intel'), 'intel');
    assert.equal(settingsTabForSearch('?tab=watchlist'), 'intel');
    assert.equal(settingsTabForSearch('?tab=aliases'), 'intel');
    assert.equal(settingsTabForSearch('?tab=glossary'), 'glossary');
    assert.equal(settingsTabForSearch('?tab=backup'), 'backup');
    assert.equal(settingsTabForSearch('?tab=unknown'), 'stations');
  });

  it('keeps NAV_ITEMS grouped cleanly into 6 Editorial and 3 Admin workspaces', () => {
    const editorial = NAV_ITEMS.filter((i) => i.group === 'editorial').map((i) => i.section);
    const admin = NAV_ITEMS.filter((i) => i.group === 'admin').map((i) => i.section);
    assert.deepEqual(editorial, ['listen', 'shows', 'search', 'clips', 'mentions', 'speakers']);
    assert.deepEqual(admin, ['system', 'settings', 'help']);
    assert.equal(sectionLabel('shows'), 'Shows');
    assert.equal(sectionLabel('speakers'), 'Speakers');
    assert.equal(sectionLabel('system'), 'System');
    assert.equal(sectionLabel('settings'), 'Settings');
    assert.equal(sectionLabel('help'), 'Guide');
  });

  it('prefixes and strips subpath base URLs cleanly', () => {
    assert.equal(withBase('/api/status', '/'), '/api/status');
    assert.equal(withBase('/api/status', '/ontherecord/'), '/ontherecord/api/status');
    assert.equal(withBase('/ontherecord/api/status', '/ontherecord/'), '/ontherecord/api/status');
    assert.equal(withBase('/', '/ontherecord/'), '/ontherecord/');
    assert.equal(withBase('mock-sw.js', '/ontherecord/'), '/ontherecord/mock-sw.js');

    assert.equal(stripBase('/speakers', '/'), '/speakers');
    assert.equal(stripBase('/ontherecord/speakers', '/ontherecord/'), '/speakers');
    assert.equal(stripBase('/ontherecord/', '/ontherecord/'), '/');
    assert.equal(stripBase('/ontherecord', '/ontherecord/'), '/');
  });
});
