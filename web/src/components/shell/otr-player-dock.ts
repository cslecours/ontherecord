import { html } from 'lit-html';
import type { PlaybackSnapshot } from '../../audio-engine';
import { navigateTo, onOtrEvent } from '../../dom';
import { iconLink, iconMore, iconPause, iconPlay, iconRadio, iconScissors } from '../../icons';
import { appPathname } from '../../lib/base';
import { OtrElement } from '../../lib/element';
import { describePlaybackDisplay, type PlaybackDotState } from '../../player/playback-display';
import { playerController } from '../../player-controller';
import { createSheet, sharedStyles } from '../../shared-styles';
import dockCSS from './otr-player-dock.css?inline';
import '../listen/otr-speed-menu';
import type { OtrSpeedMenu } from '../listen/otr-speed-menu';
import '../listen/otr-timeline';
import type { OtrTimeline } from '../listen/otr-timeline';
import '../listen/otr-trim-drawer';

const dockSheet = createSheet(dockCSS);

export class OtrPlayerDock extends OtrElement {
  static observedAttributes = ['dock-hidden'];

  private lastPlaying: boolean | null = null;
  private lastDotState: PlaybackDotState | null = null;
  private lastNoticeText = '';
  private noticeDismissed = false;
  private noticeTimer: number | null = null;
  private toolsOpen = false;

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
  private speedMenuEl!: OtrSpeedMenu;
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
            <otr-speed-menu align="right"></otr-speed-menu>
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
    this.speedMenuEl = this.$<OtrSpeedMenu>('otr-speed-menu');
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
      this.speedMenuEl.close();
      if (this.toolsOpen) {
        this.toolsOpen = false;
        this.syncTools();
      }
    }
  }

  protected bindEvents(): void {
    onOtrEvent(this.timelineEl, 'seek', ({ ms }) => {
      playerController.seek(ms, playerController.getSnapshot().playing);
    });
    onOtrEvent(this.timelineEl, 'trim-change', ({ startMs, endMs }) => {
      playerController.setTrimRange(startMs, endMs);
    });
    onOtrEvent(this.speedMenuEl, 'speed-change', ({ rate }) => {
      playerController.setPlaybackRate(rate);
    });

    this.root.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      if (target.closest('#btn-toast-close')) {
        this.hideToast(true);
        return;
      }

      if (target.closest('#btn-open-listen')) {
        const cur = appPathname();
        if (cur !== '/listen' && cur !== '/') {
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

      if (target.closest('#btn-tools-toggle')) {
        this.speedMenuEl.close();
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
  }

  protected onConnect(): void {
    window.addEventListener(
      'keydown',
      (e) => {
        if (
          e.key === 'Escape' &&
          !e.defaultPrevented &&
          !this.speedMenuEl.isOpen &&
          this.toolsOpen
        ) {
          this.toolsOpen = false;
          this.syncTools();
        }
      },
      { signal: this.signal },
    );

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
    this.speedMenuEl.rate = snap.playbackRate;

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
    const display = describePlaybackDisplay({
      snap,
      timeline: tl,
      stationView: playerController.getSelectedStationView(),
      selectedStation: playerController.selectedStation,
      fallbackTimezone: playerController.timezone,
    });

    this.livePillEl.classList.toggle('visible', display.isLive);
    this.liveToggleBtn.classList.toggle('is-live', display.isLive);
    this.liveToggleBtn.setAttribute('aria-pressed', String(display.isLive));
    this.speedMenuEl.disabled = display.isLive;
    this.trimToggleBtn.disabled = display.isLive;
    for (const btn of this.skipBtns) {
      btn.disabled = display.isLive;
    }

    this.clockEl.textContent = display.clockText;
    this.clockLocalEl.textContent = display.clockLocal;
    this.clockUtcEl.textContent = display.clockUtc;
    this.clockWrapEl.classList.toggle('has-time', display.hasTime);
    this.showEl.textContent = display.showText;
    this.drawerMetaEl.textContent = display.dockMetaText;
    this.openListenBtn.title = display.dockTitle;

    if (this.lastPlaying !== snap.playing) {
      this.lastPlaying = snap.playing;
      this.renderLit(
        html`${snap.playing ? iconPause : iconPlay} ${snap.playing ? 'Pause' : 'Play'}`,
        this.playBtn,
      );
    }

    if (this.lastDotState !== display.dotState) {
      this.lastDotState = display.dotState;
      this.dotEl.className = `state-dot ${display.dotState === 'paused' ? '' : display.dotState}`;
    }

    this.syncNotice(snap.notice);

    if (tl) {
      this.timelineEl.setState({ playheadMs: display.isLive ? null : snap.playheadMs });
    }
  }
}

customElements.define('otr-player-dock', OtrPlayerDock);
