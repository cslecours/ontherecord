import { html } from 'lit-html';
import type { PlaybackSnapshot } from '../../audio-engine';
import { navigateTo } from '../../dom';
import { iconLink, iconMore, iconPause, iconPlay, iconRadio, iconScissors } from '../../icons';
import { OtrElement } from '../../lib/element';
import { formatClock, formatTimeHover } from '../../lib/format';
import { playerController } from '../../player-controller';
import { createSheet, sharedStyles } from '../../shared-styles';
import dockCSS from './otr-player-dock.css?inline';
import '../listen/otr-timeline';
import type { OtrTimeline } from '../listen/otr-timeline';
import '../listen/otr-trim-drawer';

const SPEEDS = [0.75, 1, 1.25, 1.5, 2];

const dockSheet = createSheet(dockCSS);

export class OtrPlayerDock extends OtrElement {
  static observedAttributes = ['dock-hidden'];

  private lastPlaying: boolean | null = null;
  private lastDotState: 'preview' | 'playing' | 'live' | 'paused' | null = null;
  private lastNoticeText = '';
  private noticeDismissed = false;
  private noticeTimer: number | null = null;
  private toolsOpen = false;
  private speedMenuOpen = false;

  private dockInnerEl!: HTMLElement;
  private dotEl!: HTMLElement;
  private livePillEl!: HTMLElement;
  private clockEl!: HTMLElement;
  private clockLocalEl!: HTMLElement;
  private clockUtcEl!: HTMLElement;
  private clockWrapEl!: HTMLElement;
  private showEl!: HTMLElement;
  private openListenBtn!: HTMLButtonElement;
  private playBtn!: HTMLButtonElement;
  private skipBtns: HTMLButtonElement[] = [];
  private liveToggleBtn!: HTMLButtonElement;
  private toastEl!: HTMLElement;
  private toastTextEl!: HTMLElement;
  private toolsRowEl!: HTMLElement;
  private drawerMetaEl!: HTMLElement;
  private timelineEl!: OtrTimeline;
  private speedBtnEl!: HTMLButtonElement;
  private speedMenuEl!: HTMLElement;
  private speedOptionBtns: HTMLButtonElement[] = [];
  private toolsToggleBtn!: HTMLButtonElement;
  private zoomBtn!: HTMLButtonElement;
  private trimToggleBtn!: HTMLButtonElement;

  constructor() {
    super([sharedStyles, dockSheet]);
  }

  protected renderShell(): void {
    this.renderLit(html`
      <div class="dock-toast" id="dock-toast" role="status" aria-live="polite">
        <span class="toast-text" id="dock-toast-text"></span>
        <button type="button" class="toast-close" id="btn-toast-close" aria-label="Dismiss notice">✕</button>
      </div>

      <div class="dock-inner">
        <otr-trim-drawer></otr-trim-drawer>

        <div class="drawer-tools" id="drawer-tools">
          <div class="drawer-left">
            <span class="drawer-meta" id="drawer-meta"></span>
          </div>
          <div class="drawer-jumps" role="group" aria-label="Extended seek">
            <button type="button" class="jump-btn" data-skip="-300" title="Back 5 minutes">-5m</button>
            <button type="button" class="jump-btn" data-skip="-30" title="Back 30 seconds">-30s</button>
            <span class="jump-sep" aria-hidden="true"></span>
            <button type="button" class="jump-btn" data-skip="30" title="Forward 30 seconds">+30s</button>
            <button type="button" class="jump-btn" data-skip="300" title="Forward 5 minutes">+5m</button>
          </div>
          <div class="drawer-actions">
            <button type="button" class="btn sm" id="btn-zoom" title="Toggle zoomed vs 24h timeline">Zoomed</button>
            <button type="button" class="btn sm" id="btn-copy-link" title="Copy timestamp link">${iconLink} Link</button>
            <button type="button" class="btn sm amber" id="btn-trim-toggle" aria-expanded="false" title="Trim & export audio clip">${iconScissors} Trim</button>
          </div>
        </div>

        <otr-timeline compact></otr-timeline>

        <div class="dock-bar">
          <div class="now-playing">
            <button type="button" class="now-link" id="btn-open-listen" title="Open Listen view">
              <span class="state-dot" id="state-dot"></span>
              <span class="live-pill" id="dock-live-pill">LIVE</span>
              <span class="now-clock-wrap" id="dock-clock-wrap">
                <span class="now-clock" id="dock-clock">--:--:--</span>
                <span class="clock-tip" role="tooltip">
                  <span class="clock-tip-row"><span class="clock-tip-lbl">Local</span><span id="dock-clock-local"></span></span>
                  <span class="clock-tip-row"><span class="clock-tip-lbl">UTC</span><span id="dock-clock-utc"></span></span>
                </span>
              </span>
              <span class="now-show" id="dock-show">No station loaded</span>
            </button>
          </div>

          <div class="transport">
            <button type="button" class="btn sm" data-skip="-10" title="Back 10 seconds (←)">-10s</button>
            <button type="button" class="btn sm primary" id="btn-play" title="Play / Pause (Space)"></button>
            <button type="button" class="btn sm" data-skip="10" title="Forward 10 seconds (→)">+10s</button>
          </div>

          <div class="utilities">
            <button
              type="button"
              class="btn sm dock-live-btn"
              id="btn-dock-live"
              aria-pressed="false"
              title="Listen to current station live in real time"
            >${iconRadio} Live</button>
            <div class="speed-popover">
              <button
                type="button"
                class="btn sm speed-trigger"
                id="btn-speed"
                aria-haspopup="listbox"
                aria-expanded="false"
                aria-controls="speed-menu"
                title="Playback speed"
              >1×</button>
              <div class="speed-menu" id="speed-menu" role="listbox" aria-label="Playback speed">
                ${[...SPEEDS].reverse().map(
                  (s) => html`
                    <button
                      type="button"
                      class=${`speed-opt ${s === 1 ? 'active' : ''}`}
                      role="option"
                      aria-selected=${String(s === 1)}
                      data-speed=${s}
                    >${s}×</button>
                  `,
                )}
              </div>
            </div>
            <button
              type="button"
              class="btn sm"
              id="btn-tools-toggle"
              aria-expanded="false"
              aria-controls="drawer-tools"
              aria-label="More player controls"
              title="More controls (jumps, zoom, copy link, trim)"
            >${iconMore}</button>
          </div>
        </div>
      </div>
    `);

    this.dockInnerEl = this.$('.dock-inner');
    this.dotEl = this.$('#state-dot');
    this.livePillEl = this.$('#dock-live-pill');
    this.clockEl = this.$('#dock-clock');
    this.clockWrapEl = this.$('#dock-clock-wrap');
    this.clockLocalEl = this.$('#dock-clock-local');
    this.clockUtcEl = this.$('#dock-clock-utc');
    this.showEl = this.$('#dock-show');
    this.openListenBtn = this.$<HTMLButtonElement>('#btn-open-listen');
    this.playBtn = this.$<HTMLButtonElement>('#btn-play');
    this.renderLit(html`${iconPlay} Play`, this.playBtn);
    this.skipBtns = this.$all<HTMLButtonElement>('[data-skip]');
    this.liveToggleBtn = this.$<HTMLButtonElement>('#btn-dock-live');
    this.toastEl = this.$('#dock-toast');
    this.toastTextEl = this.$('#dock-toast-text');
    this.toolsRowEl = this.$('#drawer-tools');
    this.drawerMetaEl = this.$('#drawer-meta');
    this.timelineEl = this.$<OtrTimeline>('otr-timeline');
    this.speedBtnEl = this.$<HTMLButtonElement>('#btn-speed');
    this.speedMenuEl = this.$('#speed-menu');
    this.speedOptionBtns = this.$all<HTMLButtonElement>('[data-speed]');
    this.toolsToggleBtn = this.$<HTMLButtonElement>('#btn-tools-toggle');
    this.zoomBtn = this.$<HTMLButtonElement>('#btn-zoom');
    this.trimToggleBtn = this.$<HTMLButtonElement>('#btn-trim-toggle');
    this.syncDockHidden();
  }

  public attributeChangedCallback(name: string): void {
    if (name === 'dock-hidden' && this.dockInnerEl) {
      this.syncDockHidden();
    }
  }

  private syncDockHidden(): void {
    const hidden = this.hasAttribute('dock-hidden');
    this.dockInnerEl.inert = hidden;
    this.dockInnerEl.setAttribute('aria-hidden', String(hidden));
    if (hidden) {
      if (this.speedMenuOpen) {
        this.speedMenuOpen = false;
        this.syncSpeedMenu();
      }
      if (this.toolsOpen) {
        this.toolsOpen = false;
        this.syncTools();
      }
    }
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

      if (target.closest('#btn-toast-close')) {
        this.hideToast(true);
        return;
      }

      if (target.closest('#btn-open-listen')) {
        if (window.location.pathname !== '/listen' && window.location.pathname !== '/') {
          navigateTo(this, '/listen');
        } else {
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
        return;
      }

      if (target.closest('#btn-play')) {
        playerController.togglePlay();
        return;
      }

      if (target.closest('#btn-dock-live')) {
        playerController.toggleLive();
        return;
      }

      const skipBtn = target.closest<HTMLButtonElement>('[data-skip]');
      if (skipBtn) {
        playerController.skipBy(Number(skipBtn.dataset.skip));
        return;
      }

      if (target.closest('#btn-speed')) {
        this.speedMenuOpen = !this.speedMenuOpen;
        this.syncSpeedMenu(this.speedMenuOpen);
        return;
      }

      const speedOpt = target.closest<HTMLButtonElement>('[data-speed]');
      if (speedOpt) {
        playerController.setPlaybackRate(Number(speedOpt.dataset.speed));
        this.speedMenuOpen = false;
        this.syncSpeedMenu();
        this.speedBtnEl.focus();
        return;
      }

      if (target.closest('#btn-tools-toggle')) {
        this.speedMenuOpen = false;
        this.syncSpeedMenu();
        this.toolsOpen = !this.toolsOpen;
        this.syncTools();
      } else if (target.closest('#btn-zoom')) {
        playerController.toggleZoom();
      } else if (target.closest('#btn-copy-link')) {
        playerController.copyDeepLink();
      } else if (target.closest('#btn-trim-toggle')) {
        playerController.toggleTrimMode();
        if (playerController.trimEnabled) {
          this.toolsOpen = false;
          this.syncTools();
        }
      }
    });

    this.speedBtnEl.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        if (!this.speedMenuOpen) {
          this.speedMenuOpen = true;
          this.syncSpeedMenu(true);
        } else {
          this.moveSpeedFocus(e.key === 'ArrowDown' ? 1 : -1);
        }
      }
    });

    this.speedMenuEl.addEventListener('keydown', (e) => {
      if (!this.speedMenuOpen) return;
      switch (e.key) {
        case 'ArrowDown':
          e.preventDefault();
          e.stopPropagation();
          this.moveSpeedFocus(1);
          break;
        case 'ArrowUp':
          e.preventDefault();
          e.stopPropagation();
          this.moveSpeedFocus(-1);
          break;
        case 'Home':
          e.preventDefault();
          e.stopPropagation();
          this.speedOptionBtns[0]?.focus();
          break;
        case 'End':
          e.preventDefault();
          e.stopPropagation();
          this.speedOptionBtns[this.speedOptionBtns.length - 1]?.focus();
          break;
        case ' ':
        case 'Enter': {
          const focused = this.root.activeElement as HTMLButtonElement | null;
          if (focused?.dataset.speed) {
            e.preventDefault();
            e.stopPropagation();
            playerController.setPlaybackRate(Number(focused.dataset.speed));
            this.speedMenuOpen = false;
            this.syncSpeedMenu();
            this.speedBtnEl.focus();
          }
          break;
        }
        case 'Escape':
          e.preventDefault();
          e.stopPropagation();
          this.speedMenuOpen = false;
          this.syncSpeedMenu();
          this.speedBtnEl.focus();
          break;
        case 'Tab':
          this.speedMenuOpen = false;
          this.syncSpeedMenu();
          break;
      }
    });

    window.addEventListener(
      'pointerdown',
      (e) => {
        if (!this.speedMenuOpen) return;
        const path = e.composedPath();
        if (!path.includes(this.speedBtnEl) && !path.includes(this.speedMenuEl)) {
          this.speedMenuOpen = false;
          this.syncSpeedMenu();
        }
      },
      { signal: this.signal },
    );

    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape') {
          if (this.speedMenuOpen) {
            this.speedMenuOpen = false;
            this.syncSpeedMenu();
            this.speedBtnEl.focus();
          } else if (this.toolsOpen) {
            this.toolsOpen = false;
            this.syncTools();
          }
        }
      },
      { signal: this.signal },
    );
  }

  protected onConnect(): void {
    playerController.on('playback', (snap) => this.syncPlayback(snap), this.signal);
    playerController.on('state', () => this.syncState(), this.signal);
    playerController.on('trim', () => this.syncTrim(), this.signal);
    this.syncState();
    this.syncTrim();
    this.syncTools();
  }

  protected onDisconnect(): void {
    if (this.noticeTimer != null) {
      window.clearTimeout(this.noticeTimer);
      this.noticeTimer = null;
    }
  }

  private hideToast(dismissed: boolean): void {
    this.noticeDismissed = dismissed;
    if (this.noticeTimer != null) {
      window.clearTimeout(this.noticeTimer);
      this.noticeTimer = null;
    }
    this.toastEl.classList.remove('visible');
  }

  private syncNotice(notice: string): void {
    if (!notice) {
      this.lastNoticeText = '';
      this.hideToast(false);
      return;
    }
    if (notice === this.lastNoticeText && this.noticeDismissed) {
      return;
    }
    if (notice !== this.lastNoticeText) {
      this.lastNoticeText = notice;
      this.noticeDismissed = false;
      this.toastTextEl.textContent = notice;
      const isErr = /unavailable|unsupported|error|failed/i.test(notice);
      this.toastEl.classList.toggle('is-error', isErr);
      this.toastEl.classList.add('visible');
      if (this.noticeTimer != null) {
        window.clearTimeout(this.noticeTimer);
      }
      this.noticeTimer = window.setTimeout(() => {
        this.noticeTimer = null;
        this.toastEl.classList.remove('visible');
      }, 4500);
    }
  }

  private moveSpeedFocus(delta: number): void {
    const opts = this.speedOptionBtns;
    if (opts.length === 0) return;
    const activeEl = this.root.activeElement as HTMLButtonElement | null;
    let idx = opts.indexOf(activeEl as HTMLButtonElement);
    if (idx < 0) {
      idx = opts.findIndex((b) => b.classList.contains('active'));
    }
    const next = (idx + delta + opts.length) % opts.length;
    opts[next]?.focus();
  }

  private syncSpeedMenu(focusActive = false): void {
    this.speedMenuEl.classList.toggle('open', this.speedMenuOpen);
    this.speedBtnEl.classList.toggle('active', this.speedMenuOpen);
    this.speedBtnEl.setAttribute('aria-expanded', String(this.speedMenuOpen));
    if (this.speedMenuOpen && focusActive) {
      const current =
        this.speedOptionBtns.find((b) => b.classList.contains('active')) ?? this.speedOptionBtns[0];
      current?.focus();
    }
  }

  private syncTools(): void {
    const expandTimeline = this.toolsOpen || playerController.trimEnabled;
    this.toolsRowEl.classList.toggle('open', this.toolsOpen);
    this.toolsToggleBtn.classList.toggle('active', this.toolsOpen || playerController.trimEnabled);
    this.toolsToggleBtn.setAttribute('aria-expanded', String(this.toolsOpen));
    this.timelineEl.toggleAttribute('expanded', expandTimeline);
  }

  private syncState(): void {
    const tl = playerController.timeline;
    const snap = playerController.getSnapshot();

    this.zoomBtn.textContent = playerController.zoomed ? 'Zoomed' : '24h';
    this.speedBtnEl.textContent = `${snap.playbackRate}×`;
    this.speedBtnEl.setAttribute('aria-label', `Playback speed ${snap.playbackRate}×`);
    for (const btn of this.speedOptionBtns) {
      const isActive = Number(btn.dataset.speed) === snap.playbackRate;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
    }

    if (tl) {
      this.timelineEl.setState({
        timezone: tl.timezone,
        dayStartMs: Date.parse(tl.day_start_utc),
        dayEndMs: Date.parse(tl.day_end_utc),
        chunks: tl.chunks,
        showBlocks: tl.show_blocks,
        markers: playerController.getTimelineMarkers(),
        zoomed: playerController.zoomed,
      });
    }

    this.syncPlayback(snap);
  }

  private syncTrim(): void {
    this.trimToggleBtn.classList.toggle('active', playerController.trimEnabled);
    this.trimToggleBtn.setAttribute('aria-expanded', String(playerController.trimEnabled));
    this.syncTools();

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
    const isLive = snap.mode === 'live';

    this.livePillEl.classList.toggle('visible', isLive);
    this.liveToggleBtn.classList.toggle('is-live', isLive);
    this.liveToggleBtn.setAttribute('aria-pressed', String(isLive));
    this.speedBtnEl.disabled = isLive;
    this.trimToggleBtn.disabled = isLive;
    for (const btn of this.skipBtns) {
      btn.disabled = isLive;
    }

    if (isLive) {
      const tz = tl?.timezone || playerController.timezone;
      const nowMs = snap.playheadMs ?? Date.now();
      this.clockEl.textContent = formatClock(nowMs, tz, true);
      const hover = formatTimeHover(nowMs);
      this.clockLocalEl.textContent = hover.local;
      this.clockUtcEl.textContent = hover.utc;
      this.clockWrapEl.classList.add('has-time');

      const stView = playerController.getSelectedStationView();
      const stName =
        stView?.Name || tl?.station.name || playerController.selectedStation || 'Radio';
      const liveShow = stView?.State?.current_show_name || 'Live Radio';
      const stateSuffix =
        snap.liveState === 'connecting'
          ? ' · Connecting…'
          : snap.liveState === 'reconnecting'
            ? ' · Reconnecting…'
            : '';
      const label = `${stName} · ${liveShow}${stateSuffix}`;
      this.showEl.textContent = label;
      this.drawerMetaEl.textContent = 'LIVE';
      this.openListenBtn.title = `${label} (Live)`;
    } else if (tl && snap.playheadMs != null) {
      this.clockEl.textContent = formatClock(snap.playheadMs, tl.timezone, true);
      const hover = formatTimeHover(snap.playheadMs);
      this.clockLocalEl.textContent = hover.local;
      this.clockUtcEl.textContent = hover.utc;
      this.clockWrapEl.classList.add('has-time');
      const showName = snap.currentChunk?.show_name || 'Recorded Broadcast';
      const label = `${tl.station.name} · ${showName}`;
      this.showEl.textContent = label;
      this.drawerMetaEl.textContent = tl.date;
      this.openListenBtn.title = `${label} · ${tl.date}`;
    } else if (tl) {
      this.clockEl.textContent = '--:--:--';
      this.clockLocalEl.textContent = '';
      this.clockUtcEl.textContent = '';
      this.clockWrapEl.classList.remove('has-time');
      this.showEl.textContent = tl.station.name;
      this.drawerMetaEl.textContent = tl.date;
      this.openListenBtn.title = `${tl.station.name} · ${tl.date}`;
    } else {
      this.clockEl.textContent = '--:--:--';
      this.clockLocalEl.textContent = '';
      this.clockUtcEl.textContent = '';
      this.clockWrapEl.classList.remove('has-time');
      this.showEl.textContent = 'Loading player…';
      this.drawerMetaEl.textContent = '';
      this.openListenBtn.title = 'Open Listen view';
    }

    if (this.lastPlaying !== snap.playing) {
      this.lastPlaying = snap.playing;
      this.renderLit(
        html`${snap.playing ? iconPause : iconPlay} ${snap.playing ? 'Pause' : 'Play'}`,
        this.playBtn,
      );
    }

    const nextDot: 'preview' | 'playing' | 'live' | 'paused' = isLive
      ? snap.playing
        ? 'live'
        : 'paused'
      : snap.previewing
        ? 'preview'
        : snap.playing
          ? 'playing'
          : 'paused';
    if (this.lastDotState !== nextDot) {
      this.lastDotState = nextDot;
      this.dotEl.className = `state-dot ${nextDot === 'paused' ? '' : nextDot}`;
    }

    this.syncNotice(snap.notice);

    if (tl) {
      this.timelineEl.setState({ playheadMs: isLive ? null : snap.playheadMs });
    }
  }
}

customElements.define('otr-player-dock', OtrPlayerDock);
