import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PlaybackSnapshot } from '../src/audio-engine';
import {
  buildListenPath,
  buildListenSearchParams,
  InlineAudioPlayer,
  type InlineAudioPlayerControllerDeps,
  type InlineAudioTrack,
  type InlineDvrControllerDeps,
  InlineDvrPlayer,
} from '../src/lib/inline-audio';
import type { ExternalMediaSessionContext } from '../src/lib/media-session';
import type { PlayerEventMap } from '../src/player-controller';
import { FakeAudioElement } from './helpers/fake-audio';

function createMockController(initialPlaying = false) {
  const bus = new EventTarget();
  let playing = initialPlaying;
  let pauseExternalCalls = 0;
  let releaseCalls = 0;
  let unlockCalls = 0;
  let toggleCalls = 0;
  const notices: string[] = [];
  const mediaSessions: ExternalMediaSessionContext[] = [];
  const openedSearches: string[] = [];
  let openHandler: (search: string) => Promise<void> = async (search) => {
    openedSearches.push(search);
    playing = true;
    emit('playback', { playing: true } as PlaybackSnapshot);
  };

  function emit<K extends keyof PlayerEventMap>(type: K, detail?: PlayerEventMap[K]): void {
    bus.dispatchEvent(new CustomEvent(type, { detail }));
  }

  const on: InlineAudioPlayerControllerDeps['on'] = (type, listener, signal) => {
    bus.addEventListener(
      type,
      (e) => listener((e as CustomEvent).detail),
      signal ? { signal } : undefined,
    );
  };

  const audioDeps: InlineAudioPlayerControllerDeps = {
    on,
    pauseForExternalPlayback: () => {
      pauseExternalCalls += 1;
    },
    syncExternalMediaSession: (ctx) => {
      mediaSessions.push(ctx);
    },
    releaseExternalMediaSession: () => {
      releaseCalls += 1;
    },
    setNotice: (msg) => {
      notices.push(msg);
    },
  };

  const dvrDeps: InlineDvrControllerDeps = {
    on,
    getSnapshot: () => ({ playing }),
    unlockAudio: () => {
      unlockCalls += 1;
    },
    togglePlay: () => {
      toggleCalls += 1;
      playing = !playing;
      emit('playback', { playing } as PlaybackSnapshot);
    },
    openFromRouteSearch: (search) => openHandler(search),
  };

  return {
    audioDeps,
    dvrDeps,
    emit,
    setPlaying: (v: boolean) => {
      playing = v;
    },
    setOpenHandler: (fn: (search: string) => Promise<void>) => {
      openHandler = fn;
    },
    get pauseExternalCalls() {
      return pauseExternalCalls;
    },
    get releaseCalls() {
      return releaseCalls;
    },
    get unlockCalls() {
      return unlockCalls;
    },
    get toggleCalls() {
      return toggleCalls;
    },
    notices,
    mediaSessions,
    openedSearches,
  };
}

describe('buildListenSearchParams and buildListenPath', () => {
  it('computes station, local date, lead-in timestamp, and optional query', () => {
    const ts = Date.parse('2026-12-18T15:00:05.000Z');
    const params = buildListenSearchParams({
      stationId: 'kexp',
      timestampMs: ts,
      timezone: 'UTC',
      leadInMs: 3_000,
      query: 'climate',
    });
    assert.equal(params.get('station'), 'kexp');
    assert.equal(params.get('date'), '2026-12-18');
    assert.equal(params.get('at'), '2026-12-18T15:00:02.000Z');
    assert.equal(params.get('q'), 'climate');

    const path = buildListenPath({
      stationId: 'kexp',
      timestampMs: ts,
      timezone: 'UTC',
      leadInMs: 300,
    });
    assert.equal(path, '/listen?station=kexp&date=2026-12-18&at=2026-12-18T15%3A00%3A04.700Z');
  });
});

describe('InlineAudioPlayer', () => {
  const trackA: InlineAudioTrack = {
    id: 'clip-a',
    src: '/api/clips/clip-a/audio?format=ogg',
    durationSec: 40,
    mediaSession: { title: 'Clip A', artist: 'Station 1', album: 'Saved Clip' },
  };
  const trackB: InlineAudioTrack = {
    id: 'clip-b',
    src: '/api/clips/clip-b/audio?format=ogg',
    durationSec: 25,
    mediaSession: { title: 'Clip B', artist: 'Station 2', album: 'Saved Clip' },
  };

  it('toggles playback, switches tracks, seeks, and coordinates Media Session', () => {
    const audio = new FakeAudioElement();
    const ctrl = createMockController();
    let changes = 0;

    const player = new InlineAudioPlayer({
      audio,
      controller: ctrl.audioDeps,
      onChange: () => {
        changes += 1;
      },
      errorNotice: 'Clip failed',
    });

    assert.equal(audio.preload, 'none');

    player.toggle(trackA);
    assert.equal(ctrl.pauseExternalCalls, 1);
    assert.equal(player.activeId, 'clip-a');
    assert.equal(player.isPlaying('clip-a'), true);
    assert.equal(audio.src, trackA.src);
    assert.equal(ctrl.mediaSessions.at(-1)?.title, 'Clip A');
    assert.equal(ctrl.mediaSessions.at(-1)?.playing, true);
    assert.ok(changes > 0);

    // Seek to 50% of 40s duration.
    audio.duration = 40;
    player.seek(trackA, 0.5);
    assert.equal(audio.currentTime, 20);
    assert.deepEqual(player.progressFor('clip-a', 40), {
      currentSec: 20,
      durationSec: 40,
      pct: 50,
    });

    // Switch directly to track B.
    player.toggle(trackB);
    assert.equal(player.activeId, 'clip-b');
    assert.equal(player.isPlaying('clip-a'), false);
    assert.equal(player.isPlaying('clip-b'), true);
    assert.equal(audio.src, trackB.src);

    // Pause active track.
    player.toggle(trackB);
    assert.equal(player.isPlaying('clip-b'), false);
    assert.equal(ctrl.mediaSessions.at(-1)?.playing, false);

    // Ended releases external media session.
    player.toggle(trackB);
    audio.emitEnded();
    assert.equal(player.isPlaying('clip-b'), false);
    assert.equal(ctrl.releaseCalls, 1);

    player.dispose();
  });

  it('pauses on external-pause without reclaiming Media Session and reports audio errors', () => {
    const audio = new FakeAudioElement();
    const ctrl = createMockController();
    const ac = new AbortController();

    const player = new InlineAudioPlayer({
      audio,
      controller: ctrl.audioDeps,
      onChange: () => {},
      errorNotice: 'Clip unavailable',
    });
    player.connect(ac.signal);

    player.toggle(trackA);
    const sessionsBeforeExternalPause = ctrl.mediaSessions.length;

    ctrl.emit('external-pause');
    assert.equal(player.isPlaying('clip-a'), false);
    assert.equal(ctrl.mediaSessions.length, sessionsBeforeExternalPause);

    audio.emitError(4, 'decode');
    assert.equal(ctrl.releaseCalls, 1);
    assert.deepEqual(ctrl.notices, ['Clip unavailable']);

    // Stopping after clearing media should release only when active media existed.
    player.stop();
    assert.equal(player.activeId, null);
    assert.equal(audio.getAttribute('src'), null);

    ac.abort();
    player.dispose();
  });
});

describe('InlineDvrPlayer', () => {
  it('tracks loading/playing state, pauses active speaker, and ignores stale concurrent loads', async () => {
    const ctrl = createMockController(false);
    const ac = new AbortController();
    const errors: string[] = [];
    let changes = 0;

    const dvr = new InlineDvrPlayer({
      controller: ctrl.dvrDeps,
      onChange: () => {
        changes += 1;
      },
      onError: (msg) => errors.push(msg),
    });
    dvr.connect(ac.signal);

    let resolveFirst!: (val: null) => void;
    const firstPromise = dvr.play(
      'spk-1',
      () =>
        new Promise<null>((resolve) => {
          resolveFirst = resolve;
        }),
    );
    assert.equal(dvr.isLoading('spk-1'), true);
    assert.equal(ctrl.unlockCalls, 1);

    // Second click supersedes the first before it resolves.
    const secondOk = await dvr.play('spk-2', () => ({
      stationId: 'st1',
      timestampMs: Date.parse('2026-12-18T12:00:00Z'),
      timezone: 'UTC',
      leadInMs: 300,
    }));
    assert.equal(secondOk, true);
    assert.equal(dvr.isLoading('spk-2'), false);
    assert.equal(dvr.isPlaying('spk-2'), true);

    // Resolving the stale first load must not clobber spk-2.
    resolveFirst(null);
    const firstOk = await firstPromise;
    assert.equal(firstOk, false);
    assert.equal(dvr.isPlaying('spk-2'), true);

    // Pausing active speaker toggles DVR playback off.
    assert.equal(dvr.pauseIfPlaying('spk-2'), true);
    assert.equal(ctrl.toggleCalls, 1);
    assert.equal(dvr.isPlaying('spk-2'), false);

    // Errors surface to onError.
    ctrl.setOpenHandler(async () => {
      throw new Error('network down');
    });
    const failedOk = await dvr.play('spk-3', () => ({
      stationId: 'st1',
      timestampMs: Date.parse('2026-12-18T12:00:00Z'),
      timezone: 'UTC',
    }));
    assert.equal(failedOk, false);
    assert.deepEqual(errors, ['network down']);
    assert.ok(changes > 0);

    ac.abort();
  });
});
