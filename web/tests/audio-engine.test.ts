import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { TimelineChunk } from '../src/api';
import { AudioDvrEngine, describeMediaError, type PlaybackSnapshot } from '../src/audio-engine';
import { createAudioEngineTestHarness, flushMicrotasks } from './helpers/fake-audio';

function makeChunk(
  id: string,
  startIso: string,
  durationSec = 900,
  overrides: Partial<TimelineChunk> = {},
): TimelineChunk {
  const startMs = Date.parse(startIso);
  const endMs = startMs + durationSec * 1000;
  return {
    id,
    show_id: 'morning',
    show_name: 'Tout un matin',
    started_at_utc: new Date(startMs).toISOString(),
    ended_at_utc: new Date(endMs).toISOString(),
    duration_sec: durationSec,
    size_bytes: 3_600_000,
    is_partial: false,
    audio_url: `/api/chunks/${id}/audio`,
    ...overrides,
  };
}

describe('AudioDvrEngine dual-slot preloading and chunk boundary handoff', () => {
  it('preloads standby slot within 15s of chunk end and hands off seamlessly on ended', () => {
    const h = createAudioEngineTestHarness();
    const engine = new AudioDvrEngine(h.deps);
    engine.startTicker();
    const audioA = h.getAudioA();
    const audioB = h.getAudioB();

    const c0 = makeChunk('c0', '2026-12-16T13:00:00Z', 900);
    const c1 = makeChunk('c1', '2026-12-16T13:15:00Z', 900);
    const c2 = makeChunk('c2', '2026-12-16T13:30:00Z', 900);
    engine.loadChunks([c0, c1, c2], 'UTC');
    engine.setPlaybackRate(1.5);

    engine.seek(Date.parse(c0.started_at_utc) + 10_000, true);
    assert.equal(audioA.src, c0.audio_url);
    assert.equal(audioB.src, '');
    audioA.emitLoadedMetadata(900, 4);
    assert.equal(audioA.paused, false);
    assert.equal(audioA.currentTime, 10);
    assert.equal(audioA.playbackRate, 1.5);

    // 20s remaining -> should NOT preload yet.
    audioA.currentTime = 880;
    h.clock.advance(200);
    assert.equal(audioB.src, '');
    assert.equal(audioB.loadCalls, 0);

    // 14s remaining (<= 15s) -> preloads c1 into standby audioB once.
    audioA.currentTime = 886;
    h.clock.advance(200);
    assert.equal(audioB.src, c1.audio_url);
    assert.equal(audioB.loadCalls, 1);

    // Subsequent ticks must not reload standby again.
    audioA.currentTime = 890;
    h.clock.advance(200);
    assert.equal(audioB.loadCalls, 1);

    // Mark standby ready (HAVE_CURRENT_DATA or higher) and finish chunk 0.
    audioB.emitCanPlay(4);
    const audioBLoadsBeforeSwap = audioB.loadCalls;
    audioA.emitEnded();

    // Seamless swap to audioB without re-loading c1.
    assert.equal(audioA.paused, true);
    assert.equal(audioB.paused, false);
    assert.equal(audioB.currentTime, 0);
    assert.equal(audioB.playbackRate, 1.5);
    assert.equal(audioB.loadCalls, audioBLoadsBeforeSwap);

    const snap1 = engine.getSnapshot();
    assert.equal(snap1.chunkIdx, 1);
    assert.equal(snap1.currentChunk?.id, 'c1');
    assert.equal(snap1.playheadMs, Date.parse(c1.started_at_utc));
    assert.equal(snap1.notice, '');

    // Ping-pong back from audioB -> audioA near end of c1.
    audioB.currentTime = 890;
    h.clock.advance(200);
    assert.equal(audioA.src, c2.audio_url);
    audioA.emitCanPlay(4);
    audioB.emitEnded();

    assert.equal(audioB.paused, true);
    assert.equal(audioA.paused, false);
    assert.equal(engine.getSnapshot().chunkIdx, 2);
    assert.equal(engine.getSnapshot().currentChunk?.id, 'c2');

    // Reaching end of final chunk stops with notice.
    audioA.emitEnded();
    assert.equal(engine.getSnapshot().notice, 'Reached the end of recordings for this date.');

    engine.destroy();
    assert.equal(h.clock.pendingCount(), 0);
  });

  it('falls back to seek() when standby slot is not yet buffered at chunk end', () => {
    const h = createAudioEngineTestHarness();
    const engine = new AudioDvrEngine(h.deps);
    const audioA = h.getAudioA();
    const audioB = h.getAudioB();

    const c0 = makeChunk('c0', '2026-12-16T13:00:00Z', 900);
    const c1 = makeChunk('c1', '2026-12-16T13:15:01Z', 900);
    engine.loadChunks([c0, c1], 'UTC');

    engine.seek(Date.parse(c0.started_at_utc), true);
    audioA.emitLoadedMetadata(900, 4);

    // End chunk 0 without preloading audioB.
    audioA.emitEnded();

    // Active slot stays A and loads c1 via seek().
    assert.equal(audioA.src, c1.audio_url);
    assert.equal(audioB.src, '');
    assert.equal(engine.getSnapshot().chunkIdx, 1);

    audioA.emitLoadedMetadata(900, 4);
    assert.equal(audioA.paused, false);
    assert.equal(audioA.currentTime, 0);
    engine.destroy();
  });
});

describe('AudioDvrEngine gap skipping', () => {
  it('skips off-air gaps when seeking before, between, or past recorded chunks', () => {
    const h = createAudioEngineTestHarness();
    const engine = new AudioDvrEngine(h.deps);
    const audioA = h.getAudioA();

    const c0 = makeChunk('c0', '2026-12-16T13:00:00Z', 900); // 13:00..13:15
    const c1 = makeChunk('c1', '2026-12-16T13:20:00Z', 900); // 13:20..13:35 (5-minute gap)
    engine.loadChunks([c0, c1], 'UTC');

    // Seek into the 13:15..13:20 gap -> jumps to c1 start.
    engine.seek(Date.parse('2026-12-16T13:17:30Z'), false);
    let snap = engine.getSnapshot();
    assert.equal(snap.chunkIdx, 1);
    assert.equal(snap.playheadMs, Date.parse(c1.started_at_utc));
    assert.match(snap.notice, /^Skipped off-air gap to /);
    assert.equal(audioA.src, c1.audio_url);

    // Seek before first chunk -> jumps to c0 start.
    engine.seek(Date.parse('2026-12-16T12:50:00Z'), false);
    snap = engine.getSnapshot();
    assert.equal(snap.chunkIdx, 0);
    assert.equal(snap.playheadMs, Date.parse(c0.started_at_utc));
    assert.match(snap.notice, /^Skipped off-air gap to /);

    // Seek past last chunk -> clamps to 1s before end of c1.
    engine.seek(Date.parse('2026-12-16T14:00:00Z'), false);
    snap = engine.getSnapshot();
    assert.equal(snap.chunkIdx, 1);
    assert.equal(snap.playheadMs, Date.parse(c1.ended_at_utc) - 1000);
    assert.match(snap.notice, /^Skipped off-air gap to /);

    // Seeking directly inside c0 clears gap notice.
    engine.seek(Date.parse('2026-12-16T13:05:00Z'), false);
    snap = engine.getSnapshot();
    assert.equal(snap.chunkIdx, 0);
    assert.equal(snap.playheadMs, Date.parse('2026-12-16T13:05:00Z'));
    assert.equal(snap.notice, '');

    engine.destroy();
  });

  it('announces jumped off-air gap when playing across a >15s gap between chunks', () => {
    const h = createAudioEngineTestHarness();
    const engine = new AudioDvrEngine(h.deps);
    engine.startTicker();
    const audioA = h.getAudioA();
    const audioB = h.getAudioB();

    const c0 = makeChunk('c0', '2026-12-16T13:00:00Z', 900); // ends 13:15:00
    const c1 = makeChunk('c1', '2026-12-16T13:20:00Z', 900); // starts 13:20:00 (5m gap)
    engine.loadChunks([c0, c1], 'UTC');

    engine.seek(Date.parse('2026-12-16T13:14:50Z'), true);
    audioA.emitLoadedMetadata(900, 4);
    audioA.currentTime = 890;
    h.clock.advance(200);
    assert.equal(audioB.src, c1.audio_url);
    audioB.emitCanPlay(4);

    audioA.emitEnded();
    const snap = engine.getSnapshot();
    assert.equal(snap.chunkIdx, 1);
    assert.equal(snap.playheadMs, Date.parse(c1.started_at_utc));
    assert.match(snap.notice, /^Jumped off-air gap to /);
    assert.equal(audioB.paused, false);

    engine.destroy();
  });
});

describe('AudioDvrEngine seek cancellation via AbortController', () => {
  it('cancels prior pending seek listener when rapid seeks overlap', () => {
    const h = createAudioEngineTestHarness();
    const engine = new AudioDvrEngine(h.deps);
    const audioA = h.getAudioA();

    const c0 = makeChunk('c0', '2026-12-16T13:00:00Z', 900);
    const c1 = makeChunk('c1', '2026-12-16T13:15:00Z', 900);
    engine.loadChunks([c0, c1], 'UTC');

    // First seek starts loading c0 at +60s, but metadata has not arrived yet.
    engine.seek(Date.parse(c0.started_at_utc) + 60_000, true);
    assert.equal(audioA.src, c0.audio_url);
    assert.equal(audioA.playCalls, 0);

    // Rapid overlapping seek to c1 at +125s aborts the first seek's AbortController.
    engine.seek(Date.parse(c1.started_at_utc) + 125_000, true);
    assert.equal(audioA.src, c1.audio_url);

    // When loadedmetadata fires, ONLY the second seek applies (offset 125s, single play call).
    audioA.emitLoadedMetadata(900, 4);
    assert.equal(audioA.currentTime, 125);
    assert.equal(audioA.playCalls, 1);
    assert.equal(engine.getSnapshot().chunkIdx, 1);
    assert.equal(engine.getSnapshot().playheadMs, Date.parse(c1.started_at_utc) + 125_000);

    // Same-chunk seek when already loaded skips load() and jumps currentTime directly.
    const loadsBefore = audioA.loadCalls;
    engine.seek(Date.parse(c1.started_at_utc) + 200_000, true);
    assert.equal(audioA.loadCalls, loadsBefore);
    assert.equal(audioA.currentTime, 200);

    engine.destroy();
  });

  it('aborts pending DVR seek when transitioning to live mode or destroying', () => {
    const h = createAudioEngineTestHarness();
    const engine = new AudioDvrEngine(h.deps);
    const audioA = h.getAudioA();

    const c0 = makeChunk('c0', '2026-12-16T13:00:00Z', 900);
    engine.loadChunks([c0], 'UTC');
    engine.seek(Date.parse(c0.started_at_utc) + 45_000, true);

    // Switch to live before c0 metadata arrives -> cancels pending DVR seek.
    engine.startLive('/api/live/ici');
    audioA.emitLoadedMetadata(900, 4);
    assert.equal(audioA.playCalls, 0);
    assert.equal(audioA.paused, true);

    engine.destroy();
  });
});

describe('AudioDvrEngine clip preview stop', () => {
  it('stops playback and updates notice once playhead reaches previewEndMs', () => {
    const h = createAudioEngineTestHarness();
    const engine = new AudioDvrEngine(h.deps);
    engine.startTicker();
    const audioA = h.getAudioA();

    const c0 = makeChunk('c0', '2026-12-16T13:00:00Z', 900);
    engine.loadChunks([c0], 'UTC');

    const startMs = Date.parse(c0.started_at_utc) + 10_000;
    const endMs = Date.parse(c0.started_at_utc) + 25_000;
    engine.previewRange(startMs, endMs);
    audioA.emitLoadedMetadata(900, 4);

    let snap = engine.getSnapshot();
    assert.equal(snap.playing, true);
    assert.equal(snap.previewing, true);
    assert.equal(snap.notice, 'Previewing clip selection…');

    // Mid-preview tick at +20s -> still previewing.
    audioA.currentTime = 20;
    h.clock.advance(200);
    snap = engine.getSnapshot();
    assert.equal(snap.playing, true);
    assert.equal(snap.previewing, true);
    assert.equal(snap.playheadMs, Date.parse(c0.started_at_utc) + 20_000);

    // Reach previewEndMs at +25s -> pauses and clears previewing.
    audioA.currentTime = 25;
    h.clock.advance(200);
    snap = engine.getSnapshot();
    assert.equal(audioA.paused, true);
    assert.equal(snap.playing, false);
    assert.equal(snap.previewing, false);
    assert.equal(snap.notice, 'Clip preview finished.');

    engine.destroy();
  });
});

describe('AudioDvrEngine live mode lifecycle', () => {
  it('transitions connecting -> playing -> waiting -> playing and ticks live clock once per second', () => {
    const h = createAudioEngineTestHarness({
      initialNowMs: Date.parse('2026-12-16T14:00:00.100Z'),
    });
    const engine = new AudioDvrEngine(h.deps);
    engine.startTicker();
    const liveAudio = h.getLiveAudio();

    const snapshots: PlaybackSnapshot[] = [];
    engine.addEventListener('change', (e) => {
      snapshots.push((e as CustomEvent<PlaybackSnapshot>).detail);
    });

    engine.startLive('/api/live/ici', 'Connecting live: ICI…');
    assert.equal(liveAudio.src, `/api/live/ici?t=${h.clock.nowMs}`);
    assert.equal(engine.getSnapshot().mode, 'live');
    assert.equal(engine.getSnapshot().liveState, 'connecting');
    assert.equal(engine.getSnapshot().playing, true);

    liveAudio.emitPlaying();
    assert.equal(engine.getSnapshot().liveState, 'playing');
    assert.equal(engine.getSnapshot().notice, '');

    liveAudio.emitWaiting();
    assert.equal(engine.getSnapshot().liveState, 'connecting');

    liveAudio.emitPlaying();
    assert.equal(engine.getSnapshot().liveState, 'playing');

    // First 200ms tick seeds lastLiveClockTickSec for the current second.
    h.clock.advance(200);
    const countAfterInitialTick = snapshots.length;

    // Subsequent ticks within the same second do not emit duplicate changes.
    h.clock.advance(400);
    assert.equal(snapshots.length, countAfterInitialTick);

    // Crossing the next second boundary emits one live clock change.
    h.clock.advance(400);
    assert.equal(snapshots.length, countAfterInitialTick + 1);
    assert.equal(engine.getSnapshot().playheadMs, h.clock.nowMs);

    engine.destroy();
  });

  it('falls back to idle with notice when live play() rejects with NotAllowedError', async () => {
    const h = createAudioEngineTestHarness();
    const engine = new AudioDvrEngine(h.deps);
    const liveAudio = h.getLiveAudio();

    liveAudio.nextPlayError = new DOMException('Autoplay prevented', 'NotAllowedError');
    engine.startLive('/api/live/ici', 'Connecting live…');
    await flushMicrotasks();

    const snap = engine.getSnapshot();
    assert.equal(snap.mode, 'live');
    assert.equal(snap.liveState, 'idle');
    assert.equal(snap.playing, false);
    assert.equal(snap.notice, 'Click Play to start live radio audio.');

    // togglePlay() while idle retries live connection.
    engine.togglePlay();
    assert.equal(engine.getSnapshot().liveState, 'connecting');
    assert.equal(engine.getSnapshot().notice, 'Connecting to live stream…');

    engine.destroy();
  });

  it('schedules exponential reconnects (2s, 4s, 8s), resets backoff on playing, and stops after 3 drops', () => {
    const h = createAudioEngineTestHarness();
    const engine = new AudioDvrEngine(h.deps);
    const liveAudio = h.getLiveAudio();

    engine.startLive('/api/live/ici');
    liveAudio.emitPlaying();

    // Drop #1 -> 2000ms delay.
    liveAudio.emitError(2);
    assert.equal(engine.getSnapshot().liveState, 'reconnecting');
    assert.equal(engine.getSnapshot().notice, 'Reconnecting live stream (1/3)…');
    assert.deepEqual(h.clock.pendingTimeouts(), [2000]);

    const loadsBefore1 = liveAudio.loadCalls;
    h.clock.advance(1999);
    assert.equal(liveAudio.loadCalls, loadsBefore1);
    h.clock.advance(1);
    assert.ok(liveAudio.loadCalls > loadsBefore1);

    // Drop #2 -> 4000ms delay.
    liveAudio.emitEnded();
    assert.equal(engine.getSnapshot().notice, 'Reconnecting live stream (2/3)…');
    assert.deepEqual(h.clock.pendingTimeouts(), [4000]);
    h.clock.advance(4000);

    // Reconnect succeeds -> backoff resets to 0 and notice clears.
    liveAudio.emitPlaying();
    assert.equal(engine.getSnapshot().liveState, 'playing');
    assert.equal(engine.getSnapshot().notice, '');

    // Next 3 consecutive drops exhaust retries: 2s -> 4s -> 8s -> error.
    liveAudio.emitError(2);
    assert.equal(engine.getSnapshot().notice, 'Reconnecting live stream (1/3)…');
    assert.deepEqual(h.clock.pendingTimeouts(), [2000]);
    h.clock.advance(2000);

    liveAudio.emitError(2);
    assert.equal(engine.getSnapshot().notice, 'Reconnecting live stream (2/3)…');
    assert.deepEqual(h.clock.pendingTimeouts(), [4000]);
    h.clock.advance(4000);

    liveAudio.emitError(2);
    assert.equal(engine.getSnapshot().notice, 'Reconnecting live stream (3/3)…');
    assert.deepEqual(h.clock.pendingTimeouts(), [8000]);
    h.clock.advance(8000);

    // 4th failure after 3 attempts -> terminal error state, no more reconnect timers.
    liveAudio.emitError(2);
    const errSnap = engine.getSnapshot();
    assert.equal(errSnap.liveState, 'error');
    assert.equal(errSnap.playing, false);
    assert.equal(errSnap.notice, 'Live stream disconnected — click Play to reconnect.');
    assert.deepEqual(h.clock.pendingTimeouts(), []);

    engine.destroy();
  });

  it('stopLive() cancels pending reconnect timers and returns cleanly to DVR mode', () => {
    const h = createAudioEngineTestHarness();
    const engine = new AudioDvrEngine(h.deps);
    const liveAudio = h.getLiveAudio();

    const c0 = makeChunk('c0', '2026-12-16T13:00:00Z', 900);
    engine.loadChunks([c0], 'UTC');
    engine.startLive('/api/live/ici');
    liveAudio.emitError(2);
    assert.deepEqual(h.clock.pendingTimeouts(), [2000]);

    engine.stopLive(true);
    assert.deepEqual(h.clock.pendingTimeouts(), []);
    assert.equal(liveAudio.getAttribute('src'), null);
    assert.equal(liveAudio.paused, true);

    const snap = engine.getSnapshot();
    assert.equal(snap.mode, 'dvr');
    assert.equal(snap.liveState, 'idle');
    assert.equal(snap.playing, false);

    // Advancing past the cancelled reconnect window must not restart live audio.
    const loadsAfterStop = liveAudio.loadCalls;
    h.clock.advance(10_000);
    assert.equal(liveAudio.loadCalls, loadsAfterStop);
    assert.equal(engine.getSnapshot().mode, 'dvr');

    engine.destroy();
  });
});

describe('describeMediaError and slot error handling', () => {
  it('classifies HTTP 404, 5xx, unsupported codec, decode, network, and aborted errors', () => {
    assert.equal(describeMediaError(1, true), null);
    assert.equal(describeMediaError(4, true, 404), 'Chunk file missing on server (404).');
    assert.equal(describeMediaError(4, true, 500), 'Server error loading audio (500).');
    assert.equal(describeMediaError(4, true, 503), 'Server error loading audio (503).');
    assert.equal(describeMediaError(4, false), 'Audio playback unsupported in this browser.');
    assert.equal(describeMediaError(4, true, 200), 'Audio playback unsupported in this browser.');
    assert.equal(describeMediaError(2, true), 'Network error loading audio — check connection.');
    assert.equal(describeMediaError(3, true), 'Audio decode error — try skipping forward.');
    assert.equal(describeMediaError(undefined, true), 'Chunk unavailable — skip forward.');
  });

  it('probes HEAD on MEDIA_ERR_SRC_NOT_SUPPORTED when Ogg Opus is supported and ignores stale probes', async () => {
    let headStatus = 404;
    let shouldRejectHead = false;
    const headCalls: string[] = [];

    const h = createAudioEngineTestHarness({
      headFetch: async (url) => {
        headCalls.push(url);
        if (shouldRejectHead) throw new Error('offline');
        return { status: headStatus };
      },
    });
    const engine = new AudioDvrEngine(h.deps);
    const audioA = h.getAudioA();
    const audioB = h.getAudioB();

    const c0 = makeChunk('c0', '2026-12-16T13:00:00Z', 900);
    const c1 = makeChunk('c1', '2026-12-16T13:15:00Z', 900);
    engine.loadChunks([c0, c1], 'UTC');
    engine.seek(Date.parse(c0.started_at_utc), false);

    // 404 HEAD response -> missing chunk notice.
    const origWarn = console.warn;
    console.warn = () => {};
    try {
      audioA.emitError(4, 'Format error');
      await flushMicrotasks();
      assert.deepEqual(headCalls, [c0.audio_url]);
      assert.equal(engine.getSnapshot().notice, 'Chunk file missing on server (404).');

      // 502 HEAD response -> server error notice.
      headStatus = 502;
      audioA.emitError(4);
      await flushMicrotasks();
      assert.equal(engine.getSnapshot().notice, 'Server error loading audio (502).');

      // HEAD fetch network failure -> network error notice.
      shouldRejectHead = true;
      audioA.emitError(4);
      await flushMicrotasks();
      assert.equal(engine.getSnapshot().notice, 'Network error loading audio — check connection.');

      // Decode error -> no HEAD probe, immediate decode notice.
      shouldRejectHead = false;
      const headCountBeforeDecode = headCalls.length;
      audioA.emitError(3);
      assert.equal(headCalls.length, headCountBeforeDecode);
      assert.equal(engine.getSnapshot().notice, 'Audio decode error — try skipping forward.');

      // Unsupported codec -> no HEAD probe, immediate unsupported notice.
      audioA.oggSupport = '';
      audioA.emitError(4);
      assert.equal(headCalls.length, headCountBeforeDecode);
      assert.equal(engine.getSnapshot().notice, 'Audio playback unsupported in this browser.');

      // Stale HEAD probe that resolves after seeking to a different chunk must be ignored.
      const deferred = {
        resolve: (_res: { status: number }): void => {},
      };
      const staleHarness = createAudioEngineTestHarness({
        headFetch: () =>
          new Promise<{ status: number }>((resolve) => {
            deferred.resolve = resolve;
          }),
      });
      const staleEngine = new AudioDvrEngine(staleHarness.deps);
      const staleAudioA = staleHarness.getAudioA();
      staleEngine.loadChunks([c0, c1], 'UTC');
      staleEngine.seek(Date.parse(c0.started_at_utc), false);
      staleAudioA.emitError(4);
      staleEngine.seek(Date.parse(c1.started_at_utc) + 5_000, false);
      staleEngine.setNotice('current-chunk-ok');
      deferred.resolve({ status: 404 });
      await flushMicrotasks();
      assert.equal(staleEngine.getSnapshot().notice, 'current-chunk-ok');
      staleEngine.destroy();

      // Inactive standby slot error must be ignored.
      engine.setNotice('keep-me');
      audioB.emitError(2);
      assert.equal(engine.getSnapshot().notice, 'keep-me');

      // MEDIA_ERR_ABORTED (1) must be ignored.
      audioA.emitError(1);
      assert.equal(engine.getSnapshot().notice, 'keep-me');
    } finally {
      console.warn = origWarn;
    }

    engine.destroy();
  });
});
