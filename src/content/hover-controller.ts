import { HOVER_CLOSE_GRACE_MS, HOVER_LOOKUP_DELAY_MS } from '../shared/constants';

export interface HoverWordTarget<TMeta = unknown> {
  key: string;
  meta: TMeta;
}

export interface HoverLookupControllerOptions<TMeta = unknown> {
  hoverDelayMs?: number;
  closeGraceMs?: number;
  enabled?: boolean;
  isPinnedPopoverOpen: () => boolean;
  isHoverPopoverOpen: () => boolean;
  isHoverPopoverLoading?: () => boolean;
  onTriggerLookup: (target: HoverWordTarget<TMeta>) => void;
  onCancelLookup: () => void;
  onCloseHoverPopover: () => void;
}

/**
 * Coordinates word-hover lookup timing, grace-period auto-close when moving
 * between a word and the popover, drag-selection suppression, and request cancellation
 * when hovering onto a different word.
 */
export class HoverLookupController<TMeta = unknown> {
  private readonly hoverDelayMs: number;
  private readonly closeGraceMs: number;
  private readonly opts: HoverLookupControllerOptions<TMeta>;

  private enabled: boolean;
  private dragging = false;
  private insidePopover = false;
  private pendingTarget: HoverWordTarget<TMeta> | null = null;
  private activeHoverKey: string | null = null;

  private hoverTimer: ReturnType<typeof setTimeout> | null = null;
  private closeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(opts: HoverLookupControllerOptions<TMeta>) {
    this.opts = opts;
    this.hoverDelayMs = opts.hoverDelayMs ?? HOVER_LOOKUP_DELAY_MS;
    this.closeGraceMs = opts.closeGraceMs ?? HOVER_CLOSE_GRACE_MS;
    this.enabled = opts.enabled ?? true;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.clearHoverTimer();
      this.pendingTarget = null;
      if (this.opts.isHoverPopoverOpen() && !this.opts.isPinnedPopoverOpen()) {
        this.clearCloseTimer();
        this.activeHoverKey = null;
        this.opts.onCloseHoverPopover();
      }
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setDragging(dragging: boolean): void {
    this.dragging = dragging;
    if (dragging) {
      this.clearHoverTimer();
      this.pendingTarget = null;
    }
  }

  onWordEnter(target: HoverWordTarget<TMeta>): void {
    if (!this.enabled || this.dragging || this.opts.isPinnedPopoverOpen()) {
      return;
    }

    // Moving onto a word cancels any pending grace-period close timer
    this.clearCloseTimer();

    // If re-entering the same word whose hover popover is already open, keep it open
    if (this.activeHoverKey === target.key && this.opts.isHoverPopoverOpen()) {
      this.clearHoverTimer();
      this.pendingTarget = null;
      return;
    }

    // Switching to another word cancels any in-flight lookup for the previous word.
    // If the popover is currently showing the cancelled word's loading spinner, close it immediately
    // so it can never get stuck on a stale "正在查询释义..." state.
    if (this.activeHoverKey && this.activeHoverKey !== target.key) {
      this.opts.onCancelLookup();
      if (this.opts.isHoverPopoverLoading?.()) {
        this.activeHoverKey = null;
        this.opts.onCloseHoverPopover();
      }
    }

    this.clearHoverTimer();
    this.pendingTarget = target;
    this.hoverTimer = setTimeout(() => {
      this.hoverTimer = null;
      if (!this.enabled || this.dragging || this.opts.isPinnedPopoverOpen()) {
        this.pendingTarget = null;
        return;
      }
      const fired = this.pendingTarget;
      this.pendingTarget = null;
      if (!fired) return;

      this.activeHoverKey = fired.key;
      this.opts.onTriggerLookup(fired);
    }, this.hoverDelayMs);
  }

  onWordLeave(key: string): void {
    if (this.pendingTarget?.key === key) {
      this.clearHoverTimer();
      this.pendingTarget = null;
    }

    if (
      this.opts.isHoverPopoverOpen() &&
      !this.opts.isPinnedPopoverOpen() &&
      !this.insidePopover
    ) {
      this.scheduleClose();
    }
  }

  onPopoverEnter(): void {
    this.insidePopover = true;
    this.clearCloseTimer();
  }

  onPopoverLeave(): void {
    this.insidePopover = false;
    if (
      this.opts.isHoverPopoverOpen() &&
      !this.opts.isPinnedPopoverOpen() &&
      !this.pendingTarget
    ) {
      this.scheduleClose();
    }
  }

  /**
   * Called when user clicks a word, drags a phrase, or Shift+clicks to pin the popover.
   */
  onClickOrPin(): void {
    this.clearHoverTimer();
    this.clearCloseTimer();
    this.pendingTarget = null;
    this.activeHoverKey = null;
    this.insidePopover = false;
  }

  /**
   * Called whenever the popover closes (via Esc, outside click, SPA nav, etc.).
   */
  onPopoverClosed(): void {
    this.clearCloseTimer();
    this.activeHoverKey = null;
    this.insidePopover = false;
  }

  reset(): void {
    this.clearHoverTimer();
    this.clearCloseTimer();
    this.dragging = false;
    this.insidePopover = false;
    this.pendingTarget = null;
    this.activeHoverKey = null;
  }

  private scheduleClose(): void {
    this.clearCloseTimer();
    this.closeTimer = setTimeout(() => {
      this.closeTimer = null;
      if (this.insidePopover || this.pendingTarget || this.opts.isPinnedPopoverOpen()) {
        return;
      }
      if (this.opts.isHoverPopoverOpen()) {
        this.activeHoverKey = null;
        this.opts.onCloseHoverPopover();
      }
    }, this.closeGraceMs);
  }

  private clearHoverTimer(): void {
    if (this.hoverTimer !== null) {
      clearTimeout(this.hoverTimer);
      this.hoverTimer = null;
    }
  }

  private clearCloseTimer(): void {
    if (this.closeTimer !== null) {
      clearTimeout(this.closeTimer);
      this.closeTimer = null;
    }
  }
}
