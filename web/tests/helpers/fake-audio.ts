import type { AudioDvrEngineDeps, AudioElementLike } from '../../src/audio-engine';

export class FakeAudioElement extends EventTarget implements AudioElementLike {
  private _src = '';
  public currentSrc = '';
  public preload: '' | 'none' | 'metadata' | 'auto' = '';
  public paused = true;
  public currentTime = 0;
  public duration = Number.NaN;
  public playbackRate = 1;
  public readyState = 0;
  public error: { readonly code: number; readonly message?: string } | null = null;

  public oggSupport = 'probably';
  public nextPlayError: Error | null = null;
  public loadCalls = 0;
  public playCalls = 0;
  public pauseCalls = 0;
  public loadedUrls: string[] = [];

  public get src(): string {
    return this._src;
  }

  public set src(value: string) {
    this._src = value;
    this.currentSrc = value;
  }

  public getAttribute(name: string): string | null {
    if (name === 'src') {
      return this._src ? this._src : null;
    }
    return null;
  }

  public removeAttribute(name: string): void {
    if (name === 'src') {
      this._src = '';
      this.currentSrc = '';
    }
  }

  public canPlayType(type: string): string {
    return type.includes('ogg') ? this.oggSupport : '';
  }

  public load(): void {
    this.loadCalls += 1;
    this.error = null;
    this.readyState = 0;
    if (this._src) {
      this.loadedUrls.push(this._src);
    }
  }

  public play(): Promise<void> {
    this.playCalls += 1;
    if (this.nextPlayError) {
      const err = this.nextPlayError;
      this.nextPlayError = null;
      return Promise.reject(err);
    }
    this.paused = false;
    this.dispatchEvent(new Event('play'));
    return Promise.resolve();
  }

  public pause(): void {
    this.pauseCalls += 1;
    if (!this.paused) {
      this.paused = true;
      this.dispatchEvent(new Event('pause'));
    }
  }

  public emitLoadedMetadata(duration = 900, readyState = 1): void {
    this.duration = duration;
    this.readyState = readyState;
    this.dispatchEvent(new Event('loadedmetadata'));
  }

  public emitCanPlay(readyState = 4): void {
    this.readyState = readyState;
    this.dispatchEvent(new Event('canplay'));
  }

  public emitPlaying(): void {
    this.paused = false;
    this.dispatchEvent(new Event('playing'));
  }

  public emitWaiting(): void {
    this.dispatchEvent(new Event('waiting'));
  }

  public emitEnded(): void {
    this.paused = true;
    this.dispatchEvent(new Event('ended'));
  }

  public emitError(code: number, message = ''): void {
    this.error = { code, message };
    this.dispatchEvent(new Event('error'));
  }
}

interface ScheduledTimer {
  fn: () => void;
  intervalMs: number | null;
  fireAtMs: number;
}

export class ManualClock {
  public nowMs: number;
  private nextId = 1;
  private timers = new Map<number, ScheduledTimer>();

  constructor(initialMs = Date.parse('2026-12-16T13:00:00Z')) {
    this.nowMs = initialMs;
  }

  public readonly now = (): number => this.nowMs;

  public readonly setTimeout = (fn: () => void, ms: number): number => {
    const id = this.nextId++;
    this.timers.set(id, { fn, intervalMs: null, fireAtMs: this.nowMs + Math.max(0, ms) });
    return id;
  };

  public readonly clearTimeout = (id: number): void => {
    this.timers.delete(id);
  };

  public readonly setInterval = (fn: () => void, ms: number): number => {
    const id = this.nextId++;
    const step = Math.max(1, ms);
    this.timers.set(id, { fn, intervalMs: step, fireAtMs: this.nowMs + step });
    return id;
  };

  public readonly clearInterval = (id: number): void => {
    this.timers.delete(id);
  };

  public advance(ms: number): void {
    const target = this.nowMs + ms;
    while (true) {
      let nextId: number | null = null;
      let nextTime = Number.POSITIVE_INFINITY;
      for (const [id, timer] of this.timers) {
        if (timer.fireAtMs <= target && timer.fireAtMs < nextTime) {
          nextTime = timer.fireAtMs;
          nextId = id;
        }
      }
      if (nextId === null) break;
      const timer = this.timers.get(nextId);
      if (!timer) continue;
      this.nowMs = timer.fireAtMs;
      if (timer.intervalMs == null) {
        this.timers.delete(nextId);
      } else {
        timer.fireAtMs = this.nowMs + timer.intervalMs;
      }
      timer.fn();
    }
    this.nowMs = target;
  }

  public pendingCount(): number {
    return this.timers.size;
  }

  public pendingTimeouts(): number[] {
    const delays: number[] = [];
    for (const timer of this.timers.values()) {
      if (timer.intervalMs == null) {
        delays.push(timer.fireAtMs - this.nowMs);
      }
    }
    return delays.sort((a, b) => a - b);
  }
}

export function createAudioEngineTestHarness(
  opts: { initialNowMs?: number; headFetch?: (url: string) => Promise<{ status: number }> } = {},
): {
  clock: ManualClock;
  elements: FakeAudioElement[];
  deps: AudioDvrEngineDeps;
  getAudioA: () => FakeAudioElement;
  getAudioB: () => FakeAudioElement;
  getLiveAudio: () => FakeAudioElement;
} {
  const clock = new ManualClock(opts.initialNowMs);
  const elements: FakeAudioElement[] = [];
  const deps: AudioDvrEngineDeps = {
    createAudio: () => {
      const el = new FakeAudioElement();
      elements.push(el);
      return el;
    },
    now: clock.now,
    setInterval: clock.setInterval,
    clearInterval: clock.clearInterval,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    headFetch: opts.headFetch ?? (async () => ({ status: 200 })),
  };
  return {
    clock,
    elements,
    deps,
    getAudioA: () => elements[0],
    getAudioB: () => elements[1],
    getLiveAudio: () => elements[2],
  };
}

export async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}
