import type {
  AudioChunkRow,
  ClipsListResponse,
  ConsolidateClusterPreview,
  ConsolidateSpeakersRequest,
  ConsolidateSpeakersResponse,
  EntitySummary,
  JobsResponse,
  MentionsResponse,
  RelatedResponse,
  SavedClip,
  SearchAlias,
  SearchHit,
  SearchMode,
  SettingsPayload,
  ShowDetailResponse,
  ShowEpisode,
  ShowSummary,
  ShowsCatalogResponse,
  Speaker,
  SpeakerDetail,
  SpeakerDuplicatePair,
  SpeakerStatsResponse,
  StationConfig,
  StatusResponse,
  StoriesResponse,
  TimelineResponse,
  TranscriptEntity,
  TranscriptResponse,
  WatchlistHit,
  WatchlistRule,
} from '../src/api/types';

export interface MockRequest {
  method: string;
  url: string;
  body?: string;
}

export interface MockResponse {
  status: number;
  contentType: string;
  body: string | Uint8Array;
  headers?: Record<string, string>;
}

export interface MockApiState {
  status: StatusResponse;
  timeline: TimelineResponse;
  transcript: TranscriptResponse;
  chunks: AudioChunkRow[];
  showsCatalog: ShowsCatalogResponse;
  clips: SavedClip[];
  entities: EntitySummary[];
  occurrences: TranscriptEntity[];
  watchlistHits: WatchlistHit[];
  stories: StoriesResponse;
  jobs: JobsResponse;
  speakers: Speaker[];
  speakerDetails: Record<string, SpeakerDetail>;
  duplicates: SpeakerDuplicatePair[];
  settings: SettingsPayload;
  savedWatchlistPayloads: WatchlistRule[][];
  savedAliasesPayloads: SearchAlias[][];
  mergedCalls: Array<{ sourceId: string; targetId: string }>;
  consolidateCalls: ConsolidateSpeakersRequest[];
  deletedIds: string[];
  renamedCalls: Array<{ id: string; display_name: string }>;
}

/** Generates a tiny valid silent WAV (16-bit mono PCM, 8 kHz) for mock audio playback. */
function makeSilentWav(durationSec = 2): Uint8Array {
  const sampleRate = 8000;
  const numSamples = sampleRate * durationSec;
  const dataSize = numSamples * 2;
  const buf = new Uint8Array(44 + dataSize);
  const view = new DataView(buf.buffer);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) buf[offset + i] = s.charCodeAt(i);
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);
  return buf;
}

const SILENT_WAV = makeSilentWav(2);

export function createDefaultMockState(): MockApiState {
  const speakerA: Speaker = {
    id: 'spk-1',
    seq_num: 1,
    display_name: 'Alice Martin',
    label: 'Alice Martin',
    notes: 'Morning show host',
    linked_entity_norm: 'alice martin',
    verified: true,
    sample_count: 14,
    chunk_count: 6,
    total_speech_sec: 420,
    top_shows: ['Morning Briefing'],
    stations: ['st1'],
    first_seen_at_utc: '2026-06-14T08:00:00Z',
    last_seen_at_utc: '2026-06-15T10:15:00Z',
  };

  const speakerB: Speaker = {
    id: 'spk-2',
    seq_num: 2,
    display_name: '',
    label: 'Speaker #2',
    notes: 'Possibly Alice on phone line',
    verified: false,
    sample_count: 5,
    chunk_count: 2,
    total_speech_sec: 145,
    top_shows: ['Morning Briefing'],
    stations: ['st1'],
    first_seen_at_utc: '2026-06-15T09:00:00Z',
    last_seen_at_utc: '2026-06-15T09:30:00Z',
  };

  const speakerC: Speaker = {
    id: 'spk-3',
    seq_num: 3,
    display_name: 'Bob Chen',
    label: 'Bob Chen',
    notes: 'City Hall reporter',
    verified: true,
    sample_count: 9,
    chunk_count: 4,
    total_speech_sec: 280,
    top_shows: ['City Desk'],
    stations: ['st1'],
    first_seen_at_utc: '2026-06-13T12:00:00Z',
    last_seen_at_utc: '2026-06-15T11:00:00Z',
  };

  const speakerD: Speaker = {
    id: 'spk-4',
    seq_num: 4,
    display_name: '',
    label: 'Speaker #4',
    verified: false,
    sample_count: 3,
    chunk_count: 1,
    total_speech_sec: 90,
    top_shows: ['City Desk'],
    stations: ['st1'],
    first_seen_at_utc: '2026-06-15T11:05:00Z',
    last_seen_at_utc: '2026-06-15T11:10:00Z',
  };

  const makeDetail = (
    sp: Speaker,
    quote: string,
    similar: SpeakerDetail['similar'] = [],
  ): SpeakerDetail => ({
    speaker: sp,
    similar,
    recent_segments: [
      {
        id: sp.seq_num * 100 + 1,
        chunk_id: 'chk-1',
        station_id: 'st1',
        show_id: 'show-1',
        show_name: 'Morning Briefing',
        started_at_utc: '2026-06-15T09:01:00Z',
        ended_at_utc: '2026-06-15T09:01:08Z',
        text: quote,
        speaker_id: sp.id,
        speaker_name: sp.label,
        speaker_confidence: 0.92,
      },
    ],
    show_breakdown: [
      {
        station_id: 'st1',
        show_id: 'show-1',
        show_name: 'Morning Briefing',
        speech_sec: sp.total_speech_sec,
        segment_count: sp.sample_count,
      },
    ],
  });

  const status: StatusResponse = {
    Timezone: 'UTC',
    NowLocal: '2026-06-15 12:00:00 UTC',
    Stats: {
      total_bytes: 128_000_000,
      active_chunks: 48,
      deleted_chunks: 0,
      oldest_chunk_utc: '2026-06-14T00:00:00Z',
      newest_chunk_utc: '2026-06-15T11:45:00Z',
      bytes_last_24h: 16_000_000,
    },
    Transcription: {
      pending: 0,
      processing: 0,
      done: 48,
      failed: 0,
      segments: 512,
      done_audio_sec: 43_200,
      avg_speed_rt: 18.4,
      chunks_last_hour: 4,
    },
    Embeddings: {
      enabled: true,
      vector_ready: true,
      model: 'bge-m3',
      embedded_chunks: 48,
      pending_chunks: 0,
      total_windows: 240,
    },
    Speakers: {
      enabled: true,
      stats: {
        vector_ready: true,
        total_speakers: 4,
        named_speakers: 2,
        unnamed_speakers: 2,
        diarized_chunks: 48,
        pending_chunks: 0,
        eligible_chunks: 48,
        failed_chunks: 0,
      },
    },
    WorkersOnline: 1,
    WorkersTotal: 1,
    QuotaBytes: 10_000_000_000,
    SoftCapBytes: 8_000_000_000,
    UsagePct: 1.6,
    EstDaysLeft: '400d',
    Stations: [
      {
        ID: 'st1',
        Name: 'Metro Radio',
        RecordingMode: 'all',
        BitrateKbps: 32,
        Channels: 1,
        State: {
          station_id: 'st1',
          status: 'recording',
          current_show_name: 'Morning Briefing',
          last_chunk_at_utc: '2026-06-15T11:45:00Z',
          reconnect_count: 0,
          updated_at_utc: '2026-06-15T12:00:00Z',
        },
        Usage: { station_id: 'st1', chunk_count: 48, total_bytes: 128_000_000 },
        Shows: [
          { id: 'show-1', name: 'Morning Briefing' },
          { id: 'show-2', name: 'City Desk' },
        ],
      },
      {
        ID: 'st2',
        Name: 'Harbor FM',
        RecordingMode: 'all',
        BitrateKbps: 32,
        Channels: 1,
        State: {
          station_id: 'st2',
          status: 'recording',
          current_show_name: 'Midday News',
          last_chunk_at_utc: '2026-06-15T11:45:00Z',
          reconnect_count: 0,
          updated_at_utc: '2026-06-15T12:00:00Z',
        },
        Usage: { station_id: 'st2', chunk_count: 24, total_bytes: 64_000_000 },
        Shows: [{ id: 'show-3', name: 'Midday News' }],
      },
    ],
  };

  const timeline: TimelineResponse = {
    timezone: 'UTC',
    date: '2026-06-15',
    day_start_utc: '2026-06-15T00:00:00Z',
    day_end_utc: '2026-06-16T00:00:00Z',
    station: { id: 'st1', name: 'Metro Radio', recording_mode: 'all' },
    available_dates: ['2026-06-15', '2026-06-14'],
    chunks: [
      {
        id: 'chk-1',
        show_id: 'show-1',
        show_name: 'Morning Briefing',
        started_at_utc: '2026-06-15T09:00:00Z',
        ended_at_utc: '2026-06-15T09:15:00Z',
        duration_sec: 900,
        size_bytes: 3_600_000,
        is_partial: false,
        audio_url: '/audio/st1/chk-1.ogg',
      },
      {
        id: 'chk-2',
        show_id: 'show-2',
        show_name: 'City Desk',
        started_at_utc: '2026-06-15T10:00:00Z',
        ended_at_utc: '2026-06-15T10:15:00Z',
        duration_sec: 900,
        size_bytes: 3_600_000,
        is_partial: false,
        audio_url: '/audio/st1/chk-2.ogg',
      },
    ],
    show_blocks: [
      {
        show_id: 'show-1',
        show_name: 'Morning Briefing',
        started_at_utc: '2026-06-15T09:00:00Z',
        ended_at_utc: '2026-06-15T09:15:00Z',
      },
      {
        show_id: 'show-2',
        show_name: 'City Desk',
        started_at_utc: '2026-06-15T10:00:00Z',
        ended_at_utc: '2026-06-15T10:15:00Z',
      },
    ],
  };

  const transcript: TranscriptResponse = {
    timezone: 'UTC',
    station: 'st1',
    date: '2026-06-15',
    segments: [
      {
        id: 101,
        chunk_id: 'chk-1',
        station_id: 'st1',
        show_id: 'show-1',
        show_name: 'Morning Briefing',
        started_at_utc: '2026-06-15T09:00:05Z',
        ended_at_utc: '2026-06-15T09:00:15Z',
        text: 'Welcome back to Morning Briefing on Metro Radio.',
        speaker_id: 'spk-1',
        speaker_name: 'Alice Martin',
      },
      {
        id: 102,
        chunk_id: 'chk-2',
        station_id: 'st1',
        show_id: 'show-2',
        show_name: 'City Desk',
        started_at_utc: '2026-06-15T10:00:10Z',
        ended_at_utc: '2026-06-15T10:00:22Z',
        text: 'Council votes tonight on the transit expansion package from Transit Authority.',
        speaker_id: 'spk-3',
        speaker_name: 'Bob Chen',
      },
    ],
  };

  const chunks: AudioChunkRow[] = [
    {
      id: 'chk-1',
      station_id: 'st1',
      show_id: 'show-1',
      show_name: 'Morning Briefing',
      object_key: 'st1/2026/06/15/chk-1.ogg',
      started_at_utc: '2026-06-15T09:00:00Z',
      ended_at_utc: '2026-06-15T09:15:00Z',
      duration_sec: 900,
      size_bytes: 3_600_000,
      is_partial: false,
      transcript_status: 'done',
    },
    {
      id: 'chk-2',
      station_id: 'st1',
      show_id: 'show-2',
      show_name: 'City Desk',
      object_key: 'st1/2026/06/15/chk-2.ogg',
      started_at_utc: '2026-06-15T10:00:00Z',
      ended_at_utc: '2026-06-15T10:15:00Z',
      duration_sec: 900,
      size_bytes: 3_600_000,
      is_partial: false,
      transcript_status: 'done',
    },
  ];

  const morningShow: ShowSummary = {
    station_id: 'st1',
    station_name: 'Metro Radio',
    show_key: 'show-1',
    show_id: 'show-1',
    show_name: 'Morning Briefing',
    schedule_days: ['mon', 'tue', 'wed', 'thu', 'fri'],
    schedule_start: '06:00',
    schedule_end: '09:30',
    is_live: true,
    episode_count: 5,
    total_duration_sec: 18_000,
    total_chunks: 20,
    transcribed_chunks: 20,
    latest_episode_date: '2026-06-15',
    latest_episode_at_utc: '2026-06-15T09:00:00Z',
    latest_episode_end_utc: '2026-06-15T09:15:00Z',
    latest_episode_duration_sec: 900,
  };

  const cityDeskShow: ShowSummary = {
    station_id: 'st1',
    station_name: 'Metro Radio',
    show_key: 'show-2',
    show_id: 'show-2',
    show_name: 'City Desk',
    schedule_days: ['mon', 'tue', 'wed', 'thu', 'fri'],
    schedule_start: '10:00',
    schedule_end: '12:00',
    is_live: false,
    episode_count: 4,
    total_duration_sec: 14_400,
    total_chunks: 16,
    transcribed_chunks: 16,
    latest_episode_date: '2026-06-15',
    latest_episode_at_utc: '2026-06-15T10:00:00Z',
    latest_episode_end_utc: '2026-06-15T10:15:00Z',
    latest_episode_duration_sec: 900,
  };

  const middayShow: ShowSummary = {
    station_id: 'st2',
    station_name: 'Harbor FM',
    show_key: 'show-3',
    show_id: 'show-3',
    show_name: 'Midday News',
    schedule_days: ['mon', 'tue', 'wed', 'thu', 'fri'],
    schedule_start: '12:00',
    schedule_end: '13:00',
    is_live: true,
    episode_count: 3,
    total_duration_sec: 10_800,
    total_chunks: 12,
    transcribed_chunks: 12,
    latest_episode_date: '2026-06-15',
    latest_episode_at_utc: '2026-06-15T11:00:00Z',
    latest_episode_end_utc: '2026-06-15T11:15:00Z',
    latest_episode_duration_sec: 900,
  };

  const recentEpisodes: ShowEpisode[] = [
    {
      episode_number: 5,
      station_id: 'st1',
      station_name: 'Metro Radio',
      show_key: 'show-1',
      show_id: 'show-1',
      show_name: 'Morning Briefing',
      date: '2026-06-15',
      started_at_utc: '2026-06-15T09:00:00Z',
      ended_at_utc: '2026-06-15T09:15:00Z',
      duration_sec: 900,
      size_bytes: 3_600_000,
      chunk_count: 1,
      transcribed_chunks: 1,
      transcript_status: 'done',
      preview_text: 'Welcome back to Morning Briefing on Metro Radio.',
    },
    {
      episode_number: 4,
      station_id: 'st1',
      station_name: 'Metro Radio',
      show_key: 'show-2',
      show_id: 'show-2',
      show_name: 'City Desk',
      date: '2026-06-15',
      started_at_utc: '2026-06-15T10:00:00Z',
      ended_at_utc: '2026-06-15T10:15:00Z',
      duration_sec: 900,
      size_bytes: 3_600_000,
      chunk_count: 1,
      transcribed_chunks: 1,
      transcript_status: 'done',
      preview_text: 'Council votes tonight on the transit expansion package.',
    },
  ];

  const showsCatalog: ShowsCatalogResponse = {
    timezone: 'UTC',
    now_utc: '2026-06-15T12:00:00Z',
    stations: [
      {
        id: 'st1',
        name: 'Metro Radio',
        recording_mode: 'all',
        status: 'recording',
        current_show_name: 'Morning Briefing',
        shows: [morningShow, cityDeskShow],
      },
      {
        id: 'st2',
        name: 'Harbor FM',
        recording_mode: 'all',
        status: 'recording',
        current_show_name: 'Midday News',
        shows: [middayShow],
      },
    ],
    recent_episodes: recentEpisodes,
  };

  const clips: SavedClip[] = [
    {
      id: 'clip-1',
      station_id: 'st1',
      station_name: 'Metro Radio',
      show_id: 'show-2',
      show_name: 'City Desk',
      started_at_utc: '2026-06-15T10:00:10Z',
      ended_at_utc: '2026-06-15T10:00:40Z',
      duration_sec: 30,
      title: 'Council transit expansion vote preview',
      notes: 'Good quote from Bob Chen ahead of tonight’s vote.',
      tags: ['transit', 'council'],
      transcript_excerpt:
        'Council votes tonight on the transit expansion package from Transit Authority.',
      created_at_utc: '2026-06-15T10:12:00Z',
      updated_at_utc: '2026-06-15T10:12:00Z',
    },
  ];

  const entities: EntitySummary[] = [
    {
      entity_text: 'Transit Authority',
      entity_norm: 'transit authority',
      entity_type: 'ORG',
      mention_count: 7,
      station_count: 2,
      stations: ['st1', 'st2'],
      shows: ['City Desk', 'Midday News'],
      first_seen_utc: '2026-06-15T09:05:00Z',
      last_seen_utc: '2026-06-15T11:10:00Z',
      sample_snippet:
        'Council votes tonight on the transit expansion package from Transit Authority.',
    },
    {
      entity_text: 'Alice Martin',
      entity_norm: 'alice martin',
      entity_type: 'PERSON',
      mention_count: 4,
      station_count: 1,
      stations: ['st1'],
      shows: ['Morning Briefing'],
      first_seen_utc: '2026-06-15T09:00:05Z',
      last_seen_utc: '2026-06-15T09:12:00Z',
      sample_snippet: 'Welcome back to Morning Briefing with Alice Martin on Metro Radio.',
      linked_speaker_id: 'spk-1',
      linked_speaker_label: 'Alice Martin',
    },
  ];

  const occurrences: TranscriptEntity[] = [
    {
      id: 1,
      chunk_id: 'chk-2',
      segment_id: 102,
      station_id: 'st1',
      show_id: 'show-2',
      show_name: 'City Desk',
      started_at_utc: '2026-06-15T10:00:10Z',
      ended_at_utc: '2026-06-15T10:00:22Z',
      entity_text: 'Transit Authority',
      entity_norm: 'transit authority',
      entity_type: 'ORG',
      source: 'alias',
      snippet: 'Council votes tonight on the transit expansion package from Transit Authority.',
    },
  ];

  const watchlistHits: WatchlistHit[] = [
    {
      id: 1,
      rule_id: 'rule-1',
      rule_name: 'Transit Watch',
      match_kind: 'term',
      matched_term: 'transit',
      chunk_id: 'chk-2',
      segment_id: 102,
      station_id: 'st1',
      show_id: 'show-2',
      show_name: 'City Desk',
      started_at_utc: '2026-06-15T10:00:10Z',
      ended_at_utc: '2026-06-15T10:00:22Z',
      snippet: 'Council votes tonight on the transit expansion package from Transit Authority.',
      notified: true,
      created_at_utc: '2026-06-15T10:02:00Z',
    },
  ];

  const stories: StoriesResponse = {
    timezone: 'UTC',
    date: '2026-06-15',
    days: 1,
    window_from_utc: '2026-06-15T00:00:00Z',
    window_to_utc: '2026-06-16T00:00:00Z',
    semantic_available: true,
    model: 'bge-m3',
    min_stations: 2,
    analyzed_windows: 240,
    count: 1,
    stories: [
      {
        id: 'story-1',
        title: 'Transit Authority Expansion Vote',
        entities: ['Transit Authority'],
        keywords: ['transit', 'council', 'expansion'],
        summary_excerpt:
          'Council votes tonight on the transit expansion package from Transit Authority.',
        score: 0.89,
        station_count: 2,
        stations: ['st1', 'st2'],
        span_count: 2,
        window_count: 5,
        first_seen_utc: '2026-06-15T09:05:00Z',
        last_seen_utc: '2026-06-15T11:10:00Z',
        spans: [
          {
            station_id: 'st1',
            show_id: 'show-2',
            show_name: 'City Desk',
            started_at_utc: '2026-06-15T10:00:10Z',
            ended_at_utc: '2026-06-15T10:00:22Z',
            window_count: 3,
            similarity: 0.91,
            excerpt:
              'Council votes tonight on the transit expansion package from Transit Authority.',
          },
          {
            station_id: 'st2',
            show_id: 'show-3',
            show_name: 'Midday News',
            started_at_utc: '2026-06-15T11:05:00Z',
            ended_at_utc: '2026-06-15T11:05:18Z',
            window_count: 2,
            similarity: 0.86,
            excerpt: 'Harbor commuters await tonight’s Transit Authority expansion vote.',
          },
        ],
      },
    ],
  };

  const jobs: JobsResponse = {
    timezone: 'UTC',
    now_utc: '2026-06-15T12:00:00Z',
    summary: status.Transcription!,
    embeddings: status.Embeddings,
    speakers: status.Speakers,
    workers: [
      {
        worker_id: 'mock-mlx-worker',
        backend: 'mlx',
        model_id: 'whisper-large-v3-turbo',
        device: 'Apple Silicon',
        state: 'idle',
        host_load: 0.42,
        drain_only: false,
        chunks_completed: 48,
        last_speed_rt: 18.4,
        started_at_utc: '2026-06-15T00:00:00Z',
        last_seen_at_utc: '2026-06-15T11:59:55Z',
        online: true,
      },
    ],
    active: [],
    by_station: [
      {
        id: 'st1',
        name: 'Metro Radio',
        transcribe: true,
        priority: 5,
        pending: 0,
        processing: 0,
        done: 32,
        failed: 0,
        pending_audio_sec: 0,
        done_audio_sec: 28_800,
        segments: 340,
      },
      {
        id: 'st2',
        name: 'Harbor FM',
        transcribe: true,
        priority: 5,
        pending: 0,
        processing: 0,
        done: 16,
        failed: 0,
        pending_audio_sec: 0,
        done_audio_sec: 14_400,
        segments: 172,
      },
    ],
    jobs: [
      {
        id: 'chk-2',
        station_id: 'st1',
        show_id: 'show-2',
        show_name: 'City Desk',
        started_at_utc: '2026-06-15T10:00:00Z',
        ended_at_utc: '2026-06-15T10:15:00Z',
        duration_sec: 900,
        transcript_status: 'done',
        claimed_by: 'mock-mlx-worker',
        transcribed_at_utc: '2026-06-15T10:15:48Z',
        transcribe_duration_sec: 48,
        speed_rt: 18.7,
        segments_count: 118,
        attempts: 1,
        progress_pct: 100,
        embed_status: 'done',
        speaker_status: 'done',
      },
    ],
  };

  return {
    status,
    timeline,
    transcript,
    chunks,
    showsCatalog,
    clips,
    entities,
    occurrences,
    watchlistHits,
    stories,
    jobs,
    speakers: [speakerA, speakerB, speakerC, speakerD],
    speakerDetails: {
      'spk-1': makeDetail(speakerA, 'Welcome back to Morning Briefing on Metro Radio.', [
        { speaker: speakerB, similarity: 0.88 },
      ]),
      'spk-2': makeDetail(speakerB, 'Calling in live from the transit depot.'),
      'spk-3': makeDetail(
        speakerC,
        'Council votes tonight on the transit expansion package from Transit Authority.',
      ),
      'spk-4': makeDetail(speakerD, 'Quick traffic update along Highway 40.'),
    },
    duplicates: [
      { speaker_a: speakerA, speaker_b: speakerB, similarity: 0.88 },
      { speaker_a: speakerC, speaker_b: speakerD, similarity: 0.71 },
    ],
    settings: {
      stations: [
        {
          id: 'st1',
          name: 'Metro Radio',
          stream_url: 'https://example.test/metro.mp3',
          enabled: true,
          recording_mode: 'all',
          transcribe: true,
          transcribe_priority: 5,
          shows: [
            {
              id: 'show-1',
              name: 'Morning Briefing',
              days: ['mon', 'tue', 'wed', 'thu', 'fri'],
              start: '06:00',
              end: '09:30',
              record: true,
            },
          ],
        },
        {
          id: 'st2',
          name: 'Harbor FM',
          stream_url: 'https://example.test/harbor.mp3',
          enabled: true,
          recording_mode: 'all',
          transcribe: true,
          transcribe_priority: 5,
          shows: [],
        },
      ],
      glossary: ['Metro Radio', 'City Desk', 'Transit Authority'],
      watchlist: [
        {
          id: 'rule-1',
          name: 'Transit Watch',
          terms: ['transit', 'metro'],
          speaker_ids: ['spk-1'],
          semantic_query: 'public transit funding',
          semantic_threshold: 0.65,
          semantic_model: 'bge-m3',
          station_ids: ['st1'],
          enabled: true,
          email_enabled: true,
          cooldown_minutes: 30,
        },
      ],
      aliases: [
        {
          canonical: 'Transit Authority',
          entity_type: 'ORG',
          aliases: ['TA', 'Metro Transit'],
        },
      ],
      semantic_available: true,
      speakers_enabled: true,
    },
    savedWatchlistPayloads: [],
    savedAliasesPayloads: [],
    mergedCalls: [],
    consolidateCalls: [],
    deletedIds: [],
    renamedCalls: [],
  };
}

function jsonRes(body: unknown, status = 200): MockResponse {
  return {
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  };
}

function parseBody<T>(raw?: string): T {
  return (raw ? JSON.parse(raw) : {}) as T;
}

function highlightHeadline(text: string, query: string): string {
  const q = query.trim();
  if (!q) return text;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(escaped, 'gi'), (m) => `<mark>${m}</mark>`);
}

/**
 * Pure request handler shared by both Playwright E2E fixtures and `vite` dev mock mode.
 * Returns `null` for paths outside `/api/`, `/audio/`, and `/healthz`.
 */
export function createMockApiHandler(
  state: MockApiState,
): (req: MockRequest) => MockResponse | null {
  return (req: MockRequest): MockResponse | null => {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    const method = req.method.toUpperCase();

    if (path === '/healthz') {
      return jsonRes({ status: 'ok', mock: true });
    }

    if (path.startsWith('/audio/') || path.startsWith('/api/live/') || path === '/api/clip') {
      return {
        status: 200,
        contentType: 'audio/wav',
        body: SILENT_WAV,
        headers: { 'Accept-Ranges': 'bytes' },
      };
    }

    if (!path.startsWith('/api/')) {
      return null;
    }

    if (path === '/api/status' && method === 'GET') {
      return jsonRes(state.status);
    }

    if (path === '/api/timeline' && method === 'GET') {
      const stationId = url.searchParams.get('station') || state.timeline.station.id;
      const stationView = state.status.Stations.find((s) => s.ID === stationId);
      return jsonRes({
        ...state.timeline,
        station: {
          id: stationId,
          name: stationView?.Name || state.timeline.station.name,
          recording_mode: 'all',
        },
      });
    }

    if (path === '/api/chunks' && method === 'GET') {
      const station = url.searchParams.get('station');
      const items = station ? state.chunks.filter((c) => c.station_id === station) : state.chunks;
      return jsonRes(items);
    }

    if (path === '/api/transcript' && method === 'GET') {
      return jsonRes(state.transcript);
    }

    if (path === '/api/transcript/export' && method === 'GET') {
      const text = state.transcript.segments
        .map((s) => `[${s.started_at_utc}] ${s.speaker_name || 'Speaker'}: ${s.text}`)
        .join('\n');
      return { status: 200, contentType: 'text/plain; charset=utf-8', body: text };
    }

    if (path === '/api/search' && method === 'GET') {
      const q = (url.searchParams.get('q') || '').trim();
      const mode = (url.searchParams.get('mode') || 'hybrid') as SearchMode;
      const speakerFilter = url.searchParams.get('speaker') || '';
      const qLower = q.toLowerCase();
      const hits: SearchHit[] = state.transcript.segments
        .filter((seg) => {
          if (speakerFilter && seg.speaker_id !== speakerFilter) return false;
          if (!qLower) return true;
          return (
            seg.text.toLowerCase().includes(qLower) ||
            (seg.speaker_name || '').toLowerCase().includes(qLower)
          );
        })
        .map((seg, i) => ({
          ...seg,
          headline: highlightHeadline(seg.text, q),
          rank: 1 - i * 0.1,
          match_type: mode === 'semantic' ? 'semantic' : mode === 'keyword' ? 'keyword' : 'both',
          similarity: 0.87,
        }));
      return jsonRes({
        query: q,
        mode,
        semantic_available: true,
        timezone: 'UTC',
        count: hits.length,
        total: hits.length,
        hits,
      });
    }

    if (path === '/api/related' && method === 'GET') {
      const related: RelatedResponse = {
        station: url.searchParams.get('station') || 'st1',
        at_utc: url.searchParams.get('at') || '2026-06-15T09:00:00Z',
        timezone: 'UTC',
        semantic_available: true,
        model: 'bge-m3',
        related: [],
      };
      return jsonRes(related);
    }

    if (path === '/api/embeddings/status' && method === 'GET') {
      return jsonRes(state.status.Embeddings);
    }

    if (path === '/api/embeddings/retry-failed' && method === 'POST') {
      return jsonRes({ requeued: 0 });
    }

    if (path === '/api/shows' && method === 'GET') {
      return jsonRes(state.showsCatalog);
    }

    const showMatch = path.match(/^\/api\/shows\/([^/]+)\/([^/]+)$/);
    if (showMatch && method === 'GET') {
      const stationId = decodeURIComponent(showMatch[1]);
      const showKey = decodeURIComponent(showMatch[2]);
      const stationRow = state.showsCatalog.stations.find((s) => s.id === stationId);
      const show = stationRow?.shows.find((sh) => sh.show_key === showKey);
      if (!show) return jsonRes({ error: 'Show not found' }, 404);
      const episodes = state.showsCatalog.recent_episodes.filter(
        (ep) => ep.station_id === stationId && ep.show_key === showKey,
      );
      const detail: ShowDetailResponse = {
        timezone: 'UTC',
        show,
        total_episodes: episodes.length,
        episodes,
      };
      return jsonRes(detail);
    }

    if (path === '/api/clips' && method === 'GET') {
      const q = (url.searchParams.get('q') || '').trim().toLowerCase();
      const tag = url.searchParams.get('tag') || '';
      const filtered = state.clips.filter((c) => {
        if (tag && !c.tags.includes(tag)) return false;
        if (
          q &&
          !`${c.title} ${c.notes || ''} ${c.transcript_excerpt || ''}`.toLowerCase().includes(q)
        ) {
          return false;
        }
        return true;
      });
      const tags = Array.from(new Set(state.clips.flatMap((c) => c.tags))).sort();
      const res: ClipsListResponse = {
        timezone: 'UTC',
        count: filtered.length,
        clips: filtered,
        tags,
      };
      return jsonRes(res);
    }

    if (path === '/api/clips' && method === 'POST') {
      const body = parseBody<{
        station_id: string;
        show_id?: string;
        show_name?: string;
        started_at_utc: string;
        ended_at_utc: string;
        title: string;
        notes?: string;
        tags?: string[];
        transcript_excerpt?: string;
      }>(req.body);
      const now = new Date().toISOString();
      const dur = Math.max(
        1,
        Math.round((Date.parse(body.ended_at_utc) - Date.parse(body.started_at_utc)) / 1000),
      );
      const stName = state.status.Stations.find((s) => s.ID === body.station_id)?.Name;
      const clip: SavedClip = {
        id: `clip-${state.clips.length + 1}`,
        station_id: body.station_id,
        station_name: stName,
        show_id: body.show_id,
        show_name: body.show_name,
        started_at_utc: body.started_at_utc,
        ended_at_utc: body.ended_at_utc,
        duration_sec: dur,
        title: body.title,
        notes: body.notes,
        tags: body.tags || [],
        transcript_excerpt: body.transcript_excerpt,
        created_at_utc: now,
        updated_at_utc: now,
      };
      state.clips = [clip, ...state.clips];
      return jsonRes({ timezone: 'UTC', clip, audio_available: true }, 201);
    }

    const clipMatch = path.match(/^\/api\/clips\/([^/]+)$/);
    if (clipMatch) {
      const id = decodeURIComponent(clipMatch[1]);
      if (method === 'GET') {
        const clip = state.clips.find((c) => c.id === id);
        if (!clip) return jsonRes({ error: 'Clip not found' }, 404);
        return jsonRes({ timezone: 'UTC', clip, audio_available: true });
      }
      if (method === 'PUT') {
        const clip = state.clips.find((c) => c.id === id);
        if (!clip) return jsonRes({ error: 'Clip not found' }, 404);
        const body = parseBody<Partial<SavedClip>>(req.body);
        Object.assign(clip, body, { updated_at_utc: new Date().toISOString() });
        return jsonRes({ timezone: 'UTC', clip, audio_available: true });
      }
      if (method === 'DELETE') {
        state.clips = state.clips.filter((c) => c.id !== id);
        return { status: 204, contentType: 'text/plain', body: '' };
      }
    }

    if (path === '/api/mentions' && method === 'GET') {
      const mentionsRes: MentionsResponse = {
        timezone: 'UTC',
        date: '2026-06-15',
        days: Number(url.searchParams.get('days') || '1'),
        window_from_utc: '2026-06-15T00:00:00Z',
        window_to_utc: '2026-06-16T00:00:00Z',
        summary: {
          total_mentions: state.entities.reduce((acc, e) => acc + e.mention_count, 0),
          unique_entities: state.entities.length,
          person_count: state.entities.filter((e) => e.entity_type === 'PERSON').length,
          org_count: state.entities.filter((e) => e.entity_type === 'ORG').length,
          watchlist_hits_count: state.watchlistHits.length,
        },
        entities: state.entities,
        watchlist_hits: state.watchlistHits,
      };
      return jsonRes(mentionsRes);
    }

    if (path === '/api/mentions/occurrences' && method === 'GET') {
      const entity = (url.searchParams.get('entity') || '').toLowerCase();
      const matching = state.occurrences.filter((o) => o.entity_norm === entity);
      return jsonRes({
        timezone: 'UTC',
        entity_norm: entity,
        count: matching.length,
        occurrences: matching,
      });
    }

    if (path === '/api/mentions/reindex' && method === 'POST') {
      return jsonRes({ status: 'ok', days: 7, chunks_processed: 48, entities_extracted: 11 });
    }

    if (path === '/api/watchlist/hits' && method === 'GET') {
      return jsonRes({
        timezone: 'UTC',
        count: state.watchlistHits.length,
        hits: state.watchlistHits,
      });
    }

    if (path === '/api/stories' && method === 'GET') {
      return jsonRes(state.stories);
    }

    if (path === '/api/jobs' && method === 'GET') {
      return jsonRes(state.jobs);
    }

    if (path === '/api/jobs/retry-failed' && method === 'POST') {
      return jsonRes({ requeued: 0 });
    }

    if (/^\/api\/jobs\/[^/]+\/retry(-embed|-speaker)?$/.test(path) && method === 'POST') {
      return { status: 204, contentType: 'text/plain', body: '' };
    }

    if (path === '/api/speakers/stats' && method === 'GET') {
      const named = state.speakers.filter((s) => Boolean(s.display_name)).length;
      const statsRes: SpeakerStatsResponse = {
        enabled: true,
        stats: {
          vector_ready: true,
          total_speakers: state.speakers.length,
          named_speakers: named,
          unnamed_speakers: state.speakers.length - named,
          diarized_chunks: 48,
          pending_chunks: 0,
          eligible_chunks: 48,
          failed_chunks: 0,
        },
      };
      return jsonRes(statsRes);
    }

    if (path === '/api/speakers/duplicates' && method === 'GET') {
      const minSim = Number(url.searchParams.get('min_similarity') || '0.65');
      const liveIds = new Set(state.speakers.map((s) => s.id));
      const pairs = state.duplicates.filter(
        (p) => p.similarity >= minSim && liveIds.has(p.speaker_a.id) && liveIds.has(p.speaker_b.id),
      );
      return jsonRes({ count: pairs.length, pairs });
    }

    if (path === '/api/speakers/consolidate' && method === 'POST') {
      const body = parseBody<ConsolidateSpeakersRequest>(req.body);
      const minSim = body.min_similarity && body.min_similarity > 0 ? body.min_similarity : 0.78;
      const mergeDupes = body.merge_duplicates !== false;
      const pruneBelow = body.prune_below_speech_sec ?? 0;
      const dryRun = Boolean(body.dry_run);
      const liveById = new Map(state.speakers.map((s) => [s.id, s]));

      const mergedSources = new Set<string>();
      const clusterMap = new Map<
        string,
        { target: Speaker; sources: Speaker[]; minSim: number; maxSim: number }
      >();

      if (mergeDupes) {
        for (const pair of state.duplicates) {
          if (pair.similarity < minSim) continue;
          const a = liveById.get(pair.speaker_a.id);
          const b = liveById.get(pair.speaker_b.id);
          if (!a || !b) continue;
          if (a.display_name && b.display_name) continue;
          const target =
            a.display_name || (!b.display_name && a.total_speech_sec >= b.total_speech_sec) ? a : b;
          const source = target.id === a.id ? b : a;
          if (mergedSources.has(source.id) || mergedSources.has(target.id)) continue;
          mergedSources.add(source.id);
          const existing = clusterMap.get(target.id);
          if (existing) {
            existing.sources.push(source);
            existing.minSim = Math.min(existing.minSim, pair.similarity);
            existing.maxSim = Math.max(existing.maxSim, pair.similarity);
          } else {
            clusterMap.set(target.id, {
              target,
              sources: [source],
              minSim: pair.similarity,
              maxSim: pair.similarity,
            });
          }
        }
      }

      const prunedIds = new Set<string>();
      if (pruneBelow > 0) {
        for (const sp of state.speakers) {
          if (mergedSources.has(sp.id) || clusterMap.has(sp.id)) continue;
          if (sp.display_name || sp.verified) continue;
          if (sp.sample_count <= 1 && sp.total_speech_sec < pruneBelow) {
            prunedIds.add(sp.id);
          }
        }
      }

      const previewClusters: ConsolidateClusterPreview[] = [...clusterMap.values()].map((c) => ({
        target: c.target,
        merged_count: c.sources.length,
        merged_speech_sec: c.sources.reduce((acc, s) => acc + s.total_speech_sec, 0),
        min_similarity: c.minSim,
        max_similarity: c.maxSim,
        sample_merged_labels: c.sources.slice(0, 5).map((s) => s.label),
      }));

      const totalBefore = state.speakers.length;
      const totalAfter = Math.max(0, totalBefore - mergedSources.size - prunedIds.size);

      if (!dryRun) {
        state.consolidateCalls.push(body);
        for (const [targetId, cluster] of clusterMap) {
          const target = liveById.get(targetId);
          if (target) {
            target.total_speech_sec += cluster.sources.reduce(
              (acc, s) => acc + s.total_speech_sec,
              0,
            );
            target.sample_count += cluster.sources.reduce((acc, s) => acc + s.sample_count, 0);
          }
        }
        const removed = new Set([...mergedSources, ...prunedIds]);
        state.speakers = state.speakers.filter((s) => !removed.has(s.id));
        state.duplicates = state.duplicates.filter(
          (p) => !removed.has(p.speaker_a.id) && !removed.has(p.speaker_b.id),
        );
      }

      const res: ConsolidateSpeakersResponse = {
        dry_run: dryRun,
        min_similarity: minSim,
        merge_duplicates: mergeDupes,
        prune_below_speech_sec: pruneBelow || undefined,
        total_speakers_before: totalBefore,
        total_speakers_after: totalAfter,
        clusters_merged: clusterMap.size,
        speakers_merged: mergedSources.size,
        speakers_pruned: prunedIds.size,
        segments_reassigned: dryRun ? undefined : mergedSources.size,
        duration_ms: 4,
        preview_clusters: previewClusters,
      };
      return jsonRes(res);
    }

    if (path === '/api/speakers/bulk-delete' && method === 'POST') {
      const payload = parseBody<{ ids: string[] }>(req.body);
      const toDelete = new Set(payload.ids || []);
      const before = state.speakers.length;
      state.speakers = state.speakers.filter((s) => !toDelete.has(s.id));
      state.deletedIds.push(...toDelete);
      return jsonRes({ deleted: before - state.speakers.length });
    }

    if (path === '/api/speakers/backfill' && method === 'POST') {
      return jsonRes({ queued: 0 });
    }

    if (path === '/api/segments/speaker' && method === 'PUT') {
      const body = parseBody<{ segment_ids: number[]; speaker_id: string }>(req.body);
      const sp = state.speakers.find((s) => s.id === body.speaker_id);
      for (const seg of state.transcript.segments) {
        if (body.segment_ids.includes(seg.id)) {
          seg.speaker_id = body.speaker_id;
          seg.speaker_name = sp?.label;
        }
      }
      return jsonRes({ updated: body.segment_ids.length, speaker_id: body.speaker_id });
    }

    if (path === '/api/speakers' && method === 'GET') {
      const q = (url.searchParams.get('q') || '').trim().toLowerCase();
      const named = url.searchParams.get('named') || 'all';
      let items = [...state.speakers];
      if (named === 'named') items = items.filter((s) => Boolean(s.display_name));
      if (named === 'unnamed') items = items.filter((s) => !s.display_name);
      if (q) {
        items = items.filter(
          (s) => s.label.toLowerCase().includes(q) || (s.notes || '').toLowerCase().includes(q),
        );
      }
      return jsonRes({ total: items.length, count: items.length, speakers: items });
    }

    const mergeMatch = path.match(/^\/api\/speakers\/([^/]+)\/merge$/);
    if (mergeMatch && method === 'POST') {
      const sourceId = decodeURIComponent(mergeMatch[1]);
      const body = parseBody<{ target_id: string }>(req.body);
      state.mergedCalls.push({ sourceId, targetId: body.target_id });
      state.speakers = state.speakers.filter((s) => s.id !== sourceId);
      state.duplicates = state.duplicates.filter(
        (p) => p.speaker_a.id !== sourceId && p.speaker_b.id !== sourceId,
      );
      const kept = state.speakers.find((s) => s.id === body.target_id) ?? state.speakers[0];
      return jsonRes(kept);
    }

    const spkMatch = path.match(/^\/api\/speakers\/([^/]+)$/);
    if (spkMatch) {
      const id = decodeURIComponent(spkMatch[1]);
      if (method === 'GET') {
        const detail = state.speakerDetails[id];
        if (!detail) return jsonRes({ error: 'Not found' }, 404);
        return jsonRes(detail);
      }
      if (method === 'PUT') {
        const body = parseBody<{
          display_name: string;
          notes?: string;
          verified?: boolean;
          linked_entity_norm?: string;
        }>(req.body);
        const sp = state.speakers.find((s) => s.id === id);
        if (!sp) return jsonRes({ error: 'Not found' }, 404);
        sp.display_name = body.display_name;
        sp.label = body.display_name || `Speaker #${sp.seq_num}`;
        if (body.notes !== undefined) sp.notes = body.notes;
        if (body.verified !== undefined) sp.verified = body.verified;
        if (body.linked_entity_norm !== undefined) sp.linked_entity_norm = body.linked_entity_norm;
        state.renamedCalls.push({ id, display_name: body.display_name });
        return jsonRes(sp);
      }
      if (method === 'DELETE') {
        state.speakers = state.speakers.filter((s) => s.id !== id);
        state.deletedIds.push(id);
        return { status: 204, contentType: 'text/plain', body: '' };
      }
    }

    if (path === '/api/settings' && method === 'GET') {
      return jsonRes(state.settings);
    }

    if (path === '/api/settings/stations' && method === 'PUT') {
      const body = parseBody<{ stations: StationConfig[] }>(req.body);
      state.settings.stations = body.stations;
      return jsonRes({ status: 'ok', count: body.stations.length });
    }

    if (path === '/api/settings/glossary' && method === 'PUT') {
      const body = parseBody<{ glossary: string[] }>(req.body);
      state.settings.glossary = body.glossary;
      return jsonRes({ status: 'ok', count: body.glossary.length, glossary: body.glossary });
    }

    if (path === '/api/settings/watchlist' && method === 'PUT') {
      const body = parseBody<{ watchlist: WatchlistRule[] }>(req.body);
      const saved = body.watchlist.map((w, i) => ({
        ...w,
        id: w.id || `rule-new-${i + 1}`,
      }));
      state.settings.watchlist = saved;
      state.savedWatchlistPayloads.push(saved);
      return jsonRes({ status: 'ok', count: saved.length, watchlist: saved });
    }

    if (path === '/api/settings/aliases' && method === 'PUT') {
      const body = parseBody<{ aliases: SearchAlias[] }>(req.body);
      state.settings.aliases = body.aliases;
      state.savedAliasesPayloads.push(body.aliases);
      return jsonRes({
        status: 'ok',
        count: body.aliases.length,
        aliases: body.aliases,
      });
    }

    if (path === '/api/settings/export.yaml' && method === 'GET') {
      const yaml = `# Mock ontherecord settings export\nstations: ${state.settings.stations.length}\n`;
      return { status: 200, contentType: 'application/yaml', body: yaml };
    }

    if (path === '/api/settings/import' && method === 'POST') {
      return jsonRes({
        status: 'ok',
        stations: state.settings.stations.length,
        glossary: state.settings.glossary.length,
        aliases: state.settings.aliases?.length ?? 0,
        watchlist: state.settings.watchlist?.length ?? 0,
      });
    }

    return jsonRes({ error: `Unhandled mock route: ${method} ${path}` }, 404);
  };
}
