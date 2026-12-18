import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, it } from 'node:test';
import {
  buildArtifacts,
  generatedCssPath,
  generatedDocsPath,
  generatedPreviewCssPath,
  webDir,
} from '../scripts/tokens-lib.mjs';
import { ALL_RESOLVED_THEMES } from '../src/lib/theme';

const RUNTIME_LAYOUT_VARS = new Set(['--header-height', '--dock-height']);

function collectFiles(dir: string, exts: string[], out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      collectFiles(full, exts, out);
    } else if (exts.some((ext) => name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

describe('DTCG 2025.10 design tokens', () => {
  const artifacts = buildArtifacts();

  it('keeps generated CSS and docs/TOKENS.md in sync with web/tokens/', () => {
    const actualCss = readFileSync(generatedCssPath, 'utf8');
    const actualPreviewCss = readFileSync(generatedPreviewCssPath, 'utf8');
    const actualDocs = readFileSync(generatedDocsPath, 'utf8');
    assert.equal(
      actualCss,
      artifacts.css,
      'web/src/tokens.generated.css is out of sync; run `npm run tokens:build`',
    );
    assert.equal(
      actualPreviewCss,
      artifacts.previewCss,
      'web/src/tokens-preview.generated.css is out of sync; run `npm run tokens:build`',
    );
    assert.equal(
      actualDocs,
      artifacts.docs,
      'docs/TOKENS.md is out of sync; run `npm run tokens:build`',
    );
  });

  it('does not emit internal palette primitives as CSS custom properties', () => {
    for (const cssVar of artifacts.cssVars) {
      assert.ok(!cssVar.startsWith('--palette-'), `Primitive leaked to CSS: ${cssVar}`);
    }
  });

  it('uses light-dark() for semantic colors and theme attributes only for color scheme', () => {
    assert.match(artifacts.css, /--color-bg-canvas: light-dark\(#f6f8fc, #0c0f16\);/);
    assert.doesNotMatch(artifacts.css, /:root\[data-theme="light"\] \{[^}]*--color-bg-canvas:/);
    assert.doesNotMatch(artifacts.css, /:root\[data-theme="dark"\] \{[^}]*--color-bg-canvas:/);
    assert.match(artifacts.css, /:root:not\(\[data-theme\]\)/);
  });

  it('keeps resolver themes in sync with generated CSS, runtime theme registry, and index.html', () => {
    const resolverIds = artifacts.themes.map((t: { id: string }) => t.id);
    assert.deepEqual(
      [...resolverIds].sort(),
      [...ALL_RESOLVED_THEMES].sort(),
      'Resolver theme contexts must match ALL_RESOLVED_THEMES in web/src/lib/theme.ts',
    );

    const indexHtml = readFileSync(join(webDir, 'index.html'), 'utf8');
    for (const theme of artifacts.themes as Array<{ id: string; colorScheme: string }>) {
      assert.match(
        artifacts.css,
        new RegExp(
          `:root\\[data-theme="${theme.id}"\\] \\{\\n  color-scheme: ${theme.colorScheme};`,
        ),
      );
      assert.ok(
        indexHtml.includes(`'${theme.id}'`),
        `web/index.html pre-paint script is missing theme "${theme.id}"`,
      );
    }
    assert.doesNotMatch(
      artifacts.css,
      /\[data-theme-preview=/,
      'web/src/tokens.generated.css should not include [data-theme-preview] blocks',
    );
    assert.match(artifacts.previewCss, /\[data-theme-preview="system"\]/);
    for (const themeId of ALL_RESOLVED_THEMES) {
      assert.match(artifacts.previewCss, new RegExp(`\\[data-theme-preview="${themeId}"\\]`));
    }
    assert.doesNotMatch(
      artifacts.previewCss,
      /:root\b/,
      'web/src/tokens-preview.generated.css should contain only [data-theme-preview] rules',
    );
    // Verify per-theme shape and typography overrides are emitted
    assert.match(artifacts.css, /:root\[data-theme="phosphor"\] \{[^}]*--radius-xl: 0;/);
    assert.match(
      artifacts.css,
      /:root\[data-theme="phosphor"\] \{[^}]*--font-family-sans: ui-monospace/,
    );
    assert.match(artifacts.css, /:root\[data-theme="newsprint"\] \{[^}]*--radius-xl: 4px;/);
    assert.match(
      artifacts.css,
      /:root\[data-theme="newsprint"\] \{[^}]*--font-family-sans: "Iowan Old Style"/,
    );
    assert.match(artifacts.css, /:root\[data-theme="bubblegum"\] \{[^}]*--radius-xl: 24px;/);
  });

  it('enforces strict token usage in all handwritten CSS files', () => {
    const srcDir = join(webDir, 'src');
    const generatedFiles = new Set([generatedCssPath, generatedPreviewCssPath]);
    const cssFiles = collectFiles(srcDir, ['.css']).filter((f) => !generatedFiles.has(f));
    assert.ok(cssFiles.length > 0, 'Expected component/shared CSS files to audit');

    const rawColorRe = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb|color)\s*\(/g;
    const varCallRe = /var\(\s*(--[a-z0-9-]+)(\s*,[^)]+)?\)/g;
    const fontFamilyRe = /font-family\s*:\s*([^;]+);/g;
    const zIndexRe = /z-index\s*:\s*([^;]+);/g;

    const violations: string[] = [];

    for (const file of cssFiles) {
      const rel = relative(webDir, file);
      const text = stripCssComments(readFileSync(file, 'utf8'));

      for (const m of text.matchAll(rawColorRe)) {
        violations.push(`${rel}: raw color literal "${m[0]}"`);
      }

      for (const m of text.matchAll(varCallRe)) {
        const varName = m[1];
        const fallback = m[2];
        if (!artifacts.cssVars.has(varName) && !RUNTIME_LAYOUT_VARS.has(varName)) {
          violations.push(`${rel}: undefined CSS token "${varName}"`);
        }
        if (fallback && !RUNTIME_LAYOUT_VARS.has(varName)) {
          violations.push(`${rel}: disallowed fallback on design token "${m[0]}"`);
        }
      }

      for (const m of text.matchAll(fontFamilyRe)) {
        const val = m[1].trim();
        if (!val.startsWith('var(--font-family-') && val !== 'inherit') {
          violations.push(`${rel}: raw font-family "${val}" (use var(--font-family-*))`);
        }
      }

      for (const m of text.matchAll(zIndexRe)) {
        const val = m[1].trim();
        if (!val.startsWith('var(--z-') && val !== 'auto') {
          violations.push(`${rel}: raw z-index "${val}" (use var(--z-*))`);
        }
      }
    }

    assert.deepEqual(violations, [], `Strict CSS token violations:\n${violations.join('\n')}`);
  });

  it('forbids raw color literals in TypeScript source files', () => {
    const srcDir = join(webDir, 'src');
    const tsFiles = collectFiles(srcDir, ['.ts']);
    const rawColorRe = /['"`](#[0-9a-fA-F]{3,8}|(?:rgba?|hsla?|oklch|oklab)\s*\([^)]*\))['"`]/g;
    const varCallRe = /var\(\s*(--[a-z0-9-]+)\s*\)/g;

    const violations: string[] = [];
    for (const file of tsFiles) {
      const rel = relative(webDir, file);
      const text = readFileSync(file, 'utf8');

      for (const m of text.matchAll(rawColorRe)) {
        violations.push(`${rel}: raw color literal ${m[0]}`);
      }
      for (const m of text.matchAll(varCallRe)) {
        const varName = m[1];
        if (!artifacts.cssVars.has(varName) && !RUNTIME_LAYOUT_VARS.has(varName)) {
          violations.push(`${rel}: undefined CSS token "${varName}"`);
        }
      }
    }

    assert.deepEqual(violations, [], `Strict TS token violations:\n${violations.join('\n')}`);
  });
});
