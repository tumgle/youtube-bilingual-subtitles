export const PLAYER_TOGGLE_HOST_ID = 'yt-sub-player-toggle-host';
export const PLAYER_TOGGLE_ATTR = 'data-yt-sub-player-toggle';

export const PLAYER_TOGGLE_LABEL_ON = '双语字幕：已开启（点击关闭）';
export const PLAYER_TOGGLE_LABEL_OFF = '双语字幕：已关闭（点击开启）';

export interface PlayerToggleCallbacks {
  onToggle: (nextEnabled: boolean) => void;
}

export interface PlayerToggleOptions {
  doc?: Document;
  observerCtor?: typeof MutationObserver;
  scheduleMicrotask?: (fn: () => void) => void;
}

export const TOGGLE_SHADOW_CSS = `
:host {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  vertical-align: top;
  width: 48px;
  height: 100%;
  min-height: 48px;
  flex-shrink: 0;
}

*, *::before, *::after {
  box-sizing: border-box;
}

.toggle-btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 48px;
  padding: 0;
  margin: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
  transition: background 0.16s ease, transform 0.12s ease, opacity 0.18s ease;
}

.toggle-btn:hover {
  background: rgba(255, 255, 255, 0.14);
}

.toggle-btn:active {
  transform: scale(0.92);
}

.toggle-btn:focus-visible {
  outline: 2px solid #60a5fa;
  outline-offset: -3px;
}

.toggle-icon {
  width: 24px;
  height: 24px;
  display: block;
  overflow: visible;
  filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.65));
  transition: opacity 0.18s ease, transform 0.16s ease;
}

.toggle-btn:hover .toggle-icon {
  transform: scale(1.04);
}

.toggle-btn.is-off .toggle-icon {
  opacity: 0.72;
}

.toggle-btn.is-off:hover .toggle-icon {
  opacity: 0.92;
}

.frame {
  fill: rgba(15, 23, 42, 0.5);
  stroke: url(#ytSubFrameGrad);
  stroke-width: 1.85;
  transition: fill 0.18s ease, stroke 0.18s ease;
}

.bar-orig {
  fill: #ffffff;
  transition: fill 0.18s ease, opacity 0.18s ease;
}

.bar-trans {
  fill: url(#ytSubGoldGrad);
  transition: fill 0.18s ease, opacity 0.18s ease;
}

.off-slash {
  opacity: 0;
  transform-box: fill-box;
  transform-origin: center;
  transform: scale(0.85);
  transition: opacity 0.18s ease, transform 0.18s ease;
}

.slash-casing {
  stroke: rgba(15, 23, 42, 0.62);
  stroke-width: 3.4;
  stroke-linecap: round;
}

.slash-line {
  stroke: rgba(255, 255, 255, 0.92);
  stroke-width: 1.9;
  stroke-linecap: round;
}

.toggle-btn.is-off .frame {
  fill: rgba(15, 23, 42, 0.26);
  stroke: rgba(255, 255, 255, 0.62);
  stroke-width: 1.75;
}

.toggle-btn.is-off .bar-orig {
  fill: rgba(255, 255, 255, 0.6);
}

.toggle-btn.is-off .bar-trans {
  fill: rgba(255, 255, 255, 0.44);
}

.toggle-btn.is-off .off-slash {
  opacity: 1;
  transform: scale(1);
}
`;

// Crisp bilingual subtitle mark: rounded subtitle frame with white original line & warm-gold translation line
export const TOGGLE_ICON_SVG = `<svg class="toggle-icon" viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false">
  <defs>
    <linearGradient id="ytSubFrameGrad" x1="2" y1="4" x2="22" y2="20" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#38bdf8" />
      <stop offset="100%" stop-color="#3b82f6" />
    </linearGradient>
    <linearGradient id="ytSubGoldGrad" x1="5" y1="13" x2="19" y2="16" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#fde047" />
      <stop offset="100%" stop-color="#f59e0b" />
    </linearGradient>
  </defs>
  <rect class="frame" x="2.25" y="4.25" width="19.5" height="15.5" rx="3.75" />
  <rect class="bar-orig" x="5.5" y="8.35" width="13" height="2.4" rx="1.2" />
  <rect class="bar-trans" x="5.5" y="13.25" width="8.4" height="2.4" rx="1.2" />
  <rect class="bar-trans" x="15.1" y="13.25" width="3.4" height="2.4" rx="1.2" />
  <g class="off-slash">
    <line class="slash-casing" x1="4.4" y1="19.6" x2="19.6" y2="4.4" />
    <line class="slash-line" x1="4.4" y1="19.6" x2="19.6" y2="4.4" />
  </g>
</svg>`;

/**
 * Find the direct child of `.ytp-left-controls` that our toggle should sit immediately after:
 * prefers `.ytp-chapter-container` (e.g. "Intro >"), then `.ytp-time-display`, else null (append).
 */
export function findLeftControlsAnchorChild(
  leftControls: ParentNode & { children: ArrayLike<Element> },
): Element | null {
  let chapterChild: Element | null = null;
  let timeChild: Element | null = null;

  const children = leftControls.children;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (
      !chapterChild &&
      (child.classList?.contains('ytp-chapter-container') ||
        child.querySelector?.('.ytp-chapter-container'))
    ) {
      chapterChild = child;
    }
    if (
      !timeChild &&
      (child.classList?.contains('ytp-time-display') || child.querySelector?.('.ytp-time-display'))
    ) {
      timeChild = child;
    }
  }

  return chapterChild ?? timeChild ?? null;
}

/**
 * Ensure `host` is inserted once inside `leftControls` right after the chapter/time anchor.
 * Returns true if the DOM was mutated, false if already in the exact target slot.
 */
export function ensureTogglePosition(
  leftControls: HTMLElement,
  host: HTMLElement,
): boolean {
  const anchor = findLeftControlsAnchorChild(leftControls);
  if (anchor) {
    if (host.parentElement === leftControls && anchor.nextSibling === host) {
      return false;
    }
    leftControls.insertBefore(host, anchor.nextSibling);
    return true;
  }

  if (host.parentElement === leftControls && host.nextSibling === null) {
    return false;
  }
  leftControls.appendChild(host);
  return true;
}

export class PlayerControlToggle {
  private readonly doc: Document;
  private readonly observerCtor: typeof MutationObserver | undefined;
  private readonly scheduleFn: (fn: () => void) => void;
  private readonly callbacks: PlayerToggleCallbacks;

  private readonly host: HTMLSpanElement;
  private readonly shadow: ShadowRoot;
  private readonly buttonEl: HTMLButtonElement;

  private enabled = true;
  private watching = false;
  private ensureScheduled = false;
  private retryTimer: number | null = null;

  private observedPlayer: HTMLElement | null = null;
  private observedPlayerParent: HTMLElement | null = null;
  private observedWatchFlexy: HTMLElement | null = null;

  private playerObserver: MutationObserver | null = null;
  private playerParentObserver: MutationObserver | null = null;
  private watchFlexyObserver: MutationObserver | null = null;

  constructor(callbacks: PlayerToggleCallbacks, options: PlayerToggleOptions = {}) {
    this.callbacks = callbacks;
    this.doc = options.doc ?? document;
    this.observerCtor =
      options.observerCtor ?? (typeof MutationObserver !== 'undefined' ? MutationObserver : undefined);
    this.scheduleFn = options.scheduleMicrotask ?? ((fn) => queueMicrotask(fn));

    this.host = this.doc.createElement('span');
    this.host.id = PLAYER_TOGGLE_HOST_ID;
    this.host.setAttribute(PLAYER_TOGGLE_ATTR, '1');
    this.host.style.display = 'inline-flex';
    this.host.style.alignItems = 'center';
    this.host.style.justifyContent = 'center';
    this.host.style.verticalAlign = 'top';
    this.host.style.width = '48px';
    this.host.style.height = '100%';
    this.host.style.minHeight = '48px';
    this.host.style.marginLeft = '2px';
    this.host.style.flexShrink = '0';
    this.host.style.position = 'relative';
    this.host.style.zIndex = '2';

    this.shadow = this.host.attachShadow({ mode: 'open' });

    const style = this.doc.createElement('style');
    style.textContent = TOGGLE_SHADOW_CSS;
    this.shadow.appendChild(style);

    this.buttonEl = this.doc.createElement('button');
    this.buttonEl.type = 'button';
    this.buttonEl.className = 'toggle-btn is-on';
    this.buttonEl.setAttribute('aria-pressed', 'true');
    this.buttonEl.innerHTML = TOGGLE_ICON_SVG;
    this.shadow.appendChild(this.buttonEl);

    const stopPlayerBubble = (e: Event) => {
      e.stopPropagation();
    };
    for (const evtName of ['mousedown', 'mouseup', 'pointerdown', 'dblclick']) {
      this.buttonEl.addEventListener(evtName, stopPlayerBubble);
      this.host.addEventListener(evtName, stopPlayerBubble);
    }

    this.buttonEl.addEventListener('click', (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      const next = !this.enabled;
      this.setEnabled(next);
      this.callbacks.onToggle(next);
      // Release focus after pointer clicks so Spacebar keeps controlling YouTube playback
      if ((e as MouseEvent).detail > 0) {
        this.buttonEl.blur?.();
      }
    });

    this.renderState();
  }

  setEnabled(enabled: boolean): void {
    this.enabled = Boolean(enabled);
    this.renderState();
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  isMounted(): boolean {
    return Boolean(this.host.isConnected);
  }

  getHost(): HTMLSpanElement {
    return this.host;
  }

  getButton(): HTMLButtonElement {
    return this.buttonEl;
  }

  startWatching(): void {
    this.watching = true;
    const mounted = this.ensureMounted();
    this.syncObservers();
    if (!mounted) {
      this.startMountRetry();
    }
  }

  stopWatching(): void {
    this.watching = false;
    this.ensureScheduled = false;
    this.clearMountRetry();
    this.disconnectObservers();
    this.removeStrayDuplicates();
    this.host.remove();
  }

  /**
   * Ensure a single toggle button exists in `#movie_player .ytp-left-controls` right after
   * the chapter / time controls. Safe to call repeatedly on SPA/fullscreen/theater updates.
   */
  ensureMounted(): boolean {
    this.removeStrayDuplicates();

    const leftControls = this.findLeftControls();
    if (!leftControls) {
      return false;
    }

    ensureTogglePosition(leftControls, this.host);
    this.clearMountRetry();
    if (this.watching) {
      this.syncObservers();
    }
    return true;
  }

  private renderState(): void {
    this.buttonEl.classList.toggle('is-on', this.enabled);
    this.buttonEl.classList.toggle('is-off', !this.enabled);
    this.buttonEl.setAttribute('aria-pressed', String(this.enabled));
    const label = this.enabled ? PLAYER_TOGGLE_LABEL_ON : PLAYER_TOGGLE_LABEL_OFF;
    this.buttonEl.title = label;
    this.buttonEl.setAttribute('aria-label', label);
  }

  private findPlayer(): HTMLElement | null {
    return (
      this.doc.getElementById('movie_player') ||
      this.doc.querySelector<HTMLElement>('.html5-video-player')
    );
  }

  private findLeftControls(): HTMLElement | null {
    const player = this.findPlayer();
    if (player) {
      const inPlayer = player.querySelector<HTMLElement>('.ytp-left-controls');
      if (inPlayer) return inPlayer;
    }
    return this.doc.querySelector<HTMLElement>('.ytp-left-controls');
  }

  private removeStrayDuplicates(): void {
    const existing = this.doc.querySelectorAll(
      `[${PLAYER_TOGGLE_ATTR}="1"], #${PLAYER_TOGGLE_HOST_ID}`,
    );
    for (let i = 0; i < existing.length; i++) {
      const el = existing[i];
      if (el !== this.host) {
        el.remove();
      }
    }
  }

  private scheduleEnsureMounted(): void {
    if (!this.watching || this.ensureScheduled) return;
    this.ensureScheduled = true;
    this.scheduleFn(() => {
      this.ensureScheduled = false;
      if (!this.watching) return;
      const mounted = this.ensureMounted();
      if (!mounted) {
        this.startMountRetry();
      }
    });
  }

  private syncObservers(): void {
    if (!this.observerCtor || !this.watching) return;

    const player = this.findPlayer();
    if (player !== this.observedPlayer) {
      this.playerObserver?.disconnect();
      this.playerObserver = null;
      this.observedPlayer = player;
      if (player) {
        this.playerObserver = new this.observerCtor(() => this.scheduleEnsureMounted());
        this.playerObserver.observe(player, { childList: true, subtree: true });
      }
    }

    const playerParent = player?.parentElement ?? null;
    if (playerParent !== this.observedPlayerParent) {
      this.playerParentObserver?.disconnect();
      this.playerParentObserver = null;
      this.observedPlayerParent = playerParent;
      if (playerParent) {
        this.playerParentObserver = new this.observerCtor(() => this.scheduleEnsureMounted());
        this.playerParentObserver.observe(playerParent, { childList: true });
      }
    }

    const watchFlexy = this.doc.querySelector<HTMLElement>('ytd-watch-flexy');
    if (watchFlexy !== this.observedWatchFlexy) {
      this.watchFlexyObserver?.disconnect();
      this.watchFlexyObserver = null;
      this.observedWatchFlexy = watchFlexy;
      if (watchFlexy) {
        this.watchFlexyObserver = new this.observerCtor(() => this.scheduleEnsureMounted());
        this.watchFlexyObserver.observe(watchFlexy, {
          attributes: true,
          attributeFilter: ['theater', 'fullscreen'],
        });
      }
    }
  }

  private disconnectObservers(): void {
    this.playerObserver?.disconnect();
    this.playerObserver = null;
    this.observedPlayer = null;

    this.playerParentObserver?.disconnect();
    this.playerParentObserver = null;
    this.observedPlayerParent = null;

    this.watchFlexyObserver?.disconnect();
    this.watchFlexyObserver = null;
    this.observedWatchFlexy = null;
  }

  private startMountRetry(): void {
    if (this.retryTimer !== null || !this.watching) return;
    let attempts = 0;
    const step = () => {
      this.retryTimer = null;
      if (!this.watching) return;
      if (this.ensureMounted()) {
        this.syncObservers();
        return;
      }
      attempts++;
      if (attempts < 40) {
        this.retryTimer = setTimeout(step, 200) as unknown as number;
      }
    };
    this.retryTimer = setTimeout(step, 200) as unknown as number;
  }

  private clearMountRetry(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }
}
