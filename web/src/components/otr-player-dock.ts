import type { PlaybackSnapshot } from '../audio-engine';
import { navigateTo } from '../dom';
import { iconLink, iconPause, iconPlay, iconScissors } from '../icons';
import { OtrElement } from '../lib/element';
import { formatClock } from '../lib/format';
import { playerController } from '../player-controller';
import { createSheet, sharedStyles } from '../shared-styles';
import './otr-timeline';
import type { OtrTimeline } from './otr-timeline';
import './otr-trim-drawer';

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
    border-top: 1px solid var(--border, #262f42);
    box-shadow: 0 -10px 30px rgba(0, 0, 0, 0.45);
  }

  .dock-inner {
    max-width: 1180px;
    margin: 0 auto;
    padding: 0.55rem 1.25rem 0.65rem;
    display: grid;
    gap: 0.45rem;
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
    background: var(--green, #22c55e);
    box-shadow: 0 0 8px rgba(34, 197, 94, 0.75);
  }
  .state-dot.preview {
    background: var(--amber, #f59e0b);
    box-shadow: 0 0 8px rgba(245, 158, 11, 0.75);
  }
  .now-clock {
    font-size: 1.2rem;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    letter-spacing: -0.015em;
    color: var(--text-strong, #f8fafc);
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
    color: var(--accent-soft, #93c5fd);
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
    background: var(--surface-deep, #0e131d);
    border: 1px solid var(--border, #262f42);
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
  .speed-btn:hover { color: var(--text, #e8ecf5); }
  .speed-btn.active {
    background: rgba(96, 165, 250, 0.2);
    color: var(--accent-soft, #93c5fd);
  }

  .notice-row {
    display: none;
    font-size: 0.76rem;
    color: var(--accent-soft, #93c5fd);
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

export class OtrPlayerDock extends OtrElement {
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
  private speedBtns: HTMLButtonElement[] = [];

  constructor() {
    super([sharedStyles, dockSheet]);
  }

  protected renderShell(): void {
    this.root.innerHTML = `
      <div class="dock-inner">
        <otr-trim-drawer></otr-trim-drawer>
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
            <button type="button" class="btn sm skip-wide" data-skip="-300" title="Back 5 minutes">-5m</button>
            <button type="button" class="btn sm" data-skip="-30" title="Back 30 seconds">-30s</button>
            <button type="button" class="btn sm" data-skip="-10" title="Back 10 seconds (←)">-10s</button>
            <button type="button" class="btn sm primary" id="btn-play" title="Play / Pause (Space)">${iconPlay} Play</button>
            <button type="button" class="btn sm" data-skip="10" title="Forward 10 seconds (→)">+10s</button>
            <button type="button" class="btn sm" data-skip="30" title="Forward 30 seconds">+30s</button>
            <button type="button" class="btn sm skip-wide" data-skip="300" title="Forward 5 minutes">+5m</button>
          </div>

          <div class="utilities">
            <div class="speed-group" role="group" aria-label="Playback speed">
              ${SPEEDS.map((s) => `<button type="button" class="speed-btn ${s === 1 ? 'active' : ''}" data-speed="${s}">${s}×</button>`).join('')}
            </div>
            <button type="button" class="btn sm" id="btn-zoom" title="Toggle zoomed vs 24h timeline">Zoomed</button>
            <button type="button" class="btn sm" id="btn-copy-link" title="Copy timestamp link" aria-label="Copy timestamp link">${iconLink}</button>
            <button type="button" class="btn sm amber" id="btn-trim-toggle" title="Trim & export audio clip">${iconScissors} Trim</button>
          </div>
        </div>

        <div class="notice-row" id="dock-notice" role="status" aria-live="polite"></div>
      </div>
    `;

    this.dotEl = this.$('#state-dot');
    this.clockEl = this.$('#dock-clock');
    this.showEl = this.$('#dock-show');
    this.subEl = this.$('#dock-sub');
    this.playBtn = this.$<HTMLButtonElement>('#btn-play');
    this.noticeEl = this.$('#dock-notice');
    this.timelineEl = this.$<OtrTimeline>('otr-timeline');
    this.zoomBtn = this.$<HTMLButtonElement>('#btn-zoom');
    this.trimToggleBtn = this.$<HTMLButtonElement>('#btn-trim-toggle');
    this.speedBtns = this.$all<HTMLButtonElement>('[data-speed]');
  }

  protected bindEvents(): void {
    this.timelineEl.addEventListener('seek', (e: Event) => {
      const ms = (e as CustomEvent<{ ms: number }>).detail.ms;
      playerController.seek(ms, playerController.getSnapshot().playing);
    });
    this.timelineEl.addEventListener('trim-change', (e: Event) => {
      const { startMs, endMs } = (e as CustomEvent<{ startMs: number; endMs: number }>).detail;
      playerController.setTrimRange(startMs, endMs);
    });

    this.root.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      if (target.closest('#btn-open-listen')) {
        if (window.location.pathname !== '/listen' && window.location.pathname !== '/') {
          navigateTo(this, '/listen');
        } else {
          playerController.locatePlayhead();
        }
        return;
      }

      if (target.closest('#btn-play')) {
        playerController.togglePlay();
        return;
      }

      const skipBtn = target.closest<HTMLButtonElement>('[data-skip]');
      if (skipBtn) {
        playerController.skipBy(Number(skipBtn.dataset.skip));
        return;
      }

      const speedBtn = target.closest<HTMLButtonElement>('[data-speed]');
      if (speedBtn) {
        playerController.setPlaybackRate(Number(speedBtn.dataset.speed));
        return;
      }

      if (target.closest('#btn-zoom')) {
        playerController.toggleZoom();
      } else if (target.closest('#btn-copy-link')) {
        playerController.copyDeepLink();
      } else if (target.closest('#btn-trim-toggle')) {
        playerController.toggleTrimMode();
      }
    });
  }

  protected onConnect(): void {
    playerController.on('playback', (snap) => this.syncPlayback(snap), this.signal);
    playerController.on('state', () => this.syncState(), this.signal);
    playerController.on('trim', () => this.syncTrim(), this.signal);
    this.syncState();
    this.syncTrim();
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
    this.trimToggleBtn.classList.toggle('active', playerController.trimEnabled);

    if (playerController.timeline) {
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
