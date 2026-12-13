interface InFlightQuery<T> {
  controller: AbortController;
  consumers: Set<symbol>;
  promise: Promise<T>;
}

interface QueryEntry {
  data: unknown;
  updatedAt: number;
  inFlight: InFlightQuery<unknown> | null;
}

interface FetchQueryOptions {
  signal: AbortSignal;
  staleTimeMs?: number;
}

export class QueryCache {
  private entries = new Map<string, QueryEntry>();

  fetch<T>(
    key: readonly unknown[],
    queryFn: (signal: AbortSignal) => Promise<T>,
    { signal, staleTimeMs = 15_000 }: FetchQueryOptions,
  ): Promise<T> {
    if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));

    const cacheKey = JSON.stringify(key);
    let entry = this.entries.get(cacheKey);
    if (!entry) {
      entry = { data: undefined, updatedAt: 0, inFlight: null };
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
    options: FetchQueryOptions,
  ): Promise<T> {
    this.invalidate(key);
    return this.fetch(key, queryFn, options);
  }

  invalidate(prefix: readonly unknown[]): void {
    for (const [cacheKey, entry] of this.entries) {
      const key = JSON.parse(cacheKey) as unknown[];
      if (prefix.every((part, index) => JSON.stringify(key[index]) === JSON.stringify(part))) {
        entry.updatedAt = 0;
        if (entry.inFlight) {
          const flight = entry.inFlight;
          entry.inFlight = null;
          flight.controller.abort();
        }
      }
    }
  }

  private startQuery<T>(
    entry: QueryEntry,
    queryFn: (signal: AbortSignal) => Promise<T>,
  ): InFlightQuery<T> {
    const controller = new AbortController();
    const consumers = new Set<symbol>();
    let flight: InFlightQuery<T>;
    const promise = Promise.resolve()
      .then(() => queryFn(controller.signal))
      .then((data) => {
        entry.data = data;
        entry.updatedAt = Date.now();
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
    signal: AbortSignal,
  ): Promise<T> {
    const consumer = Symbol();
    flight.consumers.add(consumer);

    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const release = () => {
        if (settled) return false;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        flight.consumers.delete(consumer);
        return true;
      };
      const onAbort = () => {
        if (!release()) return;
        reject(new DOMException('Aborted', 'AbortError'));
        if (flight.consumers.size === 0 && entry.inFlight === flight) {
          entry.inFlight = null;
          flight.controller.abort();
        }
      };

      signal.addEventListener('abort', onAbort, { once: true });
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
  jobs: ['jobs'] as const,
  jobsList: (filters: { status: string; station: string; limit: number }) =>
    ['jobs', filters] as const,
};
