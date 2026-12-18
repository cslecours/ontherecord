import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ALL_RESOLVED_THEMES,
  FUN_THEMES,
  isFunTheme,
  nextThemePreference,
  normalizeThemePreference,
  pickRandomFunTheme,
  resolveTheme,
  THEME_OPTIONS,
  themeLabel,
} from '../src/lib/theme';

describe('theme helpers', () => {
  it('normalizes built-in, fun, and unknown values cleanly', () => {
    assert.equal(normalizeThemePreference('light'), 'light');
    assert.equal(normalizeThemePreference('dark'), 'dark');
    assert.equal(normalizeThemePreference('system'), 'system');
    for (const id of FUN_THEMES) {
      assert.equal(normalizeThemePreference(id), id);
      assert.equal(isFunTheme(id), true);
    }
    assert.equal(isFunTheme('system'), false);
    assert.equal(isFunTheme('dark'), false);
    assert.equal(isFunTheme('light'), false);
    assert.equal(normalizeThemePreference(null), 'system');
    assert.equal(normalizeThemePreference('sepia'), 'system');
  });

  it('resolves explicit and system themes', () => {
    assert.equal(resolveTheme('light', false), 'light');
    assert.equal(resolveTheme('dark', true), 'dark');
    assert.equal(resolveTheme('synthwave', true), 'synthwave');
    assert.equal(resolveTheme('matcha', false), 'matcha');
    assert.equal(resolveTheme('system', true), 'light');
    assert.equal(resolveTheme('system', false), 'dark');
  });

  it('cycles away from active OS theme first and visits every theme mode once', () => {
    for (const prefersLight of [false, true]) {
      const visited: string[] = ['system'];
      let cur = nextThemePreference('system', prefersLight);
      assert.equal(cur, prefersLight ? 'dark' : 'light');
      while (cur !== 'system') {
        visited.push(cur);
        cur = nextThemePreference(cur, prefersLight);
      }
      assert.equal(visited.length, 1 + ALL_RESOLVED_THEMES.length);
      assert.equal(new Set(visited).size, visited.length);
    }
  });

  it('picks a random fun theme excluding the current one', () => {
    for (const current of FUN_THEMES) {
      const picked = pickRandomFunTheme(current, () => 0);
      assert.notEqual(picked, current);
      assert.equal(isFunTheme(picked), true);
    }
    assert.equal(isFunTheme(pickRandomFunTheme('system', () => 0.99)), true);
  });

  it('returns human-readable labels for every option', () => {
    assert.equal(themeLabel('system'), 'Auto');
    assert.equal(themeLabel('light'), 'Light');
    assert.equal(themeLabel('dark'), 'Dark');
    assert.equal(themeLabel('on-air'), 'On Air');
    assert.equal(themeLabel('synthwave'), 'Synthwave');
    assert.equal(themeLabel('phosphor'), 'Phosphor');
    assert.equal(themeLabel('newsprint'), 'Newsprint');
    assert.equal(themeLabel('matcha'), 'Matcha');
    assert.equal(themeLabel('bubblegum'), 'Bubblegum');
    assert.equal(THEME_OPTIONS.length, 1 + ALL_RESOLVED_THEMES.length);
  });
});
