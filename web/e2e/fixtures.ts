import type { Page } from '@playwright/test';
import { createDefaultMockState, createMockApiHandler, type MockApiState } from '../mocks/mock-api';

export type { MockApiState };
export { createDefaultMockState };

export async function installMockApi(
  page: Page,
  configure?: (state: MockApiState) => void,
): Promise<MockApiState> {
  const state = createDefaultMockState();
  configure?.(state);
  const handle = createMockApiHandler(state);

  await page.route(
    (url) =>
      url.pathname.startsWith('/api/') ||
      url.pathname.startsWith('/audio/') ||
      url.pathname === '/healthz',
    async (route) => {
      const req = route.request();
      const res = handle({
        method: req.method(),
        url: req.url(),
        body: req.postData() ?? undefined,
      });
      if (!res) {
        return route.continue();
      }
      return route.fulfill({
        status: res.status,
        contentType: res.contentType,
        headers: res.headers,
        body: res.body instanceof Uint8Array ? Buffer.from(res.body) : res.body,
      });
    },
  );

  return state;
}
