import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HoverLookupController } from '../src/content/hover-controller';
import { HOVER_CLOSE_GRACE_MS, HOVER_LOOKUP_DELAY_MS } from '../src/shared/constants';

describe('HoverLookupController', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function setup(initial?: { enabled?: boolean; pinned?: boolean; hoverOpen?: boolean; hoverLoading?: boolean }) {
    let pinned = initial?.pinned ?? false;
    let hoverOpen = initial?.hoverOpen ?? false;
    let hoverLoading = initial?.hoverLoading ?? false;

    const onTriggerLookup = vi.fn(() => {
      hoverOpen = true;
      hoverLoading = true;
    });
    const onCancelLookup = vi.fn();
    const onCloseHoverPopover = vi.fn(() => {
      hoverOpen = false;
      hoverLoading = false;
    });

    const ctrl = new HoverLookupController<{ word: string }>({
      enabled: initial?.enabled ?? true,
      isPinnedPopoverOpen: () => pinned,
      isHoverPopoverOpen: () => hoverOpen,
      isHoverPopoverLoading: () => hoverOpen && hoverLoading,
      onTriggerLookup,
      onCancelLookup,
      onCloseHoverPopover,
    });

    return {
      ctrl,
      onTriggerLookup,
      onCancelLookup,
      onCloseHoverPopover,
      setPinned: (v: boolean) => {
        pinned = v;
        if (v) {
          hoverOpen = false;
          hoverLoading = false;
        }
      },
      setHoverOpen: (v: boolean) => {
        hoverOpen = v;
      },
      setHoverLoading: (v: boolean) => {
        hoverLoading = v;
      },
      isHoverOpen: () => hoverOpen,
      isHoverLoading: () => hoverLoading,
    };
  }

  it('triggers lookup only after hovering for 350ms (hover delay)', () => {
    const { ctrl, onTriggerLookup } = setup();

    ctrl.onWordEnter({ key: 's_0:1', meta: { word: 'hello' } });
    vi.advanceTimersByTime(HOVER_LOOKUP_DELAY_MS - 1);
    expect(onTriggerLookup).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(onTriggerLookup).toHaveBeenCalledTimes(1);
    expect(onTriggerLookup).toHaveBeenCalledWith({ key: 's_0:1', meta: { word: 'hello' } });
  });

  it('does not trigger lookup if pointer leaves before 350ms', () => {
    const { ctrl, onTriggerLookup } = setup();

    ctrl.onWordEnter({ key: 's_0:1', meta: { word: 'brief' } });
    vi.advanceTimersByTime(200);
    ctrl.onWordLeave('s_0:1');

    vi.advanceTimersByTime(500);
    expect(onTriggerLookup).not.toHaveBeenCalled();
  });

  it('auto-closes hover popover after 300ms grace period unless pointer enters popover', () => {
    const { ctrl, onCloseHoverPopover, isHoverOpen } = setup();

    // Open via hover
    ctrl.onWordEnter({ key: 's_0:2', meta: { word: 'grace' } });
    vi.advanceTimersByTime(HOVER_LOOKUP_DELAY_MS);
    expect(isHoverOpen()).toBe(true);

    // Leave word, enter popover within 300ms grace period -> stays open
    ctrl.onWordLeave('s_0:2');
    vi.advanceTimersByTime(150);
    ctrl.onPopoverEnter();
    vi.advanceTimersByTime(500);
    expect(onCloseHoverPopover).not.toHaveBeenCalled();
    expect(isHoverOpen()).toBe(true);

    // Leave popover -> auto-closes after 300ms
    ctrl.onPopoverLeave();
    vi.advanceTimersByTime(HOVER_CLOSE_GRACE_MS - 1);
    expect(onCloseHoverPopover).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(onCloseHoverPopover).toHaveBeenCalledTimes(1);
    expect(isHoverOpen()).toBe(false);
  });

  it('cancels previous query and looks up new word when hovering to another word (already loaded)', () => {
    const { ctrl, onTriggerLookup, onCancelLookup, onCloseHoverPopover, setHoverLoading } = setup();

    // Trigger first word and finish loading its result
    ctrl.onWordEnter({ key: 's_0:0', meta: { word: 'first' } });
    vi.advanceTimersByTime(HOVER_LOOKUP_DELAY_MS);
    setHoverLoading(false);
    expect(onTriggerLookup).toHaveBeenCalledTimes(1);

    // Move to second word
    ctrl.onWordLeave('s_0:0');
    ctrl.onWordEnter({ key: 's_0:1', meta: { word: 'second' } });
    expect(onCancelLookup).toHaveBeenCalledTimes(1);

    // Grace close for first word was cancelled when entering second word
    vi.advanceTimersByTime(HOVER_LOOKUP_DELAY_MS);
    expect(onCloseHoverPopover).not.toHaveBeenCalled();
    expect(onTriggerLookup).toHaveBeenCalledTimes(2);
    expect(onTriggerLookup).toHaveBeenLastCalledWith({ key: 's_0:1', meta: { word: 'second' } });
  });

  it('closes stale loading hover popover immediately when switching to another word so it never gets stuck', () => {
    const { ctrl, onTriggerLookup, onCancelLookup, onCloseHoverPopover, isHoverOpen, isHoverLoading } = setup();

    // Word A starts loading (still in flight -> hoverLoading === true)
    ctrl.onWordEnter({ key: 's_0:0', meta: { word: 'slow' } });
    vi.advanceTimersByTime(HOVER_LOOKUP_DELAY_MS);
    expect(isHoverOpen()).toBe(true);
    expect(isHoverLoading()).toBe(true);

    // Move to Word B while Word A is still loading -> cancels Word A AND closes stale loading popover immediately
    ctrl.onWordLeave('s_0:0');
    ctrl.onWordEnter({ key: 's_0:1', meta: { word: 'next' } });
    expect(onCancelLookup).toHaveBeenCalledTimes(1);
    expect(onCloseHoverPopover).toHaveBeenCalledTimes(1);
    expect(isHoverOpen()).toBe(false);

    // Even if user leaves Word B before 350ms, popover is NOT stuck on Word A's spinner
    vi.advanceTimersByTime(100);
    ctrl.onWordLeave('s_0:1');
    expect(isHoverOpen()).toBe(false);
    expect(onTriggerLookup).toHaveBeenCalledTimes(1);

    // Staying on Word B for 350ms opens Word B cleanly
    ctrl.onWordEnter({ key: 's_0:1', meta: { word: 'next' } });
    vi.advanceTimersByTime(HOVER_LOOKUP_DELAY_MS);
    expect(onTriggerLookup).toHaveBeenCalledTimes(2);
    expect(onTriggerLookup).toHaveBeenLastCalledWith({ key: 's_0:1', meta: { word: 'next' } });
    expect(isHoverOpen()).toBe(true);
  });

  it('never triggers hover lookup while drag-selecting a phrase and cancels pending timer on drag start', () => {
    const { ctrl, onTriggerLookup } = setup();

    // Start hovering word 0, then start dragging before 350ms elapses
    ctrl.onWordEnter({ key: 's_0:0', meta: { word: 'give' } });
    vi.advanceTimersByTime(200);
    ctrl.setDragging(true);

    // Drag across another word
    ctrl.onWordEnter({ key: 's_0:1', meta: { word: 'up' } });
    vi.advanceTimersByTime(600);
    expect(onTriggerLookup).not.toHaveBeenCalled();

    // After drag finishes (click/pin), normal hover works again once unpinned
    ctrl.setDragging(false);
    ctrl.onWordEnter({ key: 's_0:2', meta: { word: 'now' } });
    vi.advanceTimersByTime(HOVER_LOOKUP_DELAY_MS);
    expect(onTriggerLookup).toHaveBeenCalledTimes(1);
  });

  it('does not overwrite or auto-close a pinned (click-opened) popover on hover', () => {
    const { ctrl, onTriggerLookup, onCloseHoverPopover, setPinned } = setup();

    setPinned(true);
    ctrl.onClickOrPin();

    ctrl.onWordEnter({ key: 's_1:0', meta: { word: 'other' } });
    vi.advanceTimersByTime(HOVER_LOOKUP_DELAY_MS + 200);
    ctrl.onWordLeave('s_1:0');
    vi.advanceTimersByTime(HOVER_CLOSE_GRACE_MS + 200);

    expect(onTriggerLookup).not.toHaveBeenCalled();
    expect(onCloseHoverPopover).not.toHaveBeenCalled();
  });

  it('respects hoverLookup enabled toggle', () => {
    const { ctrl, onTriggerLookup, onCloseHoverPopover } = setup({ enabled: false });

    ctrl.onWordEnter({ key: 's_0:0', meta: { word: 'disabled' } });
    vi.advanceTimersByTime(HOVER_LOOKUP_DELAY_MS + 200);
    expect(onTriggerLookup).not.toHaveBeenCalled();

    // Enable -> hover triggers; disable while open -> closes unpinned hover popover
    ctrl.setEnabled(true);
    ctrl.onWordEnter({ key: 's_0:0', meta: { word: 'enabled' } });
    vi.advanceTimersByTime(HOVER_LOOKUP_DELAY_MS);
    expect(onTriggerLookup).toHaveBeenCalledTimes(1);

    ctrl.setEnabled(false);
    expect(onCloseHoverPopover).toHaveBeenCalledTimes(1);
  });
});
