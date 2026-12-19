import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ShowEpisode, ShowStationRow, ShowSummary } from '../src/api/types';
import {
  episodeKey,
  findPlayingEpisodeKey,
  formatSchedule,
  hashTone,
  listenEpisodePath,
  parseShowsPath,
  pickFeaturedShow,
  showMonogram,
  showPath,
} from '../src/components/shows/shows-helpers';

function makeShow(overrides: Partial<ShowSummary> = {}): ShowSummary {
  return {
    station_id: 's1',
    station_name: 'Radio One',
    show_key: 'morning-show',
    show_name: 'Morning Show',
    is_live: false,
    episode_count: 5,
    total_duration_sec: 3600,
    total_chunks: 12,
    transcribed_chunks: 12,
    ...overrides,
  };
}

function makeEpisode(overrides: Partial<ShowEpisode> = {}): ShowEpisode {
  return {
    station_id: 's1',
    station_name: 'Radio One',
    show_key: 'morning-show',
    show_name: 'Morning Show',
    episode_number: 1,
    date: '2026-12-18',
    started_at_utc: '2026-12-18T12:00:00Z',
    ended_at_utc: '2026-12-18T13:00:00Z',
    duration_sec: 3600,
    chunk_count: 6,
    transcribed_chunks: 6,
    transcript_status: 'done',
    size_bytes: 1024,
    ...overrides,
  };
}

describe('hashTone and showMonogram', () => {
  it('maps seeds deterministically into 1..6', () => {
    for (const seed of ['a', 's1:morning', 's2:evening-news', '']) {
      const tone = hashTone(seed);
      assert.ok(tone >= 1 && tone <= 6);
      assert.equal(hashTone(seed), tone);
    }
  });

  it('skips common French/English articles when deriving monograms', () => {
    assert.equal(showMonogram('Le Journal du Matin'), 'JM');
    assert.equal(showMonogram('The World of Jazz'), 'WJ');
    assert.equal(showMonogram('Chroniques'), 'CH');
    assert.equal(showMonogram('Le'), 'LE');
    assert.equal(showMonogram(''), 'TV');
  });
});

describe('formatSchedule', () => {
  it('formats daily, weekday, weekend, and custom day schedules', () => {
    assert.equal(
      formatSchedule({
        schedule_days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
        schedule_start: '06:00',
        schedule_end: '09:00',
      }),
      'Daily · 06:00–09:00',
    );
    assert.equal(
      formatSchedule({
        schedule_days: ['mon', 'tue', 'wed', 'thu', 'fri'],
        schedule_start: '07:00',
        schedule_end: '10:00',
      }),
      'Mon–Fri · 07:00–10:00',
    );
    assert.equal(
      formatSchedule({
        schedule_days: ['sat', 'sun'],
        schedule_start: '08:00',
        schedule_end: '11:00',
      }),
      'Weekends · 08:00–11:00',
    );
    assert.equal(
      formatSchedule({
        schedule_days: ['tue', 'thu'],
      }),
      'Tue, Thu',
    );
    assert.equal(formatSchedule({}), 'On-demand archive');
  });
});

describe('shows routing helpers', () => {
  it('round-trips encoded show paths including slashes in show keys', () => {
    const path = showPath('radio 1', 'morning/edition');
    assert.equal(path, '/shows/radio%201/morning%2Fedition');
    assert.deepEqual(parseShowsPath(`${path}/`), {
      stationId: 'radio 1',
      showKey: 'morning/edition',
    });
    assert.equal(parseShowsPath('/shows'), null);
    assert.equal(parseShowsPath('/shows/radio-1'), null);
    assert.equal(parseShowsPath('/listen'), null);
  });

  it('builds listen deep-link paths for episodes', () => {
    const ep = makeEpisode();
    assert.equal(
      listenEpisodePath(ep),
      '/listen?station=s1&date=2026-12-18&at=2026-12-18T12%3A00%3A00Z',
    );
  });
});

describe('pickFeaturedShow', () => {
  it('returns null when no shows exist', () => {
    assert.equal(pickFeaturedShow([]), null);
  });

  it('prefers a currently live show over newer archived shows', () => {
    const liveShow = makeShow({
      show_key: 'live',
      is_live: true,
      latest_episode_at_utc: '2026-12-17T10:00:00Z',
    });
    const newerArchived = makeShow({
      show_key: 'archived',
      is_live: false,
      latest_episode_at_utc: '2026-12-18T15:00:00Z',
    });
    const stations: ShowStationRow[] = [
      { id: 's1', name: 'Radio One', status: 'recording', shows: [newerArchived, liveShow] },
    ];
    assert.equal(pickFeaturedShow(stations)?.show_key, 'live');
  });

  it('picks the show with the most recent episode when none are live', () => {
    const older = makeShow({
      show_key: 'older',
      latest_episode_at_utc: '2026-12-17T10:00:00Z',
    });
    const newer = makeShow({
      show_key: 'newer',
      latest_episode_at_utc: '2026-12-18T15:00:00Z',
    });
    const stations: ShowStationRow[] = [
      { id: 's1', name: 'Radio One', status: 'recording', shows: [older, newer] },
    ];
    assert.equal(pickFeaturedShow(stations)?.show_key, 'newer');
  });
});

describe('findPlayingEpisodeKey', () => {
  const ep = makeEpisode();

  it('matches playing DVR episode within 2s tolerance', () => {
    const startMs = Date.parse(ep.started_at_utc);
    assert.equal(
      findPlayingEpisodeKey([ep], 's1', {
        playing: true,
        mode: 'dvr',
        playheadMs: startMs - 1500,
      }),
      episodeKey(ep),
    );
  });

  it('returns empty string when paused, live, or different station', () => {
    const midMs = Date.parse('2026-12-18T12:30:00Z');
    assert.equal(
      findPlayingEpisodeKey([ep], 's1', { playing: false, mode: 'dvr', playheadMs: midMs }),
      '',
    );
    assert.equal(
      findPlayingEpisodeKey([ep], 's1', { playing: true, mode: 'live', playheadMs: midMs }),
      '',
    );
    assert.equal(
      findPlayingEpisodeKey([ep], 's2', { playing: true, mode: 'dvr', playheadMs: midMs }),
      '',
    );
  });
});
