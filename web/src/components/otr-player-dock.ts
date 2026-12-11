import type { PlaybackSnapshot } from '../audio-engine';
import { navigateTo } from '../dom';
import { iconLink, iconPause, iconPlay, iconScissors } from '../icons';
import { OtrElement } from '../lib/element';
import { formatClock } from '../lib/format';
import { playerController } from '../player-controller';
import { createSheet, sharedStyles } from '../shared-styles';
import dockCSS from './otr-player-dock.css?inline';
import './otr-timeline';
import type { OtrTimeline } from './otr-timeline';
import './otr-trim-drawer';

const SPEEDS = [1, 1.25, 1.5, 2];

const dockSheet = createSheet(dockCSS);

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
