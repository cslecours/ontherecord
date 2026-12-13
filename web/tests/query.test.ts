import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { QueryCache } from '../src/lib/query';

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
});
