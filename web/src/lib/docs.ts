// Shared in-app documentation content, keyboard shortcuts, and dynamic snippet builders.

export interface ShortcutItem {
  keys: readonly string[];
  description: string;
  scope: 'Playback' | 'Navigation';
}

export interface PowerTip {
  area: 'Listen' | 'Search' | 'Clips' | 'Mentions' | 'System';
  title: string;
  detail: string;
}

export interface WorkerSnippet {
  id: 'mlx' | 'whisper_server' | 'openvino';
  label: string;
  subtitle: string;
  shell: string;
  command: string;
  notes: string;
}

export interface DeepLinkExample {
  label: string;
  url: string;
  description: string;
}

export const KEYBOARD_SHORTCUTS: readonly ShortcutItem[] = [
  { keys: ['Space'], description: 'Play or pause the DVR or live stream', scope: 'Playback' },
  { keys: ['←'], description: 'Skip backward 10 seconds', scope: 'Playback' },
  { keys: ['→'], description: 'Skip forward 10 seconds', scope: 'Playback' },
  { keys: ['Shift', '←'], description: 'Skip backward 60 seconds', scope: 'Playback' },
  { keys: ['Shift', '→'], description: 'Skip forward 60 seconds', scope: 'Playback' },
  {
    keys: ['?'],
    description: 'Open or close this Shortcuts & Quick-Ref modal',
    scope: 'Navigation',
  },
  {
    keys: ['Esc'],
    description: 'Close open dialogs, menus, or mobile drawer',
    scope: 'Navigation',
  },
] as const;

export const POWER_TIPS: readonly PowerTip[] = [
  {
    area: 'Listen',
    title: 'Quote-to-clip snapping',
    detail:
      'Hover any transcript turn to snap [In] / [Out] trim markers or copy a formatted quote with a timestamped permalink.',
  },
  {
    area: 'Listen',
    title: 'Timeline hit markers',
    detail:
      'Typing in "Filter transcript…" pins clickable match ticks directly onto the DVR scrubber bar.',
  },
  {
    area: 'Search',
    title: 'Click distribution bars to drill down',
    detail:
      'Click any daily bar in the Search hit distribution chart to narrow results to that single day.',
  },
  {
    area: 'Clips',
    title: 'Multi-chunk lossless exports',
    detail:
      'Saved clips spanning 15-minute chunk boundaries seamlessly concatenate on export (.ogg stream copy or 64k .mp3).',
  },
  {
    area: 'Mentions',
    title: 'Re-index after tuning aliases',
    detail:
      'After adding Search Aliases or Glossary names in Settings, click Re-index in Mentions to unify recent transcripts.',
  },
  {
    area: 'System',
    title: 'Filter jobs by station',
    detail:
      'Click any row in "Progress by Station" on the Jobs view to filter the job table below to that station.',
  },
] as const;

export function normalizeOrigin(rawOrigin?: string): string {
  const trimmed = (rawOrigin || '').trim().replace(/\/+$/, '');
  if (!trimmed || trimmed === 'null') {
    return 'http://127.0.0.1:8080';
  }
  return trimmed;
}

export function buildWorkerSnippets(rawOrigin?: string): WorkerSnippet[] {
  const origin = normalizeOrigin(rawOrigin);
  return [
    {
      id: 'mlx',
      label: 'Apple Silicon (MLX)',
      subtitle: 'Burst-drain backlogs on M-series Macs via Metal GPU',
      shell: 'bash / zsh',
      command: [
        'cd services/transcriber',
        'python3.12 -m venv .venv-mlx',
        '.venv-mlx/bin/pip install -r requirements-mlx.txt',
        '',
        `ONTHERECORD_API_URL=${origin} \\`,
        "WORKER_TOKEN='<WORKER_TOKEN>' \\",
        'WORKER_ID=mac-burst \\',
        'DRAIN_ONLY=true \\',
        '.venv-mlx/bin/python worker.py',
      ].join('\n'),
      notes:
        'Uses mlx-community/whisper-large-v3-turbo with Silero VAD. DRAIN_ONLY=true exits cleanly once the pending queue reaches zero.',
    },
    {
      id: 'whisper_server',
      label: 'Windows / Linux GPU',
      subtitle: 'Offload inference to whisper-server (CUDA / Vulkan / ROCm)',
      shell: 'PowerShell',
      command: [
        '# Terminal 1: keep Whisper model pinned in GPU VRAM',
        'whisper-server -m ggml-large-v3-turbo.bin --host 127.0.0.1 --port 8178',
        '',
        '# Terminal 2: start the lightweight pull worker',
        'cd services\\transcriber',
        'py -3.12 -m venv .venv-win',
        '.\\.venv-win\\Scripts\\pip install -r requirements-whisper-server.txt',
        `$env:ONTHERECORD_API_URL = "${origin}"`,
        '$env:WORKER_TOKEN        = "<WORKER_TOKEN>"',
        '$env:WORKER_ID           = "desktop-gpu"',
        '$env:WHISPER_SERVER_URL  = "http://127.0.0.1:8178/inference"',
        '$env:DRAIN_ONLY          = "true"',
        '.\\.venv-win\\Scripts\\python.exe worker.py',
      ].join('\n'),
      notes:
        'Safe to run in parallel with your 24/7 worker — PostgreSQL FOR UPDATE SKIP LOCKED guarantees no duplicate chunk claims.',
    },
    {
      id: 'openvino',
      label: 'Docker OpenVINO (24/7)',
      subtitle: 'Idle-aware Intel iGPU container for NAS / homelab servers',
      shell: 'bash',
      command: [
        'docker run -d --name ontherecord-transcriber \\',
        '  --restart unless-stopped \\',
        '  --device /dev/dri:/dev/dri \\',
        '  -v ontherecord-models:/models \\',
        `  -e ONTHERECORD_API_URL=${origin} \\`,
        "  -e WORKER_TOKEN='<WORKER_TOKEN>' \\",
        '  -e WORKER_ID=nas-igpu \\',
        '  -e WHISPER_BACKEND=openvino \\',
        '  -e MAX_LOAD_AVG=2.5 \\',
        '  ghcr.io/cslecours/ontherecord-transcriber:latest',
      ].join('\n'),
      notes:
        'Runs at nice 19 with CPU load gating (MAX_LOAD_AVG) and optional blackout windows (BLACKOUT_WINDOWS) so recording is never starved.',
    },
  ];
}

export function buildDeepLinkExamples(rawOrigin?: string): DeepLinkExample[] {
  const origin = normalizeOrigin(rawOrigin);
  return [
    {
      label: 'Jump to exact timestamp + highlight query',
      url: `${origin}/listen?station=station-alpha&at=2026-06-10T11:15:00Z&q=budget`,
      description:
        'Opens the DVR player at the exact UTC timestamp and highlights matching phrases.',
    },
    {
      label: 'Start live radio playback directly',
      url: `${origin}/listen?station=station-alpha&live=1`,
      description:
        'Connects straight to the multiplexed real-time live audio relay for that station.',
    },
    {
      label: 'Export full settings snapshot (YAML)',
      url: `${origin}/api/settings/export.yaml`,
      description:
        'Downloads stations, show schedules, glossary, search aliases, and watchlist rules.',
    },
    {
      label: 'Prometheus metrics & health check',
      url: `${origin}/metrics`,
      description:
        'OpenMetrics exposition for storage usage, station states, and queue lag (also /healthz).',
    },
  ];
}
