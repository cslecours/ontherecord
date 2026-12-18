interface InFlightQuery<T> {
  controller: AbortController;
  consumers: Set<symbol>;
  promise: Promise<T>;
}

interface QueryEntry {
  parts: string[];
  data: unknown;
  updatedAt: number;
  generation: number;
  inFlight: InFlightQuery<unknown> | null;
}

interface FetchQueryOptions {
  signal?: AbortSignal;
  staleTimeMs?: number;
}

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalize(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalize(v)}`).join(',')}}`;
}

export class QueryCache {
  private entries = new Map<string, QueryEntry>();
  private readonly maxEntries: number;

  constructor(maxEntries = 100) {
    this.maxEntries = Math.max(1, maxEntries);
  }

  get<T>(key: readonly unknown[]): T | undefined {
    const parts = key.map((part) => canonicalize(part));
    const cacheKey = `[${parts.join(',')}]`;
    const entry = this.entries.get(cacheKey);
    if (!entry || entry.data === undefined || entry.updatedAt === 0) return undefined;
    // Refresh insertion order for LRU eviction.
    this.entries.delete(cacheKey);
    this.entries.set(cacheKey, entry);
    return entry.data as T;
  }

  fetch<T>(
    key: readonly unknown[],
    queryFn: (signal: AbortSignal) => Promise<T>,
    { signal, staleTimeMs = 15_000 }: FetchQueryOptions = {},
  ): Promise<T> {
    if (signal?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));

    const parts = key.map((part) => canonicalize(part));
    const cacheKey = `[${parts.join(',')}]`;
    let entry = this.entries.get(cacheKey);
    if (!entry) {
      entry = { parts, data: undefined, updatedAt: 0, generation: 0, inFlight: null };
      this.entries.set(cacheKey, entry);
      this.prune();
    } else {
      // Refresh insertion order for LRU eviction.
      this.entries.delete(cacheKey);
      this.entries.set(cacheKey, entry);
    }

    if (entry.data !== undefined && Date.now() - entry.updatedAt < staleTimeMs) {
      return Promise.resolve(entry.data as T);
    }

    const flight = entry.inFlight
      ? (entry.inFlight as InFlightQuery<T>)
      : this.startQuery(entry, queryFn);
    return this.subscribeToFlight(entry, flight, signal);
  }

  refetch<T>(
    key: readonly unknown[],
    queryFn: (signal: AbortSignal) => Promise<T>,
    options: FetchQueryOptions = {},
  ): Promise<T> {
    this.invalidate(key);
    return this.fetch(key, queryFn, options);
  }

  invalidate(prefix: readonly unknown[]): void {
    const prefixParts = prefix.map((part) => canonicalize(part));
    for (const entry of this.entries.values()) {
      if (
        prefixParts.length <= entry.parts.length &&
        prefixParts.every((part, index) => entry.parts[index] === part)
      ) {
        entry.updatedAt = 0;
        entry.generation += 1;
        // Detach in-flight reference so the next fetch starts fresh without
        // aborting existing consumers still awaiting the prior request.
        entry.inFlight = null;
      }
    }
  }

  private prune(): void {
    if (this.entries.size <= this.maxEntries) return;
    for (const [cacheKey, entry] of this.entries) {
      if (this.entries.size <= this.maxEntries) break;
      if (!entry.inFlight) {
        this.entries.delete(cacheKey);
      }
    }
  }

  private startQuery<T>(
    entry: QueryEntry,
    queryFn: (signal: AbortSignal) => Promise<T>,
  ): InFlightQuery<T> {
    const controller = new AbortController();
    const consumers = new Set<symbol>();
    const generation = entry.generation;
    let flight: InFlightQuery<T>;
    const promise = Promise.resolve()
      .then(() => queryFn(controller.signal))
      .then((data) => {
        if (!controller.signal.aborted && entry.generation === generation) {
          entry.data = data;
          entry.updatedAt = Date.now();
        }
        return data;
      })
      .finally(() => {
        if (entry.inFlight === flight) entry.inFlight = null;
      });
    flight = { controller, consumers, promise };
    entry.inFlight = flight;
    return flight;
  }

  private subscribeToFlight<T>(
    entry: QueryEntry,
    flight: InFlightQuery<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    const consumer = Symbol();
    flight.consumers.add(consumer);

    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const release = () => {
        if (settled) return false;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        flight.consumers.delete(consumer);
        return true;
      };
      const onAbort = () => {
        if (!release()) return;
        reject(new DOMException('Aborted', 'AbortError'));
        if (flight.consumers.size === 0) {
          if (entry.inFlight === flight) entry.inFlight = null;
          flight.controller.abort();
        }
      };

      signal?.addEventListener('abort', onAbort, { once: true });
      flight.promise.then(
        (data) => {
          if (release()) resolve(data);
        },
        (error: unknown) => {
          if (release()) reject(error);
        },
      );
    });
  }
}

export const queryCache = new QueryCache();

export const queryKeys = {
  status: ['status'] as const,
  settings: ['settings'] as const,
  jobs: ['jobs'] as const,
  jobsList: (filters: { status: string; station: string; limit: number }) =>
    ['jobs', filters] as const,

  shows: ['shows'] as const,
  showsCatalog: (params: { station?: string; q?: string } = {}) =>
    ['shows', 'catalog', params] as const,
  showDetail: (
    stationId: string,
    showKey: string,
    params: { limit?: number; offset?: number } = {},
  ) => ['shows', 'detail', stationId, showKey, params] as const,

  speakers: ['speakers'] as const,
  speakersList: (
    params: {
      q?: string;
      named?: 'all' | 'named' | 'unnamed';
      station?: string;
      show?: string;
      min_speech_sec?: number;
      sort?: 'recent' | 'speech' | 'name';
      limit?: number;
      offset?: number;
    } = {},
  ) => ['speakers', 'list', params] as const,
  speakerDetail: (id: string) => ['speakers', 'detail', id] as const,
  speakerStats: ['speakers', 'stats'] as const,
  speakerDuplicates: (params: { min_similarity?: number; limit?: number } = {}) =>
    ['speakers', 'duplicates', params] as const,

  mentionsRoot: ['mentions'] as const,
  mentions: (
    params: {
      date?: string;
      days?: number;
      station?: string;
      type?: string;
      kind?: string;
      limit?: number;
    } = {},
  ) => ['mentions', 'list', params] as const,
  stories: (
    params: {
      date?: string;
      days?: number;
      station?: string;
      min_stations?: number;
      limit?: number;
    } = {},
  ) => ['mentions', 'stories', params] as const,
  watchlistHits: (
    params: {
      date?: string;
      days?: number;
      station?: string;
      kind?: string;
      rule_id?: string;
      limit?: number;
    } = {},
  ) => ['mentions', 'watchlist-hits', params] as const,
  mentionOccurrences: (params: {
    entity: string;
    type?: string;
    date?: string;
    days?: number;
    station?: string;
    limit?: number;
  }) => ['mentions', 'occurrences', params] as const,

  clipsRoot: ['clips'] as const,
  clips: (
    params: {
      q?: string;
      station?: string;
      tag?: string;
      limit?: number;
      offset?: number;
    } = {},
  ) => ['clips', 'list', params] as const,
  clipDetail: (id: string) => ['clips', 'detail', id] as const,
};

export interface VisibilityPollerDocument {
  readonly hidden: boolean;
  addEventListener: (
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: AddEventListenerOptions,
  ) => void;
}

export interface VisibilityPollerWindow {
  addEventListener: (
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: AddEventListenerOptions,
  ) => void;
}

export interface VisibilityPollerOptions {
  setInterval?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearInterval?: (id: ReturnType<typeof setInterval>) => void;
  document?: VisibilityPollerDocument | null;
  window?: VisibilityPollerWindow | null;
}

/**
 * Runs `fn` on an interval and immediately when the tab becomes visible, regains focus,
 * or comes back online. Pauses while `document.hidden`, coalesces overlapping runs,
 * and cleans up automatically when `signal` aborts or the returned `stop()` is called.
 */
export function createVisibilityPoller(
  fn: () => void | Promise<void>,
  intervalMs: number,
  signal?: AbortSignal,
  opts: VisibilityPollerOptions = {},
): () => void {
  if (signal?.aborted) return () => {};

  const stopAC = new AbortController();
  const combinedSignal = signal ? AbortSignal.any([stopAC.signal, signal]) : stopAC.signal;

  const doc =
    opts.document !== undefined
      ? opts.document
      : typeof document !== 'undefined'
        ? document
        : null;
  const win =
    opts.window !== undefined ? opts.window : typeof window !== 'undefined' ? window : null;
  const setIntervalFn =
    opts.setInterval ??
    (typeof globalThis.setInterval === 'function'
      ? (cb: () => void, ms: number) => globalThis.setInterval(cb, ms)
      : null);
  const clearIntervalFn =
    opts.clearInterval ??
    (typeof globalThis.clearInterval === 'function'
      ? (id: ReturnType<typeof setInterval>) => globalThis.clearInterval(id)
      : null);

  let running = false;
  const run = async () => {
    if (combinedSignal.aborted || doc?.hidden || running) return;
    running = true;
    try {
      await fn();
    } catch {
      // Keep the poller alive if a callback rejects transiently.
    } finally {
      running = false;
    }
  };

  const onWake = () => {
    void run();
  };

  const timer = setIntervalFn ? setIntervalFn(onWake, intervalMs) : null;
  doc?.addEventListener('visibilitychange', onWake, { signal: combinedSignal });
  win?.addEventListener('focus', onWake, { signal: combinedSignal });
  win?.addEventListener('online', onWake, { signal: combinedSignal });

  combinedSignal.addEventListener(
    'abort',
    () => {
      if (timer !== null) {
        clearIntervalFn?.(timer);
      }
    },
    { once: true },
  );

  return () => stopAC.abort();
}
