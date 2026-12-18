import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  buildArtifacts,
  generatedCssPath,
  generatedDocsPath,
  generatedPreviewCssPath,
} from './tokens-lib.mjs';

const checkOnly = process.argv.includes('--check');
const { css, previewCss, docs } = buildArtifacts();

if (checkOnly) {
  let stale = false;
  for (const [filePath, expected] of [
    [generatedCssPath, css],
    [generatedPreviewCssPath, previewCss],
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
  if (stale) {
    console.error('Run `npm run tokens:build` in web/ to regenerate token artifacts.');
    process.exit(1);
  }
  console.log('Design token artifacts are up to date.');
} else {
  mkdirSync(dirname(generatedCssPath), { recursive: true });
  mkdirSync(dirname(generatedPreviewCssPath), { recursive: true });
  mkdirSync(dirname(generatedDocsPath), { recursive: true });
  writeFileSync(generatedCssPath, css, 'utf8');
  writeFileSync(generatedPreviewCssPath, previewCss, 'utf8');
  writeFileSync(generatedDocsPath, docs, 'utf8');
  console.log(`Generated ${generatedCssPath}`);
  console.log(`Generated ${generatedPreviewCssPath}`);
  console.log(`Generated ${generatedDocsPath}`);
}
