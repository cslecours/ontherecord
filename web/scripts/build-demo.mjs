import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const webDir = resolve(import.meta.dirname, '..');
const rawBase = process.env.VITE_BASE || '/ontherecord/';
const base = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;
const outDirName = process.env.VITE_OUT_DIR || 'dist-demo';
const outDir = resolve(webDir, outDirName);

const bin = (name) => join(webDir, 'node_modules', '.bin', name);

// 1. Ensure tokens and TypeScript types are valid.
execFileSync(process.execPath, [join(webDir, 'scripts', 'build-tokens.mjs')], {
  cwd: webDir,
  stdio: 'inherit',
});
execFileSync(bin('tsc'), ['--noEmit'], { cwd: webDir, stdio: 'inherit' });

// 2. Build SPA bundle with VITE_MOCK_SW=1 and configured base path.
execFileSync(bin('vite'), ['build'], {
  cwd: webDir,
  stdio: 'inherit',
  env: {
    ...process.env,
    VITE_BASE: base,
    VITE_MOCK_SW: '1',
    VITE_OUT_DIR: outDirName,
  },
});

// 3. Bundle the mock Service Worker as a standalone IIFE next to index.html.
execFileSync(
  bin('rolldown'),
  [
    join(webDir, 'mocks', 'mock-sw.ts'),
    '--file',
    join(outDir, 'mock-sw.js'),
    '--format',
    'iife',
    '--minify',
  ],
  { cwd: webDir, stdio: 'inherit' },
);

// 4. Remove the production app-shell SW from the demo bundle so only mock-sw.js is served.
const prodSw = join(outDir, 'sw.js');
if (existsSync(prodSw)) {
  rmSync(prodSw);
}

// 5. Copy index.html to 404.html so GitHub Pages serves the SPA on direct deep-link loads.
copyFileSync(join(outDir, 'index.html'), join(outDir, '404.html'));

// 6. Rewrite manifest.webmanifest paths to respect the subpath base.
const manifestPath = join(outDir, 'manifest.webmanifest');
if (existsSync(manifestPath)) {
  const prefix = base === '/' ? '' : base.slice(0, -1);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.start_url = `${prefix}/listen`;
  manifest.scope = base;
  if (Array.isArray(manifest.icons)) {
    for (const icon of manifest.icons) {
      if (typeof icon.src === 'string' && icon.src.startsWith('/')) {
        icon.src = `${prefix}${icon.src}`;
      }
    }
  }
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

console.log(`Built GitHub Pages mock-SW demo into ${outDir} (base: ${base})`);
