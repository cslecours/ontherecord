import { formatClock, formatDuration } from '../api';
import type { PlaybackSnapshot } from '../audio-engine';
import { navigateTo } from '../dom';
import { iconDownload, iconLink, iconPause, iconPlay, iconScissors } from '../icons';
import { playerController } from '../player-controller';
import { createSheet, sharedStyles } from '../shared-styles';
import './otr-timeline';
import type { OtrTimeline } from './otr-timeline';

const SPEEDS = [1, 1.25, 1.5, 2];

const dockSheet = createSheet(`
  :host {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 100;
    display: block;
    background: rgba(15, 20, 30, 0.96);
    backdrop-filter: blur(14px);
    -webkit-backdrop-filter: blur(14px);
    border-top: 1px solid #262f42;
    box-shadow: 0 -10px 30px rgba(0, 0, 0, 0.45);
  }

  .dock-inner {
    max-width: 1180px;
    margin: 0 auto;
    padding: 0.55rem 1.25rem 0.65rem;
    display: grid;
    gap: 0.45rem;
  }

  .trim-drawer {
    display: none;
    padding: 0.7rem 0.85rem;
    margin-bottom: 0.15rem;
    background: rgba(245, 158, 11, 0.09);
    border: 1px solid rgba(245, 158, 11, 0.42);
    border-radius: 10px;
  }
  .trim-grid {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.75rem;
  }
  .trim-point {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }
  .trim-head {
    display: flex;
    align-items: baseline;
    gap: 0.5rem;
  }
  .trim-label {
    font-size: 0.7rem;
    color: #fbbf24;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    font-weight: 700;
  }
  .trim-val {
    font-size: 1rem;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    color: #f8fafc;
  }

  .dock-bar {
    display: grid;
    grid-template-columns: minmax(190px, 1fr) auto minmax(190px, 1fr);
    align-items: center;
    gap: 0.75rem;
  }

  .now-playing {
    display: flex;
    align-items: center;
    gap: 0.7rem;
    min-width: 0;
  }
  .now-link {
    display: flex;
    align-items: center;
    gap: 0.7rem;
    min-width: 0;
    background: transparent;
    border: none;
    padding: 0.15rem 0.35rem 0.15rem 0;
    border-radius: 8px;
    text-align: left;
    cursor: pointer;
    color: inherit;
    transition: background 0.12s;
  }
  .now-link:hover {
    background: rgba(96, 165, 250, 0.08);
  }
  .state-dot {
    width: 9px;
    height: 9px;
    border-radius: 999px;
    background: #475569;
    flex-shrink: 0;
  }
  .state-dot.playing {
    background: #22c55e;
    box-shadow: 0 0 8px rgba(34, 197, 94, 0.75);
  }
  .state-dot.preview {
    background: #f59e0b;
    box-shadow: 0 0 8px rgba(245, 158, 11, 0.75);
  }
  .now-clock {
    font-size: 1.2rem;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    letter-spacing: -0.015em;
    color: #f8fafc;
    line-height: 1.1;
    white-space: nowrap;
  }
  .now-meta {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 0.08rem;
  }
  .now-show {
    font-size: 0.82rem;
    font-weight: 600;
    color: #93c5fd;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .now-sub {
    font-size: 0.72rem;
    color: var(--muted, #8c96ad);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    font-variant-numeric: tabular-nums;
  }

  .transport {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.32rem;
  }
  #btn-play {
    min-width: 90px;
    justify-content: center;
  }

  .utilities {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    flex-wrap: wrap;
    gap: 0.35rem;
  }
  .speed-group {
    display: inline-flex;
    background: #0e131d;
    border: 1px solid #262f42;
    border-radius: 8px;
    padding: 2px;
    gap: 1px;
  }
  .speed-btn {
    background: transparent;
    border: none;
    border-radius: 6px;
    padding: 0.22rem 0.42rem;
    font-size: 0.74rem;
    font-weight: 600;
    color: var(--muted, #8c96ad);
    cursor: pointer;
    line-height: 1.2;
  }
  .speed-btn:hover { color: #e8ecf5; }
  .speed-btn.active {
    background: rgba(96, 165, 250, 0.2);
    color: #93c5fd;
  }

  .notice-row {
    display: none;
    font-size: 0.76rem;
    color: #93c5fd;
    line-height: 1.3;
    padding-top: 0.05rem;
  }
  .notice-row.visible {
    display: block;
  }

  @media (max-width: 960px) {
    .dock-bar {
      grid-template-columns: 1fr auto;
      gap: 0.5rem 0.75rem;
    }
    .utilities {
      grid-column: 1 / -1;
      justify-content: space-between;
    }
  }

  @media (max-width: 600px) {
    .dock-inner {
      padding: 0.5rem 0.75rem 0.55rem;
    }
    .dock-bar {
      grid-template-columns: 1fr;
    }
    .transport {
      justify-content: flex-start;
      flex-wrap: wrap;
    }
    .skip-wide {
      display: none;
    }
  }
`);

export class OtrPlayerDock extends HTMLElement {
  private root: ShadowRoot;
  private initialized = false;
  private lastPlaying: boolean | null = null;
  private lastDotState: 'preview' | 'playing' | 'paused' | null = null;

  private dotEl!: HTMLElement;
  private clockEl!: HTMLElement;
  private showEl!: HTMLElement;
  private subEl!: HTMLElement;
  private playBtn!: HTMLButtonElement;
  private noticeEl!: HTMLElement;
  private timelineEl!: OtrTimeline;
  private zoomBtn!: HTMLButtonElement;
  private trimToggleBtn!: HTMLButtonElement;
  private trimDrawerEl!: HTMLDivElement;
  private trimStartValEl!: HTMLElement;
  private trimEndValEl!: HTMLElement;
  private trimDurValEl!: HTMLElement;
  private speedBtns: HTMLButtonElement[] = [];

  private onPlayback = (e: Event) => this.syncPlayback((e as CustomEvent<PlaybackSnapshot>).detail);
  private onState = () => this.syncState();
  private onTrim = () => this.syncTrim();

  constructor() {
    super();
    this.root = this.attachShadow({ mode: 'open' });
    this.root.adoptedStyleSheets = [sharedStyles, dockSheet];
  }

  connectedCallback(): void {
    if (!this.initialized) {
      this.renderShell();
      this.bindEvents();
      this.initialized = true;
    }
    playerController.addEventListener('playback', this.onPlayback);
    playerController.addEventListener('state', this.onState);
    playerController.addEventListener('trim', this.onTrim);
    this.syncState();
    this.syncTrim();
  }

  disconnectedCallback(): void {
    playerController.removeEventListener('playback', this.onPlayback);
    playerController.removeEventListener('state', this.onState);
    playerController.removeEventListener('trim', this.onTrim);
  }

  private renderShell(): void {
    this.root.innerHTML = `
      <div class="dock-inner">
        <div class="trim-drawer" id="trim-drawer">
          <div class="trim-grid">
            <div class="trim-point">
              <div class="trim-head">
                <span class="trim-label">Clip In</span>
                <span class="trim-val" id="trim-start-val">--:--:--</span>
              </div>
              <div class="group">
                <button class="btn sm" data-trim="start:-10">-10s</button>
                <button class="btn sm" data-trim="start:-1">-1s</button>
                <button class="btn sm" data-trim="start:1">+1s</button>
                <button class="btn sm" data-trim="start:10">+10s</button>
                <button class="btn sm" id="btn-mark-in">Set</button>
              </div>
            </div>

            <div class="trim-point">
              <div class="trim-head">
                <span class="trim-label">Clip Out</span>
                <span class="trim-val" id="trim-end-val">--:--:--</span>
              </div>
              <div class="group">
                <button class="btn sm" data-trim="end:-10">-10s</button>
                <button class="btn sm" data-trim="end:-1">-1s</button>
                <button class="btn sm" data-trim="end:1">+1s</button>
                <button class="btn sm" data-trim="end:10">+10s</button>
                <button class="btn sm" id="btn-mark-out">Set</button>
              </div>
            </div>

            <div class="trim-point">
              <div class="trim-head">
                <span class="trim-label">Export (max 60m)</span>
                <span class="trim-val" id="trim-dur-val">00:00</span>
              </div>
              <div class="group">
                <button class="btn sm" id="btn-preview-clip">${iconPlay} Preview</button>
                <button class="btn sm primary" id="btn-dl-ogg">${iconDownload} .ogg</button>
                <button class="btn sm amber" id="btn-dl-mp3">${iconDownload} .mp3</button>
                <button class="btn sm" id="btn-trim-close" title="Close trimmer">✕</button>
              </div>
            </div>
          </div>
        </div>

        <otr-timeline compact></otr-timeline>

        <div class="dock-bar">
          <div class="now-playing">
            <button type="button" class="now-link" id="btn-open-listen" title="Open Listen view">
              <span class="state-dot" id="state-dot"></span>
              <span class="now-clock" id="dock-clock">--:--:--</span>
              <span class="now-meta">
                <span class="now-show" id="dock-show">No station loaded</span>
                <span class="now-sub" id="dock-sub"></span>
              </span>
            </button>
          </div>

          <div class="transport">
            <button class="btn sm skip-wide" data-skip="-300" title="Back 5 minutes">-5m</button>
            <button class="btn sm" data-skip="-30" title="Back 30 seconds">-30s</button>
            <button class="btn sm" data-skip="-10" title="Back 10 seconds (←)">-10s</button>
            <button class="btn sm primary" id="btn-play" title="Play / Pause (Space)">${iconPlay} Play</button>
            <button class="btn sm" data-skip="10" title="Forward 10 seconds (→)">+10s</button>
            <button class="btn sm" data-skip="30" title="Forward 30 seconds">+30s</button>
            <button class="btn sm skip-wide" data-skip="300" title="Forward 5 minutes">+5m</button>
          </div>

          <div class="utilities">
            <div class="speed-group" role="group" aria-label="Playback speed">
              ${SPEEDS.map((s) => `<button type="button" class="speed-btn ${s === 1 ? 'active' : ''}" data-speed="${s}">${s}×</button>`).join('')}
            </div>
            <button class="btn sm" id="btn-zoom" title="Toggle zoomed vs 24h timeline">Zoomed</button>
            <button class="btn sm" id="btn-copy-link" title="Copy timestamp link">${iconLink}</button>
            <button class="btn sm amber" id="btn-trim-toggle" title="Trim & export audio clip">${iconScissors} Trim</button>
          </div>
        </div>

        <div class="notice-row" id="dock-notice"></div>
      </div>
    `;

    this.dotEl = this.root.querySelector<HTMLElement>('#state-dot')!;
    this.clockEl = this.root.querySelector<HTMLElement>('#dock-clock')!;
    this.showEl = this.root.querySelector<HTMLElement>('#dock-show')!;
    this.subEl = this.root.querySelector<HTMLElement>('#dock-sub')!;
    this.playBtn = this.root.querySelector<HTMLButtonElement>('#btn-play')!;
    this.noticeEl = this.root.querySelector<HTMLElement>('#dock-notice')!;
    this.timelineEl = this.root.querySelector<OtrTimeline>('otr-timeline')!;
    this.zoomBtn = this.root.querySelector<HTMLButtonElement>('#btn-zoom')!;
    this.trimToggleBtn = this.root.querySelector<HTMLButtonElement>('#btn-trim-toggle')!;
    this.trimDrawerEl = this.root.querySelector<HTMLDivElement>('#trim-drawer')!;
    this.trimStartValEl = this.root.querySelector<HTMLElement>('#trim-start-val')!;
    this.trimEndValEl = this.root.querySelector<HTMLElement>('#trim-end-val')!;
    this.trimDurValEl = this.root.querySelector<HTMLElement>('#trim-dur-val')!;
    this.speedBtns = Array.from(this.root.querySelectorAll<HTMLButtonElement>('[data-speed]'));
  }

  private bindEvents(): void {
    this.timelineEl.addEventListener('seek', (e: Event) => {
      const ms = (e as CustomEvent<{ ms: number }>).detail.ms;
      playerController.seek(ms, playerController.getSnapshot().playing);
    });
    this.timelineEl.addEventListener('trim-change', (e: Event) => {
      const { startMs, endMs } = (e as CustomEvent<{ startMs: number; endMs: number }>).detail;
      playerController.setTrimRange(startMs, endMs);
    });

    this.root.querySelector('#btn-open-listen')!.addEventListener('click', () => {
      if (window.location.pathname !== '/listen' && window.location.pathname !== '/') {
        navigateTo(this, '/listen');
      } else {
        playerController.locatePlayhead();
      }
    });

    this.playBtn.addEventListener('click', () => playerController.togglePlay());

    this.root.querySelectorAll<HTMLButtonElement>('[data-skip]').forEach((b) => {
      b.addEventListener('click', () => playerController.skipBy(Number(b.dataset.skip)));
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-speed]').forEach((b) => {
      b.addEventListener('click', () => playerController.setPlaybackRate(Number(b.dataset.speed)));
    });

    this.root.querySelector('#btn-zoom')!.addEventListener('click', () => playerController.toggleZoom());
    this.root.querySelector('#btn-copy-link')!.addEventListener('click', () => playerController.copyDeepLink());
    this.root.querySelector('#btn-trim-toggle')!.addEventListener('click', () => playerController.toggleTrimMode());
    this.root.querySelector('#btn-trim-close')!.addEventListener('click', () => playerController.toggleTrimMode());

    this.root.querySelectorAll<HTMLButtonElement>('[data-trim]').forEach((b) => {
      b.addEventListener('click', () => {
        const [which, delta] = b.dataset.trim!.split(':');
        playerController.nudgeTrim(which as 'start' | 'end', Number(delta));
      });
    });

    this.root.querySelector('#btn-mark-in')!.addEventListener('click', () => playerController.markTrimToPlayhead('start'));
    this.root.querySelector('#btn-mark-out')!.addEventListener('click', () => playerController.markTrimToPlayhead('end'));
    this.root.querySelector('#btn-preview-clip')!.addEventListener('click', () => playerController.previewClip());
    this.root.querySelector('#btn-dl-ogg')!.addEventListener('click', () => playerController.downloadClip('ogg'));
    this.root.querySelector('#btn-dl-mp3')!.addEventListener('click', () => playerController.downloadClip('mp3'));
  }

  private syncState(): void {
    const tl = playerController.timeline;
    const snap = playerController.getSnapshot();

    this.zoomBtn.textContent = playerController.zoomed ? 'Zoomed' : '24h';

    for (const b of this.speedBtns) {
      b.classList.toggle('active', Number(b.dataset.speed) === snap.playbackRate);
    }

    if (tl) {
      this.timelineEl.setState({
        timezone: tl.timezone,
        dayStartMs: Date.parse(tl.day_start_utc),
        dayEndMs: Date.parse(tl.day_end_utc),
        chunks: tl.chunks,
        showBlocks: tl.show_blocks,
        zoomed: playerController.zoomed,
      });
    }

    this.syncPlayback(snap);
  }

  private syncTrim(): void {
    const tl = playerController.timeline;
    this.trimToggleBtn.classList.toggle('active', playerController.trimEnabled);

    if (
      playerController.trimEnabled &&
      tl &&
      playerController.trimStartMs != null &&
      playerController.trimEndMs != null
    ) {
      this.trimDrawerEl.style.display = 'block';
      this.trimStartValEl.textContent = formatClock(playerController.trimStartMs, tl.timezone, true);
      this.trimEndValEl.textContent = formatClock(playerController.trimEndMs, tl.timezone, true);
      this.trimDurValEl.textContent = formatDuration(
        (playerController.trimEndMs - playerController.trimStartMs) / 1000,
      );
    } else {
      this.trimDrawerEl.style.display = 'none';
    }

    if (tl) {
      this.timelineEl.setState({
        trimEnabled: playerController.trimEnabled,
        trimStartMs: playerController.trimStartMs,
        trimEndMs: playerController.trimEndMs,
      });
    }
  }

  private syncPlayback(snap: PlaybackSnapshot): void {
    const tl = playerController.timeline;
    if (tl && snap.playheadMs != null) {
      this.clockEl.textContent = formatClock(snap.playheadMs, tl.timezone, true);
      const showName = snap.currentChunk?.show_name || 'Recorded Broadcast';
      this.showEl.textContent = `${tl.station.name} · ${showName}`;
      this.subEl.textContent = `${tl.date} · ${tl.timezone}`;
    } else if (tl) {
      this.clockEl.textContent = '--:--:--';
      this.showEl.textContent = tl.station.name;
      this.subEl.textContent = `${tl.date} · ${tl.timezone}`;
    } else {
      this.clockEl.textContent = '--:--:--';
      this.showEl.textContent = 'Loading player…';
      this.subEl.textContent = '';
    }

    if (this.lastPlaying !== snap.playing) {
      this.lastPlaying = snap.playing;
      this.playBtn.innerHTML = snap.playing ? `${iconPause} Pause` : `${iconPlay} Play`;
    }

    const nextDot = snap.previewing ? 'preview' : snap.playing ? 'playing' : 'paused';
    if (this.lastDotState !== nextDot) {
      this.lastDotState = nextDot;
      this.dotEl.className = `state-dot ${nextDot === 'paused' ? '' : nextDot}`;
    }

    if (this.noticeEl.textContent !== snap.notice) {
      this.noticeEl.textContent = snap.notice;
      this.noticeEl.classList.toggle('visible', Boolean(snap.notice));
    }

    if (tl) {
      this.timelineEl.setState({ playheadMs: snap.playheadMs });
    }
  }
}

customElements.define('otr-player-dock', OtrPlayerDock);
