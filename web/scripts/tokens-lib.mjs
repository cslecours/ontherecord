import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));

function findWebDir() {
  const candidates = [resolve(scriptDir, '..'), process.cwd(), resolve(process.cwd(), 'web')];
  for (const dir of candidates) {
    if (existsSync(resolve(dir, 'tokens/ontherecord.resolver.json'))) {
      return dir;
    }
  }
  return resolve(scriptDir, '..');
}

export const webDir = findWebDir();
export const repoDir = resolve(webDir, '..');
export const resolverPath = resolve(webDir, 'tokens/ontherecord.resolver.json');
export const generatedCssPath = resolve(webDir, 'src/tokens.generated.css');
export const generatedPreviewCssPath = resolve(webDir, 'src/tokens-preview.generated.css');
export const generatedThemesDir = resolve(webDir, 'src/themes');
export const generatedDocsPath = resolve(repoDir, 'docs/TOKENS.md');

const ALIAS_RE = /^\{([a-zA-Z0-9_.-]+)\}$/;
const HEX_RE = /^#[0-9a-f]{6}$/i;

export function toKebabSegment(segment) {
  return segment
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1-$2')
    .replace(/([a-zA-Z])([0-9])/g, '$1-$2')
    .toLowerCase();
}

export function toCssVarName(tokenPath) {
  return `--${tokenPath.split('.').map(toKebabSegment).join('-')}`;
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function deepMerge(target, source) {
  const out = { ...target };
  for (const [key, val] of Object.entries(source)) {
    if (key.startsWith('$')) {
      out[key] = val;
      continue;
    }
    if (
      isPlainObject(val) &&
      !('$value' in val) &&
      isPlainObject(out[key]) &&
      !('$value' in out[key])
    ) {
      out[key] = deepMerge(out[key], val);
    } else {
      out[key] = val;
    }
  }
  return out;
}

export function flattenTokens(tree, prefix = [], inheritedType = undefined, out = new Map()) {
  const groupType = typeof tree.$type === 'string' ? tree.$type : inheritedType;
  for (const [key, node] of Object.entries(tree)) {
    if (key.startsWith('$')) continue;
    if (!isPlainObject(node)) {
      throw new Error(`Invalid token node at "${[...prefix, key].join('.')}"`);
    }
    const pathParts = [...prefix, key];
    if ('$value' in node) {
      const type = typeof node.$type === 'string' ? node.$type : groupType;
      if (!type) {
        throw new Error(`Token "${pathParts.join('.')}" is missing $type`);
      }
      const path = pathParts.join('.');
      out.set(path, {
        path,
        type,
        rawValue: node.$value,
        description: typeof node.$description === 'string' ? node.$description : '',
      });
    } else {
      flattenTokens(node, pathParts, groupType, out);
    }
  }
  return out;
}

export function loadResolver(path = resolverPath) {
  const resolver = readJson(path);
  if (resolver.version !== '2025.10') {
    throw new Error(`Expected DTCG resolver version "2025.10", got "${resolver.version}"`);
  }
  if (!Array.isArray(resolver.resolutionOrder) || resolver.resolutionOrder.length === 0) {
    throw new Error('DTCG resolver is missing resolutionOrder');
  }
  return { resolver, baseDir: dirname(path) };
}

function loadSourceList(sources, baseDir) {
  let merged = {};
  for (const entry of sources) {
    if (isPlainObject(entry) && typeof entry.$ref === 'string') {
      const targetPath = resolve(baseDir, entry.$ref);
      merged = deepMerge(merged, readJson(targetPath));
    } else if (isPlainObject(entry)) {
      merged = deepMerge(merged, entry);
    } else {
      throw new Error(`Unsupported source entry in resolver: ${JSON.stringify(entry)}`);
    }
  }
  return merged;
}

export function resolveTokenSet(themeName, path = resolverPath) {
  const { resolver, baseDir } = loadResolver(path);
  let merged = {};

  for (const step of resolver.resolutionOrder) {
    if (!isPlainObject(step) || typeof step.$ref !== 'string') {
      throw new Error(`Invalid resolutionOrder entry: ${JSON.stringify(step)}`);
    }
    if (step.$ref.startsWith('#/sets/')) {
      const setName = step.$ref.slice('#/sets/'.length);
      const setDef = resolver.sets?.[setName];
      if (!setDef) throw new Error(`Unknown set "${setName}" in resolutionOrder`);
      merged = deepMerge(merged, loadSourceList(setDef.sources, baseDir));
    } else if (step.$ref.startsWith('#/modifiers/')) {
      const modName = step.$ref.slice('#/modifiers/'.length);
      const modDef = resolver.modifiers?.[modName];
      if (!modDef) throw new Error(`Unknown modifier "${modName}" in resolutionOrder`);
      const contextName = modName === 'theme' ? themeName : modDef.default;
      const contextSources = modDef.contexts?.[contextName];
      if (!contextSources) {
        throw new Error(`Unknown context "${contextName}" for modifier "${modName}"`);
      }
      merged = deepMerge(merged, loadSourceList(contextSources, baseDir));
    } else {
      throw new Error(`Unsupported $ref in resolutionOrder: "${step.$ref}"`);
    }
  }

  const tokens = flattenTokens(merged);
  const resolved = new Map();

  function resolveValue(tokenPath, stack = new Set()) {
    if (resolved.has(tokenPath)) return resolved.get(tokenPath);
    if (stack.has(tokenPath)) {
      throw new Error(`Circular token alias detected: ${[...stack, tokenPath].join(' -> ')}`);
    }
    const token = tokens.get(tokenPath);
    if (!token) {
      throw new Error(`Missing referenced token "${tokenPath}"`);
    }
    stack.add(tokenPath);

    let value = token.rawValue;
    let aliasOf = null;
    if (typeof value === 'string') {
      const match = ALIAS_RE.exec(value);
      if (match) {
        aliasOf = match[1];
        const target = resolveValue(aliasOf, stack);
        value = target.value;
      }
    }

    stack.delete(tokenPath);
    const entry = {
      ...token,
      value,
      aliasOf,
      cssVar: token.path.startsWith('palette.') ? null : toCssVarName(token.path),
    };
    resolved.set(tokenPath, entry);
    return entry;
  }

  for (const tokenPath of tokens.keys()) {
    resolveValue(tokenPath);
  }

  return resolved;
}

function srgbComponentsToHex(components) {
  const bytes = components.map((c) => Math.round(c * 255));
  return `#${bytes.map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export function formatColor(value, tokenPath) {
  if (
    !isPlainObject(value) ||
    value.colorSpace !== 'srgb' ||
    !Array.isArray(value.components) ||
    value.components.length !== 3
  ) {
    throw new Error(`Token "${tokenPath}" must be a DTCG 2025.10 sRGB color object`);
  }
  const [r, g, b] = value.components;
  for (const c of [r, g, b]) {
    if (typeof c !== 'number' || !Number.isFinite(c) || c < 0 || c > 1) {
      throw new Error(`Token "${tokenPath}" has out-of-range sRGB component: ${c}`);
    }
  }
  const alpha = value.alpha ?? 1;
  if (typeof alpha !== 'number' || !Number.isFinite(alpha) || alpha < 0 || alpha > 1) {
    throw new Error(`Token "${tokenPath}" has invalid alpha: ${alpha}`);
  }
  const computedHex = srgbComponentsToHex([r, g, b]);
  if (value.hex !== undefined) {
    if (typeof value.hex !== 'string' || !HEX_RE.test(value.hex)) {
      throw new Error(`Token "${tokenPath}" has invalid hex "${value.hex}"`);
    }
    if (value.hex.toLowerCase() !== computedHex) {
      throw new Error(
        `Token "${tokenPath}" hex "${value.hex}" does not match sRGB components (${computedHex})`,
      );
    }
  }
  if (alpha < 1) {
    const rb = Math.round(r * 255);
    const gb = Math.round(g * 255);
    const bb = Math.round(b * 255);
    return `rgb(${rb} ${gb} ${bb} / ${alpha})`;
  }
  return computedHex;
}

function formatDimension(value, tokenPath) {
  if (!isPlainObject(value) || typeof value.value !== 'number' || !Number.isFinite(value.value)) {
    throw new Error(`Token "${tokenPath}" must be a DTCG 2025.10 dimension object`);
  }
  if (value.unit !== 'px' && value.unit !== 'rem') {
    throw new Error(
      `Token "${tokenPath}" uses unsupported dimension unit "${value.unit}" (expected px or rem)`,
    );
  }
  if (value.value === 0) return '0';
  return `${value.value}${value.unit}`;
}

function formatDuration(value, tokenPath) {
  if (
    !isPlainObject(value) ||
    typeof value.value !== 'number' ||
    !Number.isFinite(value.value) ||
    value.value < 0
  ) {
    throw new Error(`Token "${tokenPath}" must be a DTCG 2025.10 duration object`);
  }
  if (value.unit !== 'ms' && value.unit !== 's') {
    throw new Error(
      `Token "${tokenPath}" uses unsupported duration unit "${value.unit}" (expected ms or s)`,
    );
  }
  return `${value.value}${value.unit}`;
}

function formatFontFamily(value, tokenPath) {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? [value] : null;
  if (!list || list.length === 0) {
    throw new Error(`Token "${tokenPath}" must be a non-empty fontFamily`);
  }
  return list.map((f) => (/\s/.test(f) ? `"${f}"` : f)).join(', ');
}

function formatShadowLayer(layer, tokenPath) {
  if (!isPlainObject(layer)) {
    throw new Error(`Token "${tokenPath}" shadow layer must be an object`);
  }
  const inset = layer.inset ? 'inset ' : '';
  const x = formatDimension(layer.offsetX, `${tokenPath}.offsetX`);
  const y = formatDimension(layer.offsetY, `${tokenPath}.offsetY`);
  const blur = formatDimension(layer.blur, `${tokenPath}.blur`);
  const spread = formatDimension(layer.spread, `${tokenPath}.spread`);
  const color = formatColor(layer.color, `${tokenPath}.color`);
  return `${inset}${x} ${y} ${blur} ${spread} ${color}`;
}

export function formatCssValue(token) {
  switch (token.type) {
    case 'color':
      return formatColor(token.value, token.path);
    case 'dimension':
      return formatDimension(token.value, token.path);
    case 'duration':
      return formatDuration(token.value, token.path);
    case 'fontFamily':
      return formatFontFamily(token.value, token.path);
    case 'fontWeight':
      if (
        typeof token.value !== 'number' ||
        !Number.isInteger(token.value) ||
        token.value < 1 ||
        token.value > 1000
      ) {
        throw new Error(`Token "${token.path}" has invalid fontWeight: ${token.value}`);
      }
      return String(token.value);
    case 'number':
      if (typeof token.value !== 'number' || !Number.isFinite(token.value)) {
        throw new Error(`Token "${token.path}" has invalid number: ${token.value}`);
      }
      return String(token.value);
    case 'shadow':
      if (Array.isArray(token.value)) {
        return token.value.map((l) => formatShadowLayer(l, token.path)).join(', ');
      }
      return formatShadowLayer(token.value, token.path);
    default:
      throw new Error(`Unsupported DTCG token $type "${token.type}" at "${token.path}"`);
  }
}

export function listThemes(path = resolverPath) {
  const { resolver, baseDir } = loadResolver(path);
  const themeMod = resolver.modifiers?.theme;
  if (!themeMod || !isPlainObject(themeMod.contexts)) {
    throw new Error('DTCG resolver is missing modifiers.theme.contexts');
  }
  const themes = [];
  for (const [id, sources] of Object.entries(themeMod.contexts)) {
    const merged = loadSourceList(sources, baseDir);
    const meta = merged.$extensions?.['ontherecord.theme'] ?? {};
    const colorScheme =
      meta.colorScheme === 'light' || meta.colorScheme === 'dark'
        ? meta.colorScheme
        : id === 'light'
          ? 'light'
          : 'dark';
    const label = typeof meta.label === 'string' && meta.label.length > 0 ? meta.label : id;
    const tagline = typeof meta.tagline === 'string' ? meta.tagline : '';
    themes.push({ id, label, colorScheme, tagline });
  }
  return themes;
}

const PREVIEW_TOKEN_PATHS = [
  'color.bg.canvas',
  'color.bg.surface',
  'color.border.default',
  'color.text.primary',
  'color.accent.default',
  'color.transcript.bandB',
  'radius.sm',
  'radius.md',
  'radius.lg',
  'radius.full',
  'font.family.sans',
];

export function buildArtifacts(path = resolverPath) {
  const themes = listThemes(path);
  const themeIds = themes.map((t) => t.id);
  if (!themeIds.includes('dark') || !themeIds.includes('light')) {
    throw new Error('DTCG resolver must define both "dark" and "light" theme contexts');
  }

  const themeMaps = new Map();
  for (const theme of themes) {
    themeMaps.set(theme.id, resolveTokenSet(theme.id, path));
  }

  const darkMap = themeMaps.get('dark');
  const lightMap = themeMaps.get('light');

  for (const theme of themes) {
    if (theme.id === 'dark') continue;
    const map = themeMaps.get(theme.id);
    for (const key of darkMap.keys()) {
      if (!map.has(key)) {
        throw new Error(
          `Token "${key}" exists in dark theme but is missing from "${theme.id}" theme`,
        );
      }
    }
    for (const key of map.keys()) {
      if (!darkMap.has(key)) {
        throw new Error(
          `Token "${key}" exists in "${theme.id}" theme but is missing from dark theme`,
        );
      }
    }
  }

  const allScaleTokens = [];
  const themedTokens = [];
  const paletteTokens = [];

  for (const [key, darkToken] of darkMap.entries()) {
    const lightToken = lightMap.get(key);
    const darkCss = formatCssValue(darkToken);

    if (key.startsWith('palette.')) {
      paletteTokens.push({ token: darkToken, css: darkCss });
      continue;
    }

    const valuesByTheme = {};
    let allEqual = true;
    for (const theme of themes) {
      const tok = themeMaps.get(theme.id).get(key);
      const cssVal = formatCssValue(tok);
      valuesByTheme[theme.id] = { css: cssVal, aliasOf: tok.aliasOf };
      if (cssVal !== darkCss) allEqual = false;
    }

    const isColorOrShadow = key.startsWith('color.') || key.startsWith('shadow.');
    if (!isColorOrShadow) {
      allScaleTokens.push({ token: darkToken, css: darkCss });
    }
    if (isColorOrShadow || !allEqual) {
      themedTokens.push({
        path: key,
        cssVar: darkToken.cssVar,
        type: darkToken.type,
        description: darkToken.description || lightToken.description,
        dark: valuesByTheme.dark,
        light: valuesByTheme.light,
        byTheme: valuesByTheme,
      });
    }
  }

  const renderDeclarations = (entries, indent = '  ') =>
    entries.map((e) => `${indent}${e.cssVar}: ${e.value};`).join('\n');

  const scaleDecls = allScaleTokens.map((t) => ({ cssVar: t.token.cssVar, value: t.css }));
  const darkDecls = themedTokens.map((t) => ({ cssVar: t.cssVar, value: t.dark.css }));
  const lightDecls = themedTokens.map((t) => ({ cssVar: t.cssVar, value: t.light.css }));
  const colorTokens = themedTokens.filter((t) => t.type === 'color');
  const shadowTokens = themedTokens.filter((t) => t.type === 'shadow');
  const scaleOverrideTokens = themedTokens.filter((t) => t.type !== 'color' && t.type !== 'shadow');
  const colorDarkDecls = colorTokens.map((t) => ({
    cssVar: t.cssVar,
    value: `light-dark(${t.light.css}, ${t.dark.css})`,
  }));
  const shadowDarkDecls = darkDecls.filter((d) => shadowTokens.some((t) => t.cssVar === d.cssVar));
  const shadowLightDecls = lightDecls.filter((d) =>
    shadowTokens.some((t) => t.cssVar === d.cssVar),
  );

  const customThemes = themes.filter((t) => t.id !== 'dark' && t.id !== 'light');
  const themeCssFiles = new Map();
  for (const theme of customThemes) {
    const decls = themedTokens.map((t) => ({
      cssVar: t.cssVar,
      value: t.byTheme[theme.id].css,
    }));
    const themeCss = [
      '/* Auto-generated from web/tokens/ontherecord.resolver.json (W3C DTCG 2025.10). */',
      '/* Do not edit directly — run `npm run tokens:build` in web/. */',
      '',
      `:root[data-theme="${theme.id}"] {`,
      `  color-scheme: ${theme.colorScheme};`,
      renderDeclarations(decls),
      '}',
      '',
    ].join('\n');
    themeCssFiles.set(theme.id, themeCss);
  }

  const previewTokensByPath = new Map(themedTokens.map((t) => [t.path, t]));
  const systemPreviewDecls = PREVIEW_TOKEN_PATHS.map((tokenPath) => {
    const t = previewTokensByPath.get(tokenPath);
    if (!t) {
      const fallback = darkMap.get(tokenPath);
      return { cssVar: fallback.cssVar, value: formatCssValue(fallback) };
    }
    return {
      cssVar: t.cssVar,
      value: t.type === 'color' ? `light-dark(${t.light.css}, ${t.dark.css})` : t.dark.css,
    };
  });

  const previewBlocks = [
    '[data-theme-preview="system"] {',
    '  color-scheme: light dark;',
    renderDeclarations(systemPreviewDecls),
    '}',
    '',
    ...themes.flatMap((theme) => {
      const decls = PREVIEW_TOKEN_PATHS.map((tokenPath) => {
        const t = previewTokensByPath.get(tokenPath);
        if (!t) {
          const fallback = themeMaps.get(theme.id).get(tokenPath);
          return { cssVar: fallback.cssVar, value: formatCssValue(fallback) };
        }
        return { cssVar: t.cssVar, value: t.byTheme[theme.id].css };
      });
      return [
        `[data-theme-preview="${theme.id}"] {`,
        `  color-scheme: ${theme.colorScheme};`,
        renderDeclarations(decls),
        '}',
        '',
      ];
    }),
  ];

  const css = [
    '/* Auto-generated from web/tokens/ontherecord.resolver.json (W3C DTCG 2025.10). */',
    '/* Do not edit directly — run `npm run tokens:build` in web/. */',
    '',
    ':root {',
    '  color-scheme: light dark;',
    renderDeclarations(scaleDecls),
    renderDeclarations(colorDarkDecls),
    renderDeclarations(shadowDarkDecls),
    '}',
    '',
    '@media (prefers-color-scheme: light) {',
    '  :root:not([data-theme]) {',
    '    color-scheme: light;',
    renderDeclarations(shadowLightDecls, '    '),
    '  }',
    '}',
    '',
    ':root[data-theme="dark"] {',
    '  color-scheme: dark;',
    renderDeclarations(shadowDarkDecls),
    '}',
    '',
    ':root[data-theme="light"] {',
    '  color-scheme: light;',
    renderDeclarations(shadowLightDecls),
    '}',
    '',
  ].join('\n');

  const previewCss = [
    '/* Auto-generated from web/tokens/ontherecord.resolver.json (W3C DTCG 2025.10). */',
    '/* Do not edit directly — run `npm run tokens:build` in web/. */',
    '',
    ...previewBlocks,
  ].join('\n');

  const escMd = (s) => String(s).replace(/\|/g, '\\|');
  const formatThemeCell = ({ css: val, aliasOf }) =>
    aliasOf ? `\`${escMd(val)}\` (\`${escMd(aliasOf)}\`)` : `\`${escMd(val)}\``;

  const groupLabels = [
    ['font.', 'Typography'],
    ['space.', 'Spacing'],
    ['size.', 'Control & Target Sizes'],
    ['radius.', 'Border Radius'],
    ['blur.', 'Glass Blur'],
    ['duration.', 'Motion'],
    ['z.', 'Z-Index Layers'],
    ['layout.', 'Layout'],
  ];

  const docLines = [
    '# Design Token Reference',
    '',
    '> Auto-generated from [`web/tokens/ontherecord.resolver.json`](../web/tokens/ontherecord.resolver.json) (W3C DTCG 2025.10).',
    '> Do not edit manually — run `npm run tokens:build` in `web/` after modifying `web/tokens/`.',
    '',
    'See [`docs/DESIGN_SYSTEM.md`](./DESIGN_SYSTEM.md) for usage guidelines, theme behavior, and component patterns.',
    '',
    '## Themes',
    '',
    '| Theme | `data-theme` | `color-scheme` | Description |',
    '| --- | --- | --- | --- |',
    ...themes.map(
      (theme) =>
        `| **${escMd(theme.label)}** | \`${escMd(theme.id)}\` | \`${theme.colorScheme}\` | ${escMd(theme.tagline)} |`,
    ),
    '',
    '## Semantic Colors (Light & Dark)',
    '',
    '| CSS Variable | DTCG Token | Dark | Light | Description |',
    '| --- | --- | --- | --- | --- |',
    ...colorTokens.map(
      (t) =>
        `| \`${t.cssVar}\` | \`${t.path}\` | ${formatThemeCell(t.dark)} | ${formatThemeCell(t.light)} | ${escMd(t.description)} |`,
    ),
  ];

  if (customThemes.length > 0) {
    docLines.push(
      '',
      '## Fun Themes — Semantic Colors',
      '',
      `| CSS Variable | ${customThemes.map((th) => escMd(th.label)).join(' | ')} |`,
      `| --- | ${customThemes.map(() => '---').join(' | ')} |`,
      ...colorTokens.map(
        (t) =>
          `| \`${t.cssVar}\` | ${customThemes.map((th) => `\`${escMd(t.byTheme[th.id].css)}\``).join(' | ')} |`,
      ),
    );
  }

  docLines.push(
    '',
    '## Elevation & Glow Shadows (Light & Dark)',
    '',
    '| CSS Variable | DTCG Token | Dark | Light | Description |',
    '| --- | --- | --- | --- | --- |',
    ...shadowTokens.map(
      (t) =>
        `| \`${t.cssVar}\` | \`${t.path}\` | \`${escMd(t.dark.css)}\` | \`${escMd(t.light.css)}\` | ${escMd(t.description)} |`,
    ),
  );

  if (customThemes.length > 0) {
    docLines.push(
      '',
      '## Fun Themes — Elevation & Glow Shadows',
      '',
      `| CSS Variable | ${customThemes.map((th) => escMd(th.label)).join(' | ')} |`,
      `| --- | ${customThemes.map(() => '---').join(' | ')} |`,
      ...shadowTokens.map(
        (t) =>
          `| \`${t.cssVar}\` | ${customThemes.map((th) => `\`${escMd(t.byTheme[th.id].css)}\``).join(' | ')} |`,
      ),
    );
  }

  if (customThemes.length > 0 && scaleOverrideTokens.length > 0) {
    docLines.push(
      '',
      '## Fun Themes — Shape & Typography',
      '',
      `| CSS Variable | Default | ${customThemes.map((th) => escMd(th.label)).join(' | ')} |`,
      `| --- | --- | ${customThemes.map(() => '---').join(' | ')} |`,
      ...scaleOverrideTokens.map(
        (t) =>
          `| \`${t.cssVar}\` | \`${escMd(t.dark.css)}\` | ${customThemes.map((th) => `\`${escMd(t.byTheme[th.id].css)}\``).join(' | ')} |`,
      ),
    );
  }

  for (const [prefix, heading] of groupLabels) {
    const items = allScaleTokens.filter((t) => t.token.path.startsWith(prefix));
    docLines.push(
      '',
      `## ${heading}`,
      '',
      '| CSS Variable | DTCG Token | Type | Value | Description |',
      '| --- | --- | --- | --- | --- |',
      ...items.map(
        (t) =>
          `| \`${t.token.cssVar}\` | \`${t.token.path}\` | \`${t.token.type}\` | \`${escMd(t.css)}\` | ${escMd(t.token.description)} |`,
      ),
    );
  }

  docLines.push(
    '',
    '## Primitive Color Palette (Internal)',
    '',
    'Primitives live in [`web/tokens/primitives.tokens.json`](../web/tokens/primitives.tokens.json) and are referenced by semantic theme tokens via DTCG `{alias}` pointers. They are intentionally **not** emitted as CSS custom properties so components cannot bypass theme resolution.',
    '',
    '| DTCG Token | sRGB Hex |',
    '| --- | --- |',
    ...paletteTokens.map((p) => `| \`${p.token.path}\` | \`${p.css}\` |`),
    '',
  );

  const docs = docLines.join('\n');

  return {
    css,
    previewCss,
    themeCssFiles,
    docs,
    cssVars: new Set([...scaleDecls.map((d) => d.cssVar), ...darkDecls.map((d) => d.cssVar)]),
    darkMap,
    lightMap,
    themeMaps,
    themes,
  };
}
