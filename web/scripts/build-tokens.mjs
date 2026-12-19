import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  buildArtifacts,
  generatedCssPath,
  generatedDocsPath,
  generatedPreviewCssPath,
  generatedThemesDir,
} from './tokens-lib.mjs';

const checkOnly = process.argv.includes('--check');
const { css, previewCss, themeCssFiles, docs } = buildArtifacts();

const expectedThemeFiles = [...themeCssFiles.entries()].map(([id, content]) => [
  resolve(generatedThemesDir, `${id}.generated.css`),
  content,
]);

if (checkOnly) {
  let stale = false;
  for (const [filePath, expected] of [
    [generatedCssPath, css],
    [generatedPreviewCssPath, previewCss],
    ...expectedThemeFiles,
    [generatedDocsPath, docs],
  ]) {
    let current = '';
    try {
      current = readFileSync(filePath, 'utf8');
    } catch {
      current = '';
    }
    if (current !== expected) {
      console.error(`Out of date: ${filePath}`);
      stale = true;
    }
  }
  if (existsSync(generatedThemesDir)) {
    const expectedNames = new Set([...themeCssFiles.keys()].map((id) => `${id}.generated.css`));
    for (const name of readdirSync(generatedThemesDir)) {
      if (name.endsWith('.generated.css') && !expectedNames.has(name)) {
        console.error(`Stale generated theme file: ${resolve(generatedThemesDir, name)}`);
        stale = true;
      }
    }
  }
  if (stale) {
    console.error('Run `npm run tokens:build` in web/ to regenerate token artifacts.');
    process.exit(1);
  }
  console.log('Design token artifacts are up to date.');
} else {
  mkdirSync(dirname(generatedCssPath), { recursive: true });
  mkdirSync(dirname(generatedPreviewCssPath), { recursive: true });
  mkdirSync(generatedThemesDir, { recursive: true });
  mkdirSync(dirname(generatedDocsPath), { recursive: true });
  writeFileSync(generatedCssPath, css, 'utf8');
  writeFileSync(generatedPreviewCssPath, previewCss, 'utf8');
  for (const [filePath, content] of expectedThemeFiles) {
    writeFileSync(filePath, content, 'utf8');
  }
  const expectedNames = new Set([...themeCssFiles.keys()].map((id) => `${id}.generated.css`));
  for (const name of readdirSync(generatedThemesDir)) {
    if (name.endsWith('.generated.css') && !expectedNames.has(name)) {
      unlinkSync(resolve(generatedThemesDir, name));
    }
  }
  writeFileSync(generatedDocsPath, docs, 'utf8');
  console.log(`Generated ${generatedCssPath}`);
  console.log(`Generated ${generatedPreviewCssPath}`);
  console.log(
    `Generated ${expectedThemeFiles.length} on-demand theme stylesheets in ${generatedThemesDir}`,
  );
  console.log(`Generated ${generatedDocsPath}`);
}
