import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, it } from 'node:test';
import {
  buildArtifacts,
  generatedCssPath,
  generatedDocsPath,
  generatedPreviewCssPath,
  generatedThemesDir,
  webDir,
} from '../scripts/tokens-lib.mjs';
import { ALL_RESOLVED_THEMES, FUN_THEMES } from '../src/lib/theme';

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

  it('keeps generated CSS, per-theme CSS, and docs/TOKENS.md in sync with web/tokens/', () => {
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
    for (const [id, expectedThemeCss] of artifacts.themeCssFiles.entries() as Iterable<
      [string, string]
    >) {
      const themeCssPath = join(generatedThemesDir, `${id}.generated.css`);
      const actualThemeCss = readFileSync(themeCssPath, 'utf8');
      assert.equal(
        actualThemeCss,
        expectedThemeCss,
        `web/src/themes/${id}.generated.css is out of sync; run \`npm run tokens:build\``,
      );
    }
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
    const themeLoaderSrc = readFileSync(join(webDir, 'src/lib/theme-loader.ts'), 'utf8');
    for (const theme of artifacts.themes as Array<{ id: string; colorScheme: string }>) {
      const isBuiltIn = theme.id === 'dark' || theme.id === 'light';
      if (isBuiltIn) {
        assert.match(
          artifacts.css,
          new RegExp(
            `:root\\[data-theme="${theme.id}"\\] \\{\\n  color-scheme: ${theme.colorScheme};`,
          ),
        );
      } else {
        assert.doesNotMatch(
          artifacts.css,
          new RegExp(`:root\\[data-theme="${theme.id}"\\]`),
          `Fun theme "${theme.id}" must be split into web/src/themes/${theme.id}.generated.css, not bundled in tokens.generated.css`,
        );
        const themeCss = artifacts.themeCssFiles.get(theme.id) as string;
        assert.ok(themeCss, `Missing on-demand CSS artifact for theme "${theme.id}"`);
        assert.match(
          themeCss,
          new RegExp(
            `:root\\[data-theme="${theme.id}"\\] \\{\\n  color-scheme: ${theme.colorScheme};`,
          ),
        );
        assert.ok(
          themeLoaderSrc.includes(`themes/${theme.id}.generated.css`),
          `web/src/lib/theme-loader.ts is missing lazy loader for "${theme.id}"`,
        );
      }
      assert.ok(
        indexHtml.includes(`'${theme.id}'`),
        `web/index.html pre-paint script is missing theme "${theme.id}"`,
      );
    }
    assert.deepEqual(
      [...artifacts.themeCssFiles.keys()].sort(),
      [...FUN_THEMES].sort(),
      'On-demand theme CSS files must match FUN_THEMES',
    );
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
    // Verify per-theme shape and typography overrides are emitted in their on-demand files
    const phosphorCss = artifacts.themeCssFiles.get('phosphor') as string;
    const newsprintCss = artifacts.themeCssFiles.get('newsprint') as string;
    const bubblegumCss = artifacts.themeCssFiles.get('bubblegum') as string;
    assert.match(phosphorCss, /:root\[data-theme="phosphor"\] \{[^}]*--radius-xl: 0;/);
    assert.match(
      phosphorCss,
      /:root\[data-theme="phosphor"\] \{[^}]*--font-family-sans: ui-monospace/,
    );
    assert.match(newsprintCss, /:root\[data-theme="newsprint"\] \{[^}]*--radius-xl: 4px;/);
    assert.match(
      newsprintCss,
      /:root\[data-theme="newsprint"\] \{[^}]*--font-family-sans: "Iowan Old Style"/,
    );
    assert.match(bubblegumCss, /:root\[data-theme="bubblegum"\] \{[^}]*--radius-xl: 24px;/);
  });

  it('enforces strict token usage in all handwritten CSS files', () => {
    const srcDir = join(webDir, 'src');
    const cssFiles = collectFiles(srcDir, ['.css']).filter((f) => !f.endsWith('.generated.css'));
    assert.ok(cssFiles.length > 0, 'Expected component/shared CSS files to audit');

    const rawColorRe = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb|color)\s*\(/g;
    const varCallRe = /var\(\s*(--[a-z0-9-]+)(\s*,[^)]+)?\)/g;
    const fontFamilyRe = /font-family\s*:\s*([^;]+);/g;
    const fontWeightRe = /font-weight\s*:\s*([^;]+);/g;
    const lineHeightRe = /line-height\s*:\s*([^;]+);/g;
    const borderRadiusRe = /border-radius\s*:\s*([^;]+);/g;
    const blurRe = /blur\(\s*([^)]+)\)/g;
    const zIndexRe = /z-index\s*:\s*([^;]+);/g;
    const spacingPropRe =
      /(?:^|[{;\n])\s*(?:padding|margin|gap|row-gap|column-gap)(?:-[a-z]+)?\s*:\s*([^;{}]+);/g;
    const timingPropRe =
      /(?:^|[{;\n])\s*(?:transition|transition-duration|animation|animation-duration)\s*:\s*([^;{}]+);/g;

    const violations: string[] = [];
    const usedVars = new Set<string>();

    for (const file of cssFiles) {
      const rel = relative(webDir, file);
      const text = stripCssComments(readFileSync(file, 'utf8'));

      for (const m of text.matchAll(rawColorRe)) {
        violations.push(`${rel}: raw color literal "${m[0]}"`);
      }

      for (const m of text.matchAll(varCallRe)) {
        const varName = m[1];
        const fallback = m[2];
        usedVars.add(varName);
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

      for (const m of text.matchAll(fontWeightRe)) {
        const val = m[1].trim();
        if (!val.startsWith('var(--font-weight-') && val !== 'inherit') {
          violations.push(`${rel}: raw font-weight "${val}" (use var(--font-weight-*))`);
        }
      }

      for (const m of text.matchAll(lineHeightRe)) {
        const val = m[1].trim();
        if (!val.startsWith('var(--font-line-height-') && val !== 'inherit') {
          violations.push(`${rel}: raw line-height "${val}" (use var(--font-line-height-*))`);
        }
      }

      for (const m of text.matchAll(borderRadiusRe)) {
        const val = m[1].trim();
        const stripped = val.replace(/var\(--radius-[a-z0-9-]+\)/g, '').trim();
        if (stripped && !/^(?:0\s*)+$/.test(stripped)) {
          violations.push(`${rel}: raw border-radius "${val}" (use var(--radius-*))`);
        }
      }

      for (const m of text.matchAll(blurRe)) {
        const val = m[1].trim();
        if (!val.startsWith('var(--blur-')) {
          violations.push(`${rel}: raw blur(${val}) (use var(--blur-*))`);
        }
      }

      for (const m of text.matchAll(zIndexRe)) {
        const val = m[1].trim();
        if (!val.startsWith('var(--z-') && val !== 'auto') {
          violations.push(`${rel}: raw z-index "${val}" (use var(--z-*))`);
        }
      }

      for (const m of text.matchAll(spacingPropRe)) {
        const val = m[1].trim();
        const stripped = val.replace(/var\([^)]+\)/g, '');
        const rawDims = stripped.match(/-?\d*\.?\d+(?:px|rem)\b/g);
        if (rawDims?.some((d) => !/^0(?:px|rem)?$/.test(d))) {
          violations.push(`${rel}: raw spacing "${val}" (use var(--space-*) or var(--size-*))`);
        }
      }

      for (const m of text.matchAll(timingPropRe)) {
        const val = m[1].trim();
        const stripped = val.replace(/var\([^)]+\)/g, '');
        if (/\b\d*\.?\d+m?s\b/.test(stripped)) {
          violations.push(`${rel}: raw duration in "${val}" (use var(--duration-*))`);
        }
      }
    }

    // Collect TS var() references too before checking for unused tokens
    for (const file of collectFiles(srcDir, ['.ts'])) {
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(varCallRe)) {
        usedVars.add(m[1]);
      }
    }

    for (const cssVar of artifacts.cssVars as Set<string>) {
      if (!usedVars.has(cssVar)) {
        violations.push(`unused design token "${cssVar}" (remove or reference in web/src/)`);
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

  it('meets WCAG 2.2 AA contrast minimums across every theme', () => {
    interface ColorVal {
      components: [number, number, number];
      alpha?: number;
    }
    const composite = (fg: ColorVal, bg: ColorVal): ColorVal => {
      const a = fg.alpha ?? 1;
      return {
        components: [
          fg.components[0] * a + bg.components[0] * (1 - a),
          fg.components[1] * a + bg.components[1] * (1 - a),
          fg.components[2] * a + bg.components[2] * (1 - a),
        ],
        alpha: 1,
      };
    };
    const relLum = ([r, g, b]: [number, number, number]): number => {
      const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    };
    const contrast = (c1: ColorVal, c2: ColorVal): number => {
      const l1 = relLum(c1.components);
      const l2 = relLum(c2.components);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    const failures: string[] = [];
    for (const theme of artifacts.themes as Array<{ id: string }>) {
      const map = artifacts.themeMaps.get(theme.id);
      const g = (key: string): ColorVal => map.get(key).value;
      const canvas = g('color.bg.canvas');
      const surf = composite(g('color.glass.surface'), canvas);
      const raised = composite(g('color.glass.surfaceRaised'), surf);
      const inner = composite(g('color.glass.surfaceInner'), surf);
      const dock = composite(g('color.bg.dockGlass'), canvas);
      const accent = g('color.accent.default');
      const accentTint = composite(g('color.accent.tint'), surf);
      const succBg = composite(g('color.status.successBg'), surf);
      const warnBg = composite(g('color.status.warningBg'), surf);
      const dangBg = composite(g('color.status.dangerBg'), surf);
      const mutedBg = composite(g('color.status.mutedBg'), surf);
      const markBg = composite(g('color.status.markBg'), surf);
      const ctrlOnSurf = composite(g('color.border.control'), surf);
      const ctrlOnInner = composite(g('color.border.control'), inner);

      const checks: Array<[string, ColorVal, ColorVal, number]> = [
        ['text.primary on glass.surface', g('color.text.primary'), surf, 4.5],
        ['text.strong on glass.surface', g('color.text.strong'), surf, 4.5],
        ['text.prose on glass.surface', g('color.text.prose'), surf, 4.5],
        ['text.soft on glass.surface', g('color.text.soft'), surf, 4.5],
        ['text.muted on glass.surface', g('color.text.muted'), surf, 4.5],
        ['text.muted on glass.inner', g('color.text.muted'), inner, 4.5],
        ['text.muted on glass.raised', g('color.text.muted'), raised, 4.5],
        ['text.mutedDim on glass.surface', g('color.text.mutedDim'), surf, 4.5],
        ['text.onAccent on accent.default', g('color.text.onAccent'), accent, 4.5],
        ['accent.default on glass.surface', accent, surf, 4.5],
        ['accent.soft on accent.tint', g('color.accent.soft'), accentTint, 4.5],
        ['accent.soft on dock', g('color.accent.soft'), dock, 4.5],
        ['status.successSoft on successBg', g('color.status.successSoft'), succBg, 4.5],
        ['status.successSoft on glass.surface', g('color.status.successSoft'), surf, 4.5],
        ['status.warningSoft on warnBg', g('color.status.warningSoft'), warnBg, 4.5],
        ['status.warningSoft on glass.surface', g('color.status.warningSoft'), surf, 4.5],
        ['status.dangerSoft on dangerBg', g('color.status.dangerSoft'), dangBg, 4.5],
        ['status.dangerSoft on glass.surface', g('color.status.dangerSoft'), surf, 4.5],
        ['text.muted on mutedBg', g('color.text.muted'), mutedBg, 4.5],
        ['text.mark on markBg', g('color.text.mark'), markBg, 4.5],
        ['text.tooltip on bg.tooltip', g('color.text.tooltip'), g('color.bg.tooltip'), 4.5],
        ['status.success graphic on glass.surface', g('color.status.success'), surf, 3.0],
        ['status.warning graphic on glass.surface', g('color.status.warning'), surf, 3.0],
        ['status.danger graphic on glass.surface', g('color.status.danger'), surf, 3.0],
        ['accent focus ring on canvas', accent, canvas, 3.0],
        ['accent focus ring on glass.surface', accent, surf, 3.0],
        ['border.control on glass.surface', ctrlOnSurf, surf, 3.0],
        ['border.control on glass.inner', ctrlOnInner, inner, 3.0],
      ];

      for (const [label, fg, bg, min] of checks) {
        const ratio = contrast(fg, bg);
        if (ratio < min) {
          failures.push(`${theme.id}: ${label} is ${ratio.toFixed(2)}:1 (requires >= ${min}:1)`);
        }
      }
    }

    assert.deepEqual(failures, [], `WCAG 2.2 AA contrast failures:\n${failures.join('\n')}`);

    // WCAG 2.2 AA (2.5.8) minimum target size token must be >= 24px
    const targetMin = artifacts.darkMap.get('size.targetMin');
    assert.ok(targetMin, 'Expected size.targetMin token to be defined');
    assert.equal(targetMin.value.unit, 'px');
    assert.ok(
      targetMin.value.value >= 24,
      `size.targetMin must be >= 24px for WCAG 2.2 AA (got ${targetMin.value.value}px)`,
    );
  });
});
