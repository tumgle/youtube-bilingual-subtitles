import { findActiveSentenceIndex } from '../shared/segmenter';
import type { Sentence } from '../shared/types';

export type PlaybackAction = 'prev' | 'next' | 'replay' | 'toggleLoop' | 'toggleAutoPause';

export interface VideoLike {
  currentTime: number;
  paused: boolean;
  play: () => Promise<void> | void;
  pause: () => void;
  addEventListener: (type: string, listener: EventListenerOrEventListenerObject) => void;
  removeEventListener: (type: string, listener: EventListenerOrEventListenerObject) => void;
  requestVideoFrameCallback?: (cb: () => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
}

export interface PlaybackControllerCallbacks {
  onToggleLoop: (enabled: boolean) => void;
  onToggleAutoPause: (enabled: boolean) => void;
  onSeekSentence: (sentence: Sentence) => void;
}

const END_EPSILON_SEC = 0.04;

/**
 * Determine if a keyboard event originated inside an editable field (input, textarea,
 * YouTube search box, comment contenteditable, Shadow DOM textbox, etc.).
 */
export function isEditableEventTarget(event: {
  target?: EventTarget | null;
  composedPath?: () => EventTarget[];
}): boolean {
  const nodes: EventTarget[] = [];
  if (typeof event.composedPath === 'function') {
    nodes.push(...event.composedPath());
  }
  if (event.target && !nodes.includes(event.target)) {
    nodes.push(event.target);
  }

  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    const el = node as Partial<HTMLElement>;
    const tag = (el.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      return true;
    }
    if (el.isContentEditable) {
      return true;
    }
    if (typeof el.getAttribute === 'function') {
      const ce = el.getAttribute('contenteditable');
      if (ce !== null && ce.toLowerCase() !== 'false') {
        return true;
      }
      const role = el.getAttribute('role');
      if (role === 'textbox' || role === 'searchbox' || role === 'combobox') {
        return true;
      }
    }
  }
  return false;
}

/**
 * Map a keyboard event to a learning playback action (A/D/S/R/Q), returning null if ignored.
 */
export function mapKeyToPlaybackAction(
  event: {
    key: string;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
    target?: EventTarget | null;
    composedPath?: () => EventTarget[];
  },
  shortcutsEnabled: boolean,
): PlaybackAction | null {
  if (!shortcutsEnabled) return null;
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  if (isEditableEventTarget(event)) return null;

  switch (event.key.toLowerCase()) {
    case 'a':
      return 'prev';
    case 'd':
      return 'next';
    case 's':
      return 'replay';
    case 'r':
      return 'toggleLoop';
    case 'q':
      return 'toggleAutoPause';
    default:
      return null;
  }
}

/**
 * Frame-accurate single-sentence loop & per-sentence auto-pause controller.
 * Uses `video.requestVideoFrameCallback` when available, falling back to `requestAnimationFrame`.
 * Runs ONLY while the video is playing and loop or auto-pause is enabled.
 */
export class PlaybackController {
  private callbacks: PlaybackControllerCallbacks;
  private video: VideoLike | null = null;
  private sentences: Sentence[] = [];

  private loopEnabled = false;
  private autoPauseEnabled = false;
  private trackedIdx = -1;
  private lastAutoPausedIdx = -1;

  private monitoring = false;
  private rvfcHandle: number | null = null;
  private rafHandle: number | null = null;

  private readonly onVideoPlay = () => {
    this.syncTrackedFromVideo(false);
    this.ensureMonitorState();
  };

  private readonly onVideoPause = () => {
    this.stopMonitor();
  };

  private readonly onVideoSeeked = () => {
    this.syncTrackedFromVideo(true);
    this.ensureMonitorState();
  };

  constructor(callbacks: PlaybackControllerCallbacks) {
    this.callbacks = callbacks;
  }

  attachVideo(video: VideoLike | null): void {
    if (this.video === video) return;
    this.stopMonitor();

    if (this.video) {
      this.video.removeEventListener('play', this.onVideoPlay);
      this.video.removeEventListener('pause', this.onVideoPause);
      this.video.removeEventListener('ended', this.onVideoPause);
      this.video.removeEventListener('seeked', this.onVideoSeeked);
    }

    this.video = video;
    if (this.video) {
      this.video.addEventListener('play', this.onVideoPlay);
      this.video.addEventListener('pause', this.onVideoPause);
      this.video.addEventListener('ended', this.onVideoPause);
      this.video.addEventListener('seeked', this.onVideoSeeked);
      this.ensureMonitorState();
    }
  }

  setSentences(sentences: Sentence[]): void {
    this.sentences = sentences;
    this.trackedIdx = -1;
    this.lastAutoPausedIdx = -1;
    this.syncTrackedFromVideo(true);
    this.ensureMonitorState();
  }

  setLoopEnabled(enabled: boolean): void {
    this.loopEnabled = enabled;
    if (enabled) {
      this.syncTrackedFromVideo(false);
    }
    this.ensureMonitorState();
  }

  setAutoPauseEnabled(enabled: boolean): void {
    this.autoPauseEnabled = enabled;
    if (!enabled) {
      this.lastAutoPausedIdx = -1;
    } else {
      this.syncTrackedFromVideo(false);
    }
    this.ensureMonitorState();
  }

  /**
   * Explicitly lock tracking to a sentence (e.g. user clicked a subtitle row or pressed A/D/S).
   */
  onManualJumpToSentence(index: number): void {
    if (index >= 0 && index < this.sentences.length) {
      this.trackedIdx = index;
      this.lastAutoPausedIdx = -1;
    }
  }

  getTrackedIndex(): number {
    return this.trackedIdx;
  }

  isMonitoring(): boolean {
    return this.monitoring;
  }

  handleAction(action: PlaybackAction): void {
    if (action === 'toggleLoop') {
      const next = !this.loopEnabled;
      this.setLoopEnabled(next);
      this.callbacks.onToggleLoop(next);
      return;
    }
    if (action === 'toggleAutoPause') {
      const next = !this.autoPauseEnabled;
      this.setAutoPauseEnabled(next);
      this.callbacks.onToggleAutoPause(next);
      return;
    }

    if (this.sentences.length === 0) return;

    const currentIdx = this.resolveCurrentIndex();
    let targetIdx = currentIdx;

    if (action === 'prev') {
      targetIdx = currentIdx > 0 ? currentIdx - 1 : 0;
    } else if (action === 'next') {
      targetIdx = currentIdx < this.sentences.length - 1 ? currentIdx + 1 : this.sentences.length - 1;
    } else if (action === 'replay') {
      targetIdx = currentIdx >= 0 ? currentIdx : 0;
    }

    const sentence = this.sentences[targetIdx];
    if (!sentence) return;

    this.onManualJumpToSentence(targetIdx);
    this.callbacks.onSeekSentence(sentence);
  }

  /**
   * Evaluate one playback tick against the active sentence boundary (exported for precise unit testing).
   */
  checkBoundaryTick(): 'looped' | 'auto_paused' | 'none' {
    if (!this.video || this.video.paused || this.sentences.length === 0) {
      return 'none';
    }
    if (!this.loopEnabled && !this.autoPauseEnabled) {
      return 'none';
    }

    const t = this.video.currentTime;

    // Ensure trackedIdx is initialized
    if (this.trackedIdx < 0 || this.trackedIdx >= this.sentences.length) {
      const idx = findActiveSentenceIndex(this.sentences, t);
      if (idx === -1) return 'none';
      this.trackedIdx = idx;
    }

    const tracked = this.sentences[this.trackedIdx];
    if (!tracked) return 'none';

    // Single-sentence loop: jump back to tracked.start when reaching tracked.end
    if (this.loopEnabled) {
      if (t >= tracked.end - END_EPSILON_SEC) {
        this.video.currentTime = tracked.start;
        return 'looped';
      }
      return 'none';
    }

    // Per-sentence auto-pause
    if (this.autoPauseEnabled) {
      // If we previously auto-paused at this sentence and the user pressed Space to continue,
      // wait until playback advances into a different sentence before arming auto-pause again.
      if (this.lastAutoPausedIdx === this.trackedIdx) {
        const liveIdx = findActiveSentenceIndex(this.sentences, t);
        if (liveIdx !== -1 && liveIdx !== this.trackedIdx) {
          this.trackedIdx = liveIdx;
          this.lastAutoPausedIdx = -1;
        } else {
          return 'none';
        }
      }

      const active = this.sentences[this.trackedIdx];
      if (active && t >= active.end - END_EPSILON_SEC) {
        this.lastAutoPausedIdx = this.trackedIdx;
        this.video.pause();
        return 'auto_paused';
      }
    }

    return 'none';
  }

  destroy(): void {
    this.attachVideo(null);
    this.sentences = [];
    this.trackedIdx = -1;
    this.lastAutoPausedIdx = -1;
  }

  private resolveCurrentIndex(): number {
    if (this.video) {
      const idx = findActiveSentenceIndex(this.sentences, this.video.currentTime);
      if (idx !== -1) return idx;
    }
    return this.trackedIdx >= 0 ? this.trackedIdx : 0;
  }

  private syncTrackedFromVideo(clearAutoPauseLock: boolean): void {
    if (!this.video || this.sentences.length === 0) return;
    const idx = findActiveSentenceIndex(this.sentences, this.video.currentTime);
    if (idx !== -1) {
      if (idx !== this.trackedIdx) {
        this.trackedIdx = idx;
        if (clearAutoPauseLock) {
          this.lastAutoPausedIdx = -1;
        }
      } else if (clearAutoPauseLock) {
        this.lastAutoPausedIdx = -1;
      }
    }
  }

  private ensureMonitorState(): void {
    const shouldRun =
      Boolean(this.video && !this.video.paused) &&
      this.sentences.length > 0 &&
      (this.loopEnabled || this.autoPauseEnabled);

    if (shouldRun && !this.monitoring) {
      this.startMonitor();
    } else if (!shouldRun && this.monitoring) {
      this.stopMonitor();
    }
  }

  private startMonitor(): void {
    if (this.monitoring || !this.video) return;
    this.monitoring = true;

    const tick = () => {
      if (!this.monitoring || !this.video) return;
      this.rvfcHandle = null;
      this.rafHandle = null;

      const outcome = this.checkBoundaryTick();
      if (outcome === 'auto_paused' || !this.monitoring || this.video.paused) {
        this.stopMonitor();
        return;
      }
      this.scheduleNextTick(tick);
    };

    this.scheduleNextTick(tick);
  }

  private scheduleNextTick(tick: () => void): void {
    if (!this.video) return;
    if (typeof this.video.requestVideoFrameCallback === 'function') {
      this.rvfcHandle = this.video.requestVideoFrameCallback(tick);
    } else if (typeof requestAnimationFrame === 'function') {
      this.rafHandle = requestAnimationFrame(tick);
    }
  }

  private stopMonitor(): void {
    this.monitoring = false;
    if (this.rvfcHandle !== null && this.video?.cancelVideoFrameCallback) {
      try {
        this.video.cancelVideoFrameCallback(this.rvfcHandle);
      } catch {
        // ignore
      }
      this.rvfcHandle = null;
    }
    if (this.rafHandle !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.rafHandle);
      this.rafHandle = null;
    }
  }
}
