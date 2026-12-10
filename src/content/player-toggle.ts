export const PLAYER_TOGGLE_HOST_ID = 'yt-sub-player-toggle-host';
export const PLAYER_TOGGLE_ATTR = 'data-yt-sub-player-toggle';

export interface PlayerToggleCallbacks {
  onToggle: (nextEnabled: boolean) => void;
}

export interface PlayerToggleOptions {
  doc?: Document;
  observerCtor?: typeof MutationObserver;
  scheduleMicrotask?: (fn: () => void) => void;
}

const TOGGLE_SHADOW_CSS = `
:host {
  display: inline-flex;
  align-items: center;
  vertical-align: middle;
  height: 100%;
  flex-shrink: 0;
  font-family: "YouTube Sans", "Roboto", -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif;
}

*, *::before, *::after {
  box-sizing: border-box;
}

.toggle-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 10px 0 7px;
  margin: 0;
  border-radius: 9999px;
  border: 1px solid rgba(255, 255, 255, 0.24);
  background: rgba(24, 24, 28, 0.72);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  color: #ffffff;
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  line-height: 1;
  letter-spacing: 0.01em;
  white-space: nowrap;
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.55);
  transition: background 0.15s ease, border-color 0.15s ease, opacity 0.15s ease, transform 0.1s ease;
}

.toggle-btn:hover {
  background: rgba(36, 36, 44, 0.88);
  border-color: rgba(255, 255, 255, 0.42);
}

.toggle-btn:active {
  transform: scale(0.97);
}

.toggle-btn:focus-visible {
  outline: 2px solid #60a5fa;
  outline-offset: 2px;
}

.toggle-btn.is-off {
  background: rgba(24, 24, 28, 0.52);
  border-color: rgba(255, 255, 255, 0.15);
  color: rgba(255, 255, 255, 0.72);
}

.toggle-btn.is-off:hover {
  background: rgba(32, 32, 38, 0.72);
  border-color: rgba(255, 255, 255, 0.28);
  color: rgba(255, 255, 255, 0.9);
}

.brand-icon {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: filter 0.15s ease, opacity 0.15s ease;
}

.toggle-btn.is-off .brand-icon {
  filter: grayscale(1);
  opacity: 0.62;
}

.label {
  font-size: 12px;
  font-weight: 600;
}

.state-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 6px;
  border-radius: 9999px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.04em;
  background: rgba(34, 197, 94, 0.24);
  color: #86efac;
}

.state-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #4ade80;
  box-shadow: 0 0 6px rgba(74, 222, 128, 0.75);
}

.toggle-btn.is-off .state-pill {
  background: rgba(255, 255, 255, 0.12);
  color: rgba(255, 255, 255, 0.65);
}

.toggle-btn.is-off .state-dot {
  background: rgba(255, 255, 255, 0.45);
  box-shadow: none;
}
`;

// Inline SVG matching this extension's own icon (public/icons/icon128.png)
const BRAND_ICON_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">
  <defs>
    <linearGradient id="ytSubToggleBg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#e52d27" />
      <stop offset="100%" stop-color="#b91c3a" />
    </linearGradient>
  </defs>
  <rect x="1" y="1" width="22" height="22" rx="5.5" fill="url(#ytSubToggleBg)" />
  <rect x="4.5" y="6.2" width="15" height="3.1" rx="0.8" fill="#ffffff" />
  <rect x="4.5" y="11.2" width="10.2" height="2.8" rx="0.7" fill="#fde047" />
  <rect x="16.1" y="11.2" width="3.4" height="2.8" rx="0.7" fill="#fde047" />
  <rect x="4.5" y="15.8" width="12.6" height="2.4" rx="0.7" fill="#ffffff" />
</svg>`;

/**
 * Find the direct child of `.ytp-left-controls` that our toggle should sit immediately after:
 * prefers `.ytp-chapter-container` (e.g. "Intro >"), then `.ytp-time-display`, else null (append).
 */
export function findLeftControlsAnchorChild(leftControls: ParentNode & { children: ArrayLike<Element> }): Element | null {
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
  private readonly stateTextEl: HTMLSpanElement;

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
    this.host.style.verticalAlign = 'middle';
    this.host.style.height = '100%';
    this.host.style.marginLeft = '8px';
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

    const iconWrap = this.doc.createElement('span');
    iconWrap.className = 'brand-icon';
    iconWrap.innerHTML = BRAND_ICON_SVG;

    const labelEl = this.doc.createElement('span');
    labelEl.className = 'label';
    labelEl.textContent = '双语';

    const statePill = this.doc.createElement('span');
    statePill.className = 'state-pill';

    const stateDot = this.doc.createElement('span');
    stateDot.className = 'state-dot';

    this.stateTextEl = this.doc.createElement('span');
    this.stateTextEl.className = 'state-text';
    this.stateTextEl.textContent = 'ON';

    statePill.append(stateDot, this.stateTextEl);
    this.buttonEl.append(iconWrap, labelEl, statePill);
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
    this.stateTextEl.textContent = this.enabled ? 'ON' : 'OFF';
    const label = this.enabled
      ? '双语字幕插件：已开启（点击关闭）'
      : '双语字幕插件：已关闭（点击开启）';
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
