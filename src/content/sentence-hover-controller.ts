import { SENTENCE_HOVER_DELAY_MS } from '../shared/constants';

export interface HoverSentenceTarget<TMeta = unknown> {
  sentenceId: string;
  meta: TMeta;
}

export interface SentenceHoverControllerOptions<TMeta = unknown> {
  hoverDelayMs?: number;
  /** True only when sentence hover translation is active (e.g. extensionEnabled && displayMode === 'original'). */
  isActiveMode: () => boolean;
  /** True when the word-lookup popover (hover or pinned) is currently open. */
  isLookupPopoverOpen: () => boolean;
  /** True only when the user manually enabled hover-to-lookup-word in settings (default false). */
  isHoverLookupEnabled?: () => boolean;
  onTriggerSentence: (target: HoverSentenceTarget<TMeta>) => void;
  onCancelAndHide: () => void;
}

/**
 * Coordinates sidebar sentence-row hover translation timing:
 * - Only fires in original-only display mode.
 * - Waits `hoverDelayMs` (default 400ms) so fast sweeps across rows never flash.
 * - Hides & cancels immediately on row leave.
 * - Mutually exclusive with the word-lookup popover and phrase drag selection.
 */
export class SentenceHoverController<TMeta = unknown> {
  private readonly hoverDelayMs: number;
  private readonly opts: SentenceHoverControllerOptions<TMeta>;

  private dragging = false;
  private hoveredRowTarget: HoverSentenceTarget<TMeta> | null = null;
  private hoveredWordSentenceId: string | null = null;
  private pendingTarget: HoverSentenceTarget<TMeta> | null = null;
  private activeSentenceId: string | null = null;
  private hoverTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(opts: SentenceHoverControllerOptions<TMeta>) {
    this.opts = opts;
    this.hoverDelayMs = opts.hoverDelayMs ?? SENTENCE_HOVER_DELAY_MS;
  }

  getActiveSentenceId(): string | null {
    return this.activeSentenceId;
  }

  setDragging(dragging: boolean): void {
    this.dragging = dragging;
    if (dragging) {
      this.cancelAndReset();
    }
  }

  onRowEnter(target: HoverSentenceTarget<TMeta>): void {
    this.hoveredRowTarget = target;
    this.clearTimer();
    this.pendingTarget = null;

    if (
      !this.opts.isActiveMode() ||
      this.dragging ||
      this.opts.isLookupPopoverOpen() ||
      this.isSuppressedByWordHover(target.sentenceId)
    ) {
      if (this.activeSentenceId !== null) {
        this.activeSentenceId = null;
        this.opts.onCancelAndHide();
      }
      return;
    }

    if (this.activeSentenceId === target.sentenceId) {
      return;
    }

    if (this.activeSentenceId !== null) {
      this.activeSentenceId = null;
      this.opts.onCancelAndHide();
    }

    this.scheduleHoverTrigger(target);
  }

  onRowLeave(sentenceId: string): void {
    if (this.hoveredRowTarget?.sentenceId === sentenceId) {
      this.hoveredRowTarget = null;
    }
    if (this.hoveredWordSentenceId === sentenceId) {
      this.hoveredWordSentenceId = null;
    }
    if (this.pendingTarget?.sentenceId === sentenceId) {
      this.clearTimer();
      this.pendingTarget = null;
    }
    if (this.activeSentenceId === sentenceId) {
      this.activeSentenceId = null;
      this.opts.onCancelAndHide();
    }
  }

  /**
   * Track pointer entering a `.word` span inside a sidebar row.
   * When hoverLookup is OFF (default), hovering a word does NOT suppress sentence translation.
   * When hoverLookup is ON (opt-in), hovering a word suppresses sentence translation in favor of word hover lookup.
   */
  onWordEnter(sentenceId: string): void {
    this.hoveredWordSentenceId = sentenceId;
    if (this.isSuppressedByWordHover(sentenceId)) {
      this.cancelAndReset();
    }
  }

  onWordLeave(sentenceId: string): void {
    if (this.hoveredWordSentenceId === sentenceId) {
      this.hoveredWordSentenceId = null;
    }
    if (
      this.opts.isHoverLookupEnabled?.() &&
      this.hoveredRowTarget?.sentenceId === sentenceId &&
      this.activeSentenceId === null &&
      this.hoverTimer === null &&
      this.opts.isActiveMode() &&
      !this.dragging &&
      !this.opts.isLookupPopoverOpen()
    ) {
      this.scheduleHoverTrigger(this.hoveredRowTarget);
    }
  }

  /** Called whenever a word-lookup popover opens (hover or click/drag) so both never appear together. */
  onLookupPopoverOpened(): void {
    this.cancelAndReset();
  }

  /** Called when switching display mode, video, track, translation source, disabling extension, or scrolling list. */
  onModeOrContextReset(): void {
    this.hoveredRowTarget = null;
    this.hoveredWordSentenceId = null;
    this.cancelAndReset();
  }

  reset(): void {
    this.dragging = false;
    this.hoveredRowTarget = null;
    this.hoveredWordSentenceId = null;
    this.cancelAndReset();
  }

  private isSuppressedByWordHover(sentenceId: string): boolean {
    return Boolean(this.opts.isHoverLookupEnabled?.() && this.hoveredWordSentenceId === sentenceId);
  }

  private scheduleHoverTrigger(target: HoverSentenceTarget<TMeta>): void {
    this.clearTimer();
    this.pendingTarget = target;
    this.hoverTimer = setTimeout(() => {
      this.hoverTimer = null;
      const fired = this.pendingTarget;
      this.pendingTarget = null;
      if (!fired) return;
      if (
        !this.opts.isActiveMode() ||
        this.dragging ||
        this.opts.isLookupPopoverOpen() ||
        this.isSuppressedByWordHover(fired.sentenceId)
      ) {
        return;
      }
      this.activeSentenceId = fired.sentenceId;
      this.opts.onTriggerSentence(fired);
    }, this.hoverDelayMs);
  }

  private cancelAndReset(): void {
    this.clearTimer();
    this.pendingTarget = null;
    const wasActive = this.activeSentenceId !== null;
    this.activeSentenceId = null;
    if (wasActive) {
      this.opts.onCancelAndHide();
    }
  }

  private clearTimer(): void {
    if (this.hoverTimer !== null) {
      clearTimeout(this.hoverTimer);
      this.hoverTimer = null;
    }
  }
}

export interface RectLike {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

export interface TooltipPositionResult {
  left: number;
  top: number;
  maxWidth: number;
  placement: 'below' | 'above';
}

/**
 * Compute fixed viewport coordinates for the sentence translation card so it sits near the
 * hovered row without obscuring the row's text, and flips above when close to the bottom edge
 * of the sidebar panel or viewport.
 */
export function computeSentenceTooltipPosition(params: {
  rowRect: RectLike;
  panelRect: RectLike;
  tooltipSize: { width: number; height: number };
  viewport: { width: number; height: number };
  gap?: number;
  margin?: number;
}): TooltipPositionResult {
  const { rowRect, panelRect, tooltipSize, viewport, gap = 6, margin = 8 } = params;

  const panelW = panelRect.width > 0 ? panelRect.width : rowRect.width || 340;
  const maxWidth = Math.max(180, Math.min(340, Math.floor(panelW - 16), viewport.width - margin * 2));
  const tipW = Math.min(tooltipSize.width || maxWidth, maxWidth);
  const tipH = tooltipSize.height || 44;

  const minLeft = Math.max(margin, panelRect.width > 0 ? panelRect.left + 8 : margin);
  const maxRight = Math.min(
    viewport.width - margin,
    panelRect.width > 0 ? panelRect.right - 8 : viewport.width - margin,
  );
  let left = rowRect.left + 8;
  if (left + tipW > maxRight) {
    left = maxRight - tipW;
  }
  if (left < minLeft) {
    left = minLeft;
  }
  left = Math.max(margin, Math.min(left, viewport.width - tipW - margin));

  const boundTop = Math.max(margin, panelRect.height > 0 ? panelRect.top + 4 : margin);
  const boundBottom = Math.min(
    viewport.height - margin,
    panelRect.height > 0 ? panelRect.bottom - 4 : viewport.height - margin,
  );

  const belowTop = rowRect.bottom + gap;
  const aboveTop = rowRect.top - tipH - gap;

  let placement: 'below' | 'above';
  let top: number;

  if (belowTop + tipH <= boundBottom) {
    placement = 'below';
    top = belowTop;
  } else if (aboveTop >= boundTop) {
    placement = 'above';
    top = aboveTop;
  } else if (aboveTop >= margin) {
    placement = 'above';
    top = aboveTop;
  } else if (belowTop + tipH <= viewport.height - margin) {
    placement = 'below';
    top = belowTop;
  } else {
    const spaceBelow = viewport.height - margin - rowRect.bottom;
    const spaceAbove = rowRect.top - margin;
    if (spaceAbove > spaceBelow) {
      placement = 'above';
      top = Math.max(margin, aboveTop);
    } else {
      placement = 'below';
      top = Math.min(viewport.height - tipH - margin, belowTop);
    }
  }

  return {
    left: Math.round(left),
    top: Math.round(top),
    maxWidth,
    placement,
  };
}
