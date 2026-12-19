import './styles.css';
import { BASE_PATH, isMockSwMode, withBase } from './lib/base';
import { readThemePreference } from './lib/theme';
import { ensureThemeLoaded } from './lib/theme-loader';

async function waitForMockServiceWorker(): Promise<void> {
  if (!('serviceWorker' in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.register(`${BASE_PATH}mock-sw.js`, {
      scope: BASE_PATH,
    });
    await navigator.serviceWorker.ready;
    if (navigator.serviceWorker.controller) return;

    await new Promise<void>((resolve) => {
      const timer = window.setTimeout(resolve, 2500);
      navigator.serviceWorker.addEventListener(
        'controllerchange',
        () => {
          window.clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      reg.active?.postMessage('claim');
    });
  } catch {
    // Continue booting even if service workers are restricted in this browsing context.
  }
}

async function boot(): Promise<void> {
  const themeReady = ensureThemeLoaded(readThemePreference()).catch(() => undefined);

  if (isMockSwMode()) {
    await Promise.all([themeReady, waitForMockServiceWorker()]);
    await import('./components/shell/otr-app');
    return;
  }

  await themeReady;
  await import('./components/shell/otr-app');
  if ('serviceWorker' in navigator && window.isSecureContext) {
    window.addEventListener('load', () => {
      void navigator.serviceWorker
        .register(withBase('/sw.js'), { scope: BASE_PATH })
        .catch(() => undefined);
    });
  }
}

void boot();
