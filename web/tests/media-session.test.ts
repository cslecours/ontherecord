import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PlaybackSnapshot } from '../src/audio-engine';
import { buildMediaMetadataDescriptor, MediaSessionBridge } from '../src/lib/media-session';

function makeSnapshot(overrides: Partial<PlaybackSnapshot> = {}): PlaybackSnapshot {
  return {
    mode: 'dvr',
    liveState: 'idle',
    playing: true,
    previewing: false,
    playheadMs: Date.parse('2026-12-16T13:15:30Z'),
    chunkIdx: 0,
    currentChunk: {
      id: 'c1',
      show_id: 'morning',
      show_name: 'Tout un matin',
      started_at_utc: '2026-12-16T13:00:00Z',
      ended_at_utc: '2026-12-16T13:15:00Z',
      duration_sec: 900,
      size_bytes: 3600000,
      is_partial: false,
      transcript_status: 'done',
    },
    playbackRate: 1,
    notice: '',
    ...overrides,
  };
}

describe('buildMediaMetadataDescriptor', () => {
  it('builds DVR metadata with show title, station + active speaker, and date album', () => {
    const meta = buildMediaMetadataDescriptor({
      snapshot: makeSnapshot(),
      stationName: 'ICI Première',
      selectedDate: '2026-12-16',
      activeSpeakerName: 'Patrick Masbourian',
    });
    assert.equal(meta.title, 'Tout un matin');
    assert.equal(meta.artist, 'ICI Première · Patrick Masbourian');
    assert.equal(meta.album, 'ontherecord · 2026-12-16');
    assert.equal(meta.artwork.length, 2);
  });

  it('builds Live metadata with LIVE prefix and omits DVR speaker', () => {
    const meta = buildMediaMetadataDescriptor({
      snapshot: makeSnapshot({ mode: 'live', currentChunk: null }),
      stationName: '98.5 FM',
      liveShowName: 'Lagacé le matin',
      selectedDate: '2026-12-16',
      activeSpeakerName: 'Should Be Ignored',
    });
    assert.equal(meta.title, 'LIVE · Lagacé le matin');
    assert.equal(meta.artist, '98.5 FM');
    assert.equal(meta.album, 'ontherecord · Live');
  });

  it('falls back gracefully to station name when show is unscheduled', () => {
    const meta = buildMediaMetadataDescriptor({
      snapshot: makeSnapshot({ currentChunk: null }),
      stationName: 'QUB Radio',
    });
    assert.equal(meta.title, 'QUB Radio');
    assert.equal(meta.artist, 'QUB Radio');
    assert.equal(meta.album, 'ontherecord');
  });
});

describe('MediaSessionBridge', () => {
  function installMockMediaSession() {
    const handlers = new Map<string, MediaSessionActionHandler | null>();
    const positionCalls: Array<MediaPositionState | undefined> = [];
    const mockMS = {
      metadata: null as unknown,
      playbackState: 'none' as MediaSessionPlaybackState,
      setActionHandler(action: MediaSessionAction, handler: MediaSessionActionHandler | null) {
        handlers.set(action, handler);
      },
      setPositionState(state?: MediaPositionState) {
        positionCalls.push(state);
      },
    };
    class MockMediaMetadata {
      public title: string;
      public artist: string;
      public album: string;
      public artwork: MediaImage[];
      constructor(init: MediaMetadataInit) {
        this.title = init.title || '';
        this.artist = init.artist || '';
        this.album = init.album || '';
        this.artwork = init.artwork || [];
      }
    }
    const origNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const origMetaDesc = Object.getOwnPropertyDescriptor(globalThis, 'MediaMetadata');
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { mediaSession: mockMS },
    });
    Object.defineProperty(globalThis, 'MediaMetadata', {
      configurable: true,
      value: MockMediaMetadata,
    });
    return {
      mockMS,
      handlers,
      positionCalls,
      restore() {
        if (origNavDesc) Object.defineProperty(globalThis, 'navigator', origNavDesc);
        else delete (globalThis as Record<string, unknown>).navigator;
        if (origMetaDesc) Object.defineProperty(globalThis, 'MediaMetadata', origMetaDesc);
        else delete (globalThis as Record<string, unknown>).MediaMetadata;
      },
    };
  }

  it('binds explicit ±15s seeks and seekto handlers', () => {
    const env = installMockMediaSession();
    try {
      const bridge = new MediaSessionBridge();
      const log: string[] = [];
      bridge.bindHandlers({
        onPlay: () => log.push('play'),
        onPause: () => log.push('pause'),
        onSeekBackward: (s) => log.push(`back:${s}`),
        onSeekForward: (s) => log.push(`fwd:${s}`),
        onSeekTo: (t) => log.push(`seekto:${t}`),
        onPreviousTrack: () => log.push('prev'),
        onNextTrack: () => log.push('next'),
      });

      // Browser-default 10s seekOffset should not override explicit ±15s skip.
      env.handlers.get('seekbackward')?.({ action: 'seekbackward', seekOffset: 10 });
      env.handlers.get('seekforward')?.({ action: 'seekforward', seekOffset: 10 });
      env.handlers.get('seekto')?.({ action: 'seekto', seekTime: 123.5 });
      env.handlers.get('previoustrack')?.({ action: 'previoustrack' });
      env.handlers.get('nexttrack')?.({ action: 'nexttrack' });

      assert.deepEqual(log, ['back:15', 'fwd:15', 'seekto:123.5', 'prev', 'next']);
    } finally {
      env.restore();
    }
  });

  it('throttles steady playback setPositionState calls and updates on seek/pause/live', () => {
    const env = installMockMediaSession();
    try {
      const bridge = new MediaSessionBridge();
      const baseStart = Date.parse('2026-12-16T13:00:00Z');

      // Initial sync sets position state.
      bridge.sync(
        { snapshot: makeSnapshot({ playheadMs: baseStart + 10_000 }), stationName: 'ICI' },
        1000,
      );
      assert.equal(env.positionCalls.length, 1);
      assert.equal(env.mockMS.playbackState, 'playing');

      // Normal 200ms tick advancing by 200ms should NOT spam setPositionState.
      bridge.sync(
        { snapshot: makeSnapshot({ playheadMs: baseStart + 10_200 }), stationName: 'ICI' },
        1200,
      );
      assert.equal(env.positionCalls.length, 1);

      // Explicit seek (>1.5s jump) updates immediately.
      bridge.sync(
        { snapshot: makeSnapshot({ playheadMs: baseStart + 45_000 }), stationName: 'ICI' },
        1400,
      );
      assert.equal(env.positionCalls.length, 2);
      assert.equal(env.positionCalls[1]?.position, 45);

      // Pause updates playbackState and positionState.
      bridge.sync(
        {
          snapshot: makeSnapshot({ playheadMs: baseStart + 45_000, playing: false }),
          stationName: 'ICI',
        },
        1600,
      );
      assert.equal(env.positionCalls.length, 3);
      assert.equal(env.mockMS.playbackState, 'paused');

      // Switching to live clears positionState once and doesn't repeat on subsequent ticks.
      bridge.sync(
        { snapshot: makeSnapshot({ mode: 'live', currentChunk: null }), stationName: 'ICI' },
        2000,
      );
      bridge.sync(
        { snapshot: makeSnapshot({ mode: 'live', currentChunk: null }), stationName: 'ICI' },
        3000,
      );
      assert.equal(env.positionCalls.length, 4);
      assert.equal(env.positionCalls[3], undefined);
    } finally {
      env.restore();
    }
  });

  it('clears DVR seek/skip handlers in live mode and restores them in DVR mode', () => {
    const env = installMockMediaSession();
    try {
      const bridge = new MediaSessionBridge();
      const log: string[] = [];
      bridge.bindHandlers({
        onPlay: () => log.push('play'),
        onPause: () => log.push('pause'),
        onSeekBackward: (s) => log.push(`back:${s}`),
        onSeekForward: (s) => log.push(`fwd:${s}`),
        onSeekTo: (t) => log.push(`seekto:${t}`),
        onPreviousTrack: () => log.push('prev'),
        onNextTrack: () => log.push('next'),
      });

      assert.ok(env.handlers.get('seekbackward'));
      assert.ok(env.handlers.get('nexttrack'));

      bridge.sync(
        { snapshot: makeSnapshot({ mode: 'live', currentChunk: null }), stationName: 'ICI' },
        1000,
      );
      assert.equal(env.handlers.get('seekbackward'), null);
      assert.equal(env.handlers.get('seekforward'), null);
      assert.equal(env.handlers.get('seekto'), null);
      assert.equal(env.handlers.get('previoustrack'), null);
      assert.equal(env.handlers.get('nexttrack'), null);
      assert.ok(env.handlers.get('play'));
      assert.ok(env.handlers.get('pause'));

      bridge.sync({ snapshot: makeSnapshot({ mode: 'dvr' }), stationName: 'ICI' }, 2000);
      assert.ok(env.handlers.get('seekbackward'));
      assert.ok(env.handlers.get('seekforward'));
      assert.ok(env.handlers.get('seekto'));
      assert.ok(env.handlers.get('previoustrack'));
      assert.ok(env.handlers.get('nexttrack'));
    } finally {
      env.restore();
    }
  });

  it('transfers Media Session ownership to external clip playback and restores DVR on release', () => {
    const env = installMockMediaSession();
    try {
      const bridge = new MediaSessionBridge();
      const log: string[] = [];
      bridge.bindHandlers({
        onPlay: () => log.push('dvr:play'),
        onPause: () => log.push('dvr:pause'),
        onSeekBackward: () => log.push('dvr:back'),
        onSeekForward: () => log.push('dvr:fwd'),
        onSeekTo: () => log.push('dvr:seekto'),
        onPreviousTrack: () => log.push('dvr:prev'),
        onNextTrack: () => log.push('dvr:next'),
      });

      bridge.sync({ snapshot: makeSnapshot({ playing: false }), stationName: 'ICI' }, 1000);
      assert.equal((env.mockMS.metadata as MediaMetadata | null)?.title, 'Tout un matin');

      bridge.syncExternal(
        {
          title: 'Budget Quote',
          artist: 'ICI · Tout un matin',
          playing: true,
          durationSec: 42,
          positionSec: 12,
          onPlay: () => log.push('clip:play'),
          onPause: () => log.push('clip:pause'),
          onSeekTo: (t) => log.push(`clip:seekto:${t}`),
        },
        1500,
      );
      assert.equal((env.mockMS.metadata as MediaMetadata | null)?.title, 'Budget Quote');
      assert.equal(env.mockMS.playbackState, 'playing');
      assert.equal(env.handlers.get('previoustrack'), null);

      // Background DVR sync ticks must not clobber external clip metadata while active.
      bridge.sync({ snapshot: makeSnapshot({ playing: false }), stationName: 'ICI' }, 2000);
      assert.equal((env.mockMS.metadata as MediaMetadata | null)?.title, 'Budget Quote');

      env.handlers.get('pause')?.({ action: 'pause' });
      env.handlers.get('seekto')?.({ action: 'seekto', seekTime: 25 });
      assert.deepEqual(log, ['clip:pause', 'clip:seekto:25']);

      // Releasing external restores DVR metadata & controls on next sync.
      bridge.releaseExternal();
      bridge.sync({ snapshot: makeSnapshot({ playing: true }), stationName: 'ICI' }, 3000);
      assert.equal((env.mockMS.metadata as MediaMetadata | null)?.title, 'Tout un matin');
      assert.ok(env.handlers.get('previoustrack'));
      env.handlers.get('pause')?.({ action: 'pause' });
      assert.deepEqual(log, ['clip:pause', 'clip:seekto:25', 'dvr:pause']);
    } finally {
      env.restore();
    }
  });
});
