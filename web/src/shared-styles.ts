import sharedCSS from './shared-styles.css?inline';

export function createSheet(cssText: string): CSSStyleSheet {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(cssText);
  return sheet;
}

export const sharedStyles = createSheet(sharedCSS);
