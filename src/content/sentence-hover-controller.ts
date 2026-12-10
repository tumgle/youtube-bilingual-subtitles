import { SENTENCE_HOVER_DELAY_MS } from '../shared/constants';

export interface HoverSentenceTarget<TMeta = unknown> {
  sentenceId: string;
  meta: TMeta;
}

export interface HoverWordInfo {
  key: string;
  term: string;
}

export interface SentenceHoverControllerOptions<TMeta = unknown> {
  hoverDelayMs?: number;
  /** True only when sentence hover translation is active (e.g. extensionEnabled && displayMode === 'original'). */
  isActiveMode: () => boolean;
  /** True when the word-lookup popover (hover or pinned) is currently open. */
  isLookupPopoverOpen: () => boolean;
  /** True only when the user manually enabled hover-to-lookup-word in settings (default false). */
  isHoverLookupEnabled?: () => boolean;
  onTriggerSentence: (target: HoverSentenceTarget<TMeta>, word: HoverWordInfo | null) => void;
  /**
   * Called when the tooltip is ALREADY visible for the hovered row and the pointer moves
   * between words (or between a word and empty space) inside the SAME row.
   * Updates only the top word-gloss section without re-requesting the sentence translation.
   */
  onActiveWordChange?: (target: HoverSentenceTarget<TMeta>, word: HoverWordInfo | null) => void;
  onCancelAndHide: () => void;
}

/**
 * Coordinates sidebar sentence-row hover translation timing:
 * - Only fires in original-only display mode.
 * - Waits `hoverDelayMs` (default 400ms) so fast sweeps across rows never flash.
 * - Hides & cancels immediately on row leave.
 * - Tracks hovered word inside the active row so moving across words in the same row
 *   updates only the word gloss without re-requesting sentence translation.
 * - Mutually exclusive with the word-lookup popover and phrase drag selection.
 */
export class SentenceHoverController<TMeta = unknown> {
  private readonly hoverDelayMs: number;
  private readonly opts: SentenceHoverControllerOptions<TMeta>;

  private dragging = false;
  private hoveredRowTarget: HoverSentenceTarget<TMeta> | null = null;
  private hoveredWordSentenceId: string | null = null;
  private hoveredWordInfo: HoverWordInfo | null = null;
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

  getHoveredWord(): HoverWordInfo | null {
    return this.hoveredWordInfo;
  }

  setDragging(dragging: boolean): void {
    this.dragging = dragging;
    if (dragging) {
      this.cancelAndReset();
    }
  }

  onRowEnter(target: HoverSentenceTarget<TMeta>): void {
    this.hoveredRowTarget = target;
    if (this.hoveredWordSentenceId !== target.sentenceId) {
      this.hoveredWordSentenceId = null;
      this.hoveredWordInfo = null;
    }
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
      this.hoveredWordInfo = null;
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
   * - When hoverLookup is OFF (default): hovering a word does NOT suppress sentence translation;
   *   if the row tooltip is already open, immediately notify `onActiveWordChange` to update only
   *   the word gloss without re-requesting sentence translation.
   * - When hoverLookup is ON (opt-in): hovering a word suppresses sentence translation in favor
   *   of the full hover-lookup popover.
   */
  onWordEnter(sentenceId: string, word?: HoverWordInfo): void {
    this.hoveredWordSentenceId = sentenceId;
    this.hoveredWordInfo = word ?? null;

    if (this.isSuppressedByWordHover(sentenceId)) {
      this.cancelAndReset();
      return;
    }

    if (
      this.activeSentenceId === sentenceId &&
      this.hoveredRowTarget?.sentenceId === sentenceId &&
      this.opts.isActiveMode() &&
      !this.dragging &&
      !this.opts.isLookupPopoverOpen()
    ) {
      this.opts.onActiveWordChange?.(this.hoveredRowTarget, this.hoveredWordInfo);
    }
  }

  onWordLeave(sentenceId: string, wordKey?: string): void {
    if (
      this.hoveredWordSentenceId === sentenceId &&
      (!wordKey || !this.hoveredWordInfo || this.hoveredWordInfo.key === wordKey)
    ) {
      this.hoveredWordSentenceId = null;
      this.hoveredWordInfo = null;
    } else {
      return;
    }

    if (this.opts.isHoverLookupEnabled?.()) {
      if (
        this.hoveredRowTarget?.sentenceId === sentenceId &&
        this.activeSentenceId === null &&
        this.hoverTimer === null &&
        this.opts.isActiveMode() &&
        !this.dragging &&
        !this.opts.isLookupPopoverOpen()
      ) {
        this.scheduleHoverTrigger(this.hoveredRowTarget);
      }
      return;
    }

    if (
      this.activeSentenceId === sentenceId &&
      this.hoveredRowTarget?.sentenceId === sentenceId &&
      this.opts.isActiveMode() &&
      !this.dragging &&
      !this.opts.isLookupPopoverOpen()
    ) {
      this.opts.onActiveWordChange?.(this.hoveredRowTarget, null);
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
    this.hoveredWordInfo = null;
    this.cancelAndReset();
  }

  reset(): void {
    this.dragging = false;
    this.hoveredRowTarget = null;
    this.hoveredWordSentenceId = null;
    this.hoveredWordInfo = null;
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
      const activeWord =
        this.hoveredWordSentenceId === fired.sentenceId ? this.hoveredWordInfo : null;
      this.opts.onTriggerSentence(fired, activeWord);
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
  placement: 'left' | 'below' | 'above';
}

const LR_SIDE_GAP = 12;
const LR_MIN_LEFT_SPACE = 240;
const LR_MAX_WIDTH = 400;

/**
 * Compute fixed viewport coordinates for the LR-style sentence translation card:
 * - Default (when not fullscreen and sidebar sits on the right with room to its left):
 *   place to the LEFT of the sidebar (`12px` gap between card's right edge and sidebar's left edge),
 *   top-aligned with the hovered row, clamped vertically inside the viewport (never pushed below the row).
 * - Fallback (fullscreen or sidebar not positioned to the right of the video):
 *   place below or above the hovered row without obscuring its text.
 */
export function computeSentenceTooltipPosition(params: {
  rowRect: RectLike;
  panelRect: RectLike;
  tooltipSize: { width: number; height: number };
  viewport: { width: number; height: number };
  isFullscreen?: boolean;
  gap?: number;
  margin?: number;
}): TooltipPositionResult {
  const {
    rowRect,
    panelRect,
    tooltipSize,
    viewport,
    isFullscreen = false,
    gap = LR_SIDE_GAP,
    margin = 8,
  } = params;

  const availableLeft = panelRect.left - gap - margin;
  const canPlaceLeft = !isFullscreen && panelRect.width > 0 && availableLeft >= LR_MIN_LEFT_SPACE;

  if (canPlaceLeft) {
    const maxWidth = Math.min(LR_MAX_WIDTH, Math.floor(availableLeft));
    const tipW = Math.min(tooltipSize.width || maxWidth, maxWidth);
    const tipH = tooltipSize.height || 52;
    const left = Math.max(margin, panelRect.left - tipW - gap);
    const maxTop = Math.max(margin, viewport.height - tipH - margin);
    const top = Math.max(margin, Math.min(rowRect.top, maxTop));

    return {
      left: Math.round(left),
      top: Math.round(top),
      maxWidth,
      placement: 'left',
    };
  }

  // Fallback: below/above hovered row (used in fullscreen or when sidebar is below video)
  const fallbackGap = 6;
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

  const belowTop = rowRect.bottom + fallbackGap;
  const aboveTop = rowRect.top - tipH - fallbackGap;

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
