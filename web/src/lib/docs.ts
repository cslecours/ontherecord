// Shared in-app documentation content, keyboard shortcuts, and dynamic snippet builders.

import { html, type TemplateResult } from 'lit-html';

export type ShortcutScope = 'Playback' | 'Navigation';

export interface ShortcutItem {
  keys: readonly string[];
  description: string;
  scope: ShortcutScope;
}

export interface PowerTip {
  area: 'Listen' | 'Search' | 'Clips' | 'Mentions' | 'System';
  title: string;
  detail: string;
}

export interface WorkerSnippet {
  id: 'mlx' | 'whisper_server_windows' | 'whisper_server_linux' | 'openvino';
  label: string;
  subtitle: string;
  shell: string;
  /** Short platform tag shown in the code block header. */
  badge: string;
  command: string;
  notes: string;
}

export interface DeepLinkExample {
  label: string;
  url: string;
  description: string;
}

export const SHORTCUT_SCOPES: readonly ShortcutScope[] = ['Playback', 'Navigation'];

export const KEYBOARD_SHORTCUTS: readonly ShortcutItem[] = [
  { keys: ['Space'], description: 'Play or pause the DVR or live stream', scope: 'Playback' },
  { keys: ['←'], description: 'Skip backward 10 seconds', scope: 'Playback' },
  { keys: ['→'], description: 'Skip forward 10 seconds', scope: 'Playback' },
  { keys: ['Shift', '←'], description: 'Skip backward 60 seconds', scope: 'Playback' },
  { keys: ['Shift', '→'], description: 'Skip forward 60 seconds', scope: 'Playback' },
  { keys: ['?'], description: 'Open or close the Guide & Shortcuts dialog', scope: 'Navigation' },
  {
    keys: ['Esc'],
    description: 'Close open dialogs, help popovers, menus, or the mobile drawer',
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

/** Renders keyboard shortcut rows (optionally limited to one scope) as lit-html templates. */
export function renderShortcutRows(scope?: ShortcutScope): TemplateResult[] {
  return KEYBOARD_SHORTCUTS.filter((s) => !scope || s.scope === scope).map(
    (s) => html`
      <div class="help-shortcut-row">
        <span
          >${s.keys.map((key, idx) => html`${idx > 0 ? ' + ' : ''}<kbd>${key}</kbd>`)}</span
        >
        <span>${s.description}</span>
      </div>
    `,
  );
}

export function normalizeOrigin(rawOrigin?: string): string {
  const trimmed = (rawOrigin || '').trim().replace(/\/+$/, '');
  if (!trimmed || trimmed === 'null') {
    return 'http://127.0.0.1:8080';
  }
  return trimmed;
}

const LOOPBACK_HOSTS = new Set(['localhost', '0.0.0.0', '[::1]', '::1']);

function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname) || /^127\./.test(hostname);
}

/**
 * Returns an API URL reachable from inside a Docker container. Loopback origins
 * (localhost / 127.x) point at the container itself, so they are rewritten to
 * host.docker.internal, which requires an explicit host-gateway mapping on Linux.
 */
export function dockerReachableOrigin(rawOrigin?: string): {
  origin: string;
  needsHostGateway: boolean;
} {
  const origin = normalizeOrigin(rawOrigin);
  try {
    const url = new URL(origin);
    if (isLoopbackHost(url.hostname)) {
      url.hostname = 'host.docker.internal';
      return { origin: url.origin, needsHostGateway: true };
    }
  } catch {
    // Not a parseable URL; use as-is.
  }
  return { origin, needsHostGateway: false };
}

export function buildWorkerSnippets(rawOrigin?: string): WorkerSnippet[] {
  const origin = normalizeOrigin(rawOrigin);
  const docker = dockerReachableOrigin(origin);
  const parallelNote =
    'Safe to run in parallel with your 24/7 worker — PostgreSQL FOR UPDATE SKIP LOCKED guarantees no duplicate chunk claims.';
  return [
    {
      id: 'mlx',
      label: 'Apple Silicon (MLX)',
      subtitle: 'Burst-drain backlogs on M-series Macs via Metal GPU',
      shell: 'bash / zsh',
      badge: 'Apple Silicon',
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
      id: 'whisper_server_windows',
      label: 'Windows GPU (whisper-server)',
      subtitle: 'Offload inference to whisper-server (CUDA / Vulkan)',
      shell: 'PowerShell',
      badge: 'Windows',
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
      notes: parallelNote,
    },
    {
      id: 'whisper_server_linux',
      label: 'Linux GPU (whisper-server)',
      subtitle: 'Offload inference to whisper-server (CUDA / Vulkan / ROCm)',
      shell: 'bash',
      badge: 'Linux',
      command: [
        '# Terminal 1: keep Whisper model pinned in GPU VRAM',
        'whisper-server -m ggml-large-v3-turbo.bin --host 127.0.0.1 --port 8178',
        '',
        '# Terminal 2: start the lightweight pull worker',
        'cd services/transcriber',
        'python3.12 -m venv .venv-whisper',
        '.venv-whisper/bin/pip install -r requirements-whisper-server.txt',
        '',
        `ONTHERECORD_API_URL=${origin} \\`,
        "WORKER_TOKEN='<WORKER_TOKEN>' \\",
        'WORKER_ID=linux-gpu \\',
        'WHISPER_SERVER_URL=http://127.0.0.1:8178/inference \\',
        'DRAIN_ONLY=true \\',
        '.venv-whisper/bin/python worker.py',
      ].join('\n'),
      notes: parallelNote,
    },
    {
      id: 'openvino',
      label: 'Docker OpenVINO (24/7)',
      subtitle: 'Idle-aware Intel iGPU container for NAS / homelab servers',
      shell: 'bash',
      badge: 'Docker',
      command: [
        'docker run -d --name ontherecord-transcriber \\',
        '  --restart unless-stopped \\',
        '  --device /dev/dri:/dev/dri \\',
        '  --group-add "$(getent group render | cut -d: -f3)" \\',
        ...(docker.needsHostGateway ? ['  --add-host=host.docker.internal:host-gateway \\'] : []),
        '  -v ontherecord-models:/models \\',
        `  -e ONTHERECORD_API_URL=${docker.origin} \\`,
        "  -e WORKER_TOKEN='<WORKER_TOKEN>' \\",
        '  -e WORKER_ID=nas-igpu \\',
        '  -e WHISPER_BACKEND=openvino \\',
        '  -e MAX_LOAD_AVG=2.5 \\',
        '  ghcr.io/cslecours/ontherecord-transcriber:latest',
      ].join('\n'),
      notes: `Runs at nice 19 with CPU load gating (MAX_LOAD_AVG) and optional blackout windows (BLACKOUT_WINDOWS) so recording is never starved. --group-add grants access to the host's render group for /dev/dri.${
        docker.needsHostGateway
          ? ' This page is open on a loopback address, so the API URL uses host.docker.internal; replace it with the server’s LAN address if the worker runs on another machine.'
          : ''
      }`,
    },
  ];
}

function isoMinute(ms: number): string {
  const d = new Date(ms);
  d.setUTCSeconds(0, 0);
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Builds deep-link examples. Station-specific links are only included when a real
 * station ID is known; the timestamp example points one hour before `now`.
 */
export function buildDeepLinkExamples(
  rawOrigin?: string,
  stationId?: string,
  now: number = Date.now(),
): DeepLinkExample[] {
  const origin = normalizeOrigin(rawOrigin);
  const examples: DeepLinkExample[] = [];
  if (stationId) {
    const station = encodeURIComponent(stationId);
    examples.push(
      {
        label: 'Jump to an exact timestamp',
        url: `${origin}/listen?station=${station}&at=${isoMinute(now - 60 * 60 * 1000)}`,
        description:
          'Opens the DVR player at the exact UTC timestamp. Append &q=term to highlight matching phrases.',
      },
      {
        label: 'Start live radio playback directly',
        url: `${origin}/listen?station=${station}&live=1`,
        description: 'Connects straight to the real-time live audio relay for that station.',
      },
    );
  }
  examples.push(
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
  );
  return examples;
}
