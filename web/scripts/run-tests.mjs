import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

const webDir = resolve(import.meta.dirname, '..');
const testsDir = join(webDir, 'tests');
const outDir = join(webDir, 'node_modules', '.cache', 'otr-tests');
const rolldownBin = join(webDir, 'node_modules', '.bin', 'rolldown');

const entries = readdirSync(testsDir)
  .filter((name) => name.endsWith('.test.ts'))
  .sort()
  .map((name) => join(testsDir, name));

if (entries.length === 0) {
  console.error('No test files found in web/tests');
  process.exit(1);
}

rmSync(outDir, { recursive: true, force: true });

execFileSync(
  rolldownBin,
  [...entries, '--dir', outDir, '--format', 'esm', '--platform', 'node', '--logLevel', 'silent'],
  { cwd: webDir, stdio: 'inherit' },
);

const compiled = readdirSync(outDir)
  .filter((name) => name.endsWith('.test.js'))
  .sort()
  .map((name) => join(outDir, name));

const result = spawnSync(process.execPath, ['--test', ...compiled], {
  cwd: webDir,
  stdio: 'inherit',
});

process.exit(result.status ?? 1);
