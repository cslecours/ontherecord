import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createVisibilityPoller, QueryCache, queryKeys } from '../src/lib/query';
import { flushMicrotasks, ManualClock } from './helpers/fake-audio';

describe('QueryCache', () => {
  it('deduplicates in-flight requests and reuses fresh cached data', async () => {
    const cache = new QueryCache();
    const first = new AbortController();
    const second = new AbortController();
    let calls = 0;
    let resolveRequest!: (value: string) => void;
    const requestStarted = new Promise<void>((resolve) => {
      resolveRequest = () => resolve();
    });
    const queryFn = async () => {
      calls += 1;
      resolveRequest();
      return 'cached value';
    };

    const firstResult = cache.fetch(['status'], queryFn, { signal: first.signal });
    const secondResult = cache.fetch(['status'], queryFn, { signal: second.signal });
    await requestStarted;

    assert.deepEqual(await Promise.all([firstResult, secondResult]), [
      'cached value',
      'cached value',
    ]);
    assert.equal(calls, 1);
    assert.equal(
      await cache.fetch(['status'], queryFn, { signal: new AbortController().signal }),
      'cached value',
    );
    assert.equal(calls, 1);
  });

  it('keeps a shared request alive until its last consumer aborts', async () => {
    const cache = new QueryCache();
    const first = new AbortController();
    const second = new AbortController();
    let requestSignal: AbortSignal | undefined;
    let resolveRequest!: (value: string) => void;
    const requestStarted = new Promise<void>((resolve) => {
      resolveRequest = () => resolve();
    });
    const queryFn = (signal: AbortSignal) =>
      new Promise<string>((resolve) => {
        requestSignal = signal;
        resolveRequest();
        signal.addEventListener('abort', () => resolve('aborted'));
      });

    const firstResult = cache.fetch(['jobs'], queryFn, { signal: first.signal });
    const secondResult = cache.fetch(['jobs'], queryFn, { signal: second.signal });
    await requestStarted;
    first.abort();

    await assert.rejects(firstResult, { name: 'AbortError' });
    assert.equal(requestSignal?.aborted, false);
    second.abort();
    await assert.rejects(secondResult, { name: 'AbortError' });
    assert.equal(requestSignal?.aborted, true);
  });

  it('invalidates matching query-key prefixes and ignores object key order', async () => {
    const cache = new QueryCache();
    let calls = 0;
    const queryFn = async () => ++calls;

    assert.equal(await cache.fetch(['jobs', { status: 'failed', station: 'a' }], queryFn), 1);
    assert.equal(await cache.fetch(['jobs', { station: 'a', status: 'failed' }], queryFn), 1);
    assert.equal(await cache.fetch(['status'], queryFn), 2);
    cache.invalidate(['jobs']);

    assert.equal(await cache.fetch(['jobs', { status: 'failed', station: 'a' }], queryFn), 3);
    assert.equal(await cache.fetch(['status'], queryFn), 2);
  });

  it('prevents invalidated in-flight responses from overwriting cache and does not abort prior consumers', async () => {
    const cache = new QueryCache();
    let resolveFirst!: (value: string) => void;
    let resolveSecond!: (value: string) => void;
    let calls = 0;

    const firstPromise = cache.fetch(
      ['status'],
      () =>
        new Promise<string>((resolve) => {
          calls += 1;
          resolveFirst = resolve;
        }),
    );

    const secondPromise = cache.refetch(
      ['status'],
      () =>
        new Promise<string>((resolve) => {
          calls += 1;
          resolveSecond = resolve;
        }),
    );

    await Promise.resolve();
    assert.equal(calls, 2);
    resolveSecond('fresh');
    assert.equal(await secondPromise, 'fresh');

    // Late resolution of invalidated first request must not clobber 'fresh' in cache.
    resolveFirst('stale');
    assert.equal(await firstPromise, 'stale');
    assert.equal(await cache.fetch(['status'], async () => 'unexpected'), 'fresh');
  });

  it('evicts oldest idle entries when exceeding maxEntries', async () => {
    const cache = new QueryCache(2);
    let calls = 0;
    const queryFn = async () => ++calls;

    assert.equal(await cache.fetch(['a'], queryFn), 1);
    assert.equal(await cache.fetch(['b'], queryFn), 2);
    assert.equal(await cache.fetch(['c'], queryFn), 3);

    // 'a' was evicted, 'b' and 'c' remain cached.
    assert.equal(await cache.fetch(['b'], queryFn), 2);
    assert.equal(await cache.fetch(['a'], queryFn), 4);
  });

  it('returns cached data via get() until invalidated and invalidates structured queryKeys prefixes', async () => {
    const cache = new QueryCache();
    let calls = 0;
    const next = async () => ++calls;

    assert.equal(cache.get(queryKeys.speakerDetail('spk-1')), undefined);
    assert.equal(await cache.fetch(queryKeys.speakerDetail('spk-1'), next), 1);
    assert.equal(await cache.fetch(queryKeys.speakersList({ sort: 'recent' }), next), 2);
    assert.equal(await cache.fetch(queryKeys.speakerStats, next), 3);
    assert.equal(await cache.fetch(queryKeys.speakerDuplicates({ limit: 25 }), next), 4);
    assert.equal(await cache.fetch(queryKeys.mentions({ days: 7 }), next), 5);
    assert.equal(await cache.fetch(queryKeys.stories({ days: 7 }), next), 6);
    assert.equal(await cache.fetch(queryKeys.watchlistHits({ days: 7 }), next), 7);
    assert.equal(await cache.fetch(queryKeys.clips({ tag: 'news' }), next), 8);
    assert.equal(await cache.fetch(queryKeys.clipDetail('c-1'), next), 9);
    assert.equal(await cache.fetch(queryKeys.showsCatalog(), next), 10);
    assert.equal(
      await cache.fetch(queryKeys.showDetail('ici', 'morning', { limit: 250 }), next),
      11,
    );
    assert.equal(await cache.fetch(queryKeys.settings, next), 12);

    assert.equal(cache.get(queryKeys.speakerDetail('spk-1')), 1);
    assert.equal(cache.get(queryKeys.settings), 12);

    // Invalidating ['speakers'] clears all speaker queries without touching mentions/clips/settings.
    cache.invalidate(queryKeys.speakers);
    assert.equal(cache.get(queryKeys.speakerDetail('spk-1')), undefined);
    assert.equal(cache.get(queryKeys.speakerStats), undefined);
    assert.equal(await cache.fetch(queryKeys.speakersList({ sort: 'recent' }), next), 13);
    assert.equal(await cache.fetch(queryKeys.mentions({ days: 7 }), next), 5);
    assert.equal(await cache.fetch(queryKeys.settings, next), 12);

    // Invalidating ['mentions'] clears mentions, stories, and watchlistHits together.
    cache.invalidate(queryKeys.mentionsRoot);
    assert.equal(await cache.fetch(queryKeys.mentions({ days: 7 }), next), 14);
    assert.equal(await cache.fetch(queryKeys.stories({ days: 7 }), next), 15);
    assert.equal(await cache.fetch(queryKeys.watchlistHits({ days: 7 }), next), 16);

    // Invalidating ['clips'] clears both clip lists and clip detail.
    cache.invalidate(queryKeys.clipsRoot);
    assert.equal(await cache.fetch(queryKeys.clips({ tag: 'news' }), next), 17);
    assert.equal(await cache.fetch(queryKeys.clipDetail('c-1'), next), 18);

    // Invalidating ['shows'] clears catalog and show detail.
    cache.invalidate(queryKeys.shows);
    assert.equal(await cache.fetch(queryKeys.showsCatalog(), next), 19);
    assert.equal(
      await cache.fetch(queryKeys.showDetail('ici', 'morning', { limit: 250 }), next),
      20,
    );
  });
});

class FakeDocument extends EventTarget {
  public hidden = false;
}

describe('createVisibilityPoller', () => {
  it('pauses while hidden, refreshes on visibility/focus/online, coalesces overlaps, and stops on abort', async () => {
    const clock = new ManualClock();
    const doc = new FakeDocument();
    const win = new EventTarget();
    const ac = new AbortController();

    let calls = 0;
    let releasePending: (() => void) | null = null;
    const fn = () => {
      calls += 1;
      if (calls === 2) {
        return new Promise<void>((resolve) => {
          releasePending = resolve;
        });
      }
      return undefined;
    };

    createVisibilityPoller(fn, 1_000, ac.signal, {
      setInterval: clock.setInterval as unknown as (
        cb: () => void,
        ms: number,
      ) => ReturnType<typeof setInterval>,
      clearInterval: clock.clearInterval as unknown as (id: ReturnType<typeof setInterval>) => void,
      document: doc,
      window: win,
    });

    // Tick while visible -> runs once.
    clock.advance(1_000);
    await flushMicrotasks();
    assert.equal(calls, 1);

    // Hide tab -> ticks and focus events do not run.
    doc.hidden = true;
    clock.advance(3_000);
    doc.dispatchEvent(new Event('visibilitychange'));
    win.dispatchEvent(new Event('focus'));
    await flushMicrotasks();
    assert.equal(calls, 1);

    // Tab becomes visible and immediately gains focus -> coalesced into one in-flight run (call #2).
    doc.hidden = false;
    doc.dispatchEvent(new Event('visibilitychange'));
    win.dispatchEvent(new Event('focus'));
    clock.advance(1_000); // Overlapping interval tick while call #2 is still running.
    await flushMicrotasks();
    assert.equal(calls, 2);

    // Release call #2, then online event runs call #3.
    releasePending?.();
    await flushMicrotasks();
    win.dispatchEvent(new Event('online'));
    await flushMicrotasks();
    assert.equal(calls, 3);

    // Aborting signal clears timer and removes listeners.
    ac.abort();
    clock.advance(5_000);
    doc.dispatchEvent(new Event('visibilitychange'));
    win.dispatchEvent(new Event('focus'));
    win.dispatchEvent(new Event('online'));
    await flushMicrotasks();
    assert.equal(calls, 3);
  });

  it('does not start when given an already-aborted signal', () => {
    const clock = new ManualClock();
    const ac = new AbortController();
    ac.abort();
    let calls = 0;

    const stop = createVisibilityPoller(
      () => {
        calls += 1;
      },
      1_000,
      ac.signal,
      {
        setInterval: clock.setInterval as unknown as (
          cb: () => void,
          ms: number,
        ) => ReturnType<typeof setInterval>,
        clearInterval: clock.clearInterval as unknown as (
          id: ReturnType<typeof setInterval>,
        ) => void,
        document: null,
        window: null,
      },
    );

    clock.advance(5_000);
    stop();
    assert.equal(calls, 0);
  });
});
