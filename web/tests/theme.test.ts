import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  nextThemePreference,
  normalizeThemePreference,
  resolveTheme,
  themeLabel,
} from '../src/lib/theme';

describe('theme helpers', () => {
  it('normalizes unknown values to system', () => {
    assert.equal(normalizeThemePreference('light'), 'light');
    assert.equal(normalizeThemePreference('dark'), 'dark');
    assert.equal(normalizeThemePreference('system'), 'system');
    assert.equal(normalizeThemePreference(null), 'system');
    assert.equal(normalizeThemePreference('sepia'), 'system');
  });

  it('resolves explicit and system themes', () => {
    assert.equal(resolveTheme('light', false), 'light');
    assert.equal(resolveTheme('dark', true), 'dark');
    assert.equal(resolveTheme('system', true), 'light');
    assert.equal(resolveTheme('system', false), 'dark');
  });

  it('cycles away from active OS theme first, visiting all three modes', () => {
    // OS is dark: system -> light -> dark -> system
    assert.equal(nextThemePreference('system', false), 'light');
    assert.equal(nextThemePreference('light', false), 'dark');
    assert.equal(nextThemePreference('dark', false), 'system');

    // OS is light: system -> dark -> light -> system
    assert.equal(nextThemePreference('system', true), 'dark');
    assert.equal(nextThemePreference('dark', true), 'light');
    assert.equal(nextThemePreference('light', true), 'system');
  });

  it('returns human-readable labels', () => {
    assert.equal(themeLabel('system'), 'Auto');
    assert.equal(themeLabel('light'), 'Light');
    assert.equal(themeLabel('dark'), 'Dark');
  });
});
