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

  it('invalidates matching query-key prefixes', async () => {
    const cache = new QueryCache();
    let calls = 0;
    const queryFn = async () => ++calls;
    const fetch = (key: readonly unknown[]) =>
      cache.fetch(key, queryFn, { signal: new AbortController().signal });

    assert.equal(await fetch(['jobs', { status: 'failed' }]), 1);
    assert.equal(await fetch(['status']), 2);
    cache.invalidate(['jobs']);

    assert.equal(await fetch(['jobs', { status: 'failed' }]), 3);
    assert.equal(await fetch(['status']), 2);
  });
});
