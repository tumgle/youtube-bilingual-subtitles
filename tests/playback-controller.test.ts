import { describe, expect, it, vi } from 'vitest';
import {
  isEditableEventTarget,
  mapKeyToPlaybackAction,
  PlaybackController,
  type VideoLike,
} from '../src/content/playback-controller';
import type { Sentence } from '../src/shared/types';

function createMockVideo(): VideoLike & {
  emit: (event: string) => void;
  triggerFrame: () => void;
} {
  const listeners = new Map<string, Set<() => void>>();
  let frameCb: (() => void) | null = null;
  let nextHandle = 1;

  const video = {
    currentTime: 0,
    paused: true,
    play: vi.fn(() => {
      video.paused = false;
      video.emit('play');
    }),
    pause: vi.fn(() => {
      video.paused = true;
      video.emit('pause');
    }),
    addEventListener(type: string, fn: EventListenerOrEventListenerObject) {
      const set = listeners.get(type) ?? new Set();
      set.add(fn as () => void);
      listeners.set(type, set);
    },
    removeEventListener(type: string, fn: EventListenerOrEventListenerObject) {
      listeners.get(type)?.delete(fn as () => void);
    },
    requestVideoFrameCallback: vi.fn((cb: () => void) => {
      frameCb = cb;
      return nextHandle++;
    }),
    cancelVideoFrameCallback: vi.fn(() => {
      frameCb = null;
    }),
    emit(type: string) {
      listeners.get(type)?.forEach((fn) => fn());
    },
    triggerFrame() {
      const cb = frameCb;
      frameCb = null;
      cb?.();
    },
  };
  return video;
}

const sampleSentences: Sentence[] = [
  { id: 's_0', index: 0, start: 1.0, end: 4.0, text: 'First sentence.' },
  { id: 's_1', index: 1, start: 4.0, end: 7.5, text: 'Second sentence.' },
  { id: 's_2', index: 2, start: 8.0, end: 11.0, text: 'Third sentence.' },
];

describe('B3: Shortcut mapping & editable target guard', () => {
  it('maps A/D/S/R/Q case-insensitively and ignores modifiers or disabled setting', () => {
    expect(mapKeyToPlaybackAction({ key: 'a' }, true)).toBe('prev');
    expect(mapKeyToPlaybackAction({ key: 'D' }, true)).toBe('next');
    expect(mapKeyToPlaybackAction({ key: 's' }, true)).toBe('replay');
    expect(mapKeyToPlaybackAction({ key: 'R' }, true)).toBe('toggleLoop');
    expect(mapKeyToPlaybackAction({ key: 'q' }, true)).toBe('toggleAutoPause');
    expect(mapKeyToPlaybackAction({ key: 'k' }, true)).toBeNull(); // Does not override YouTube shortcuts

    // Ignored when modifiers held or shortcuts disabled
    expect(mapKeyToPlaybackAction({ key: 'a', ctrlKey: true }, true)).toBeNull();
    expect(mapKeyToPlaybackAction({ key: 'r', metaKey: true }, true)).toBeNull();
    expect(mapKeyToPlaybackAction({ key: 'a' }, false)).toBeNull();
  });

  it('ignores shortcuts when focus is inside INPUT, TEXTAREA, or contenteditable comment box', () => {
    const inputEl = { tagName: 'INPUT', isContentEditable: false } as unknown as EventTarget;
    const textareaEl = { tagName: 'TEXTAREA', isContentEditable: false } as unknown as EventTarget;
    const commentBox = {
      tagName: 'DIV',
      isContentEditable: true,
      getAttribute: (k: string) => (k === 'contenteditable' ? 'true' : null),
    } as unknown as EventTarget;
    const bodyEl = {
      tagName: 'BODY',
      isContentEditable: false,
      getAttribute: () => null,
    } as unknown as EventTarget;

    expect(isEditableEventTarget({ target: inputEl })).toBe(true);
    expect(isEditableEventTarget({ target: textareaEl })).toBe(true);
    expect(isEditableEventTarget({ target: commentBox })).toBe(true);
    expect(isEditableEventTarget({ target: bodyEl })).toBe(false);

    expect(mapKeyToPlaybackAction({ key: 'a', target: inputEl }, true)).toBeNull();
    expect(mapKeyToPlaybackAction({ key: 'd', target: commentBox }, true)).toBeNull();
    expect(mapKeyToPlaybackAction({ key: 's', target: bodyEl }, true)).toBe('replay');
  });
});

describe('B3: Frame-accurate single-sentence loop and per-sentence auto-pause', () => {
  it('loops accurately at sentence end via requestVideoFrameCallback and follows manual jump to new sentence', () => {
    const video = createMockVideo();
    const onSeekSentence = vi.fn((s: Sentence) => {
      video.currentTime = s.start;
    });
    const ctrl = new PlaybackController({
      onToggleLoop: vi.fn(),
      onToggleAutoPause: vi.fn(),
      onSeekSentence,
    });

    ctrl.attachVideo(video);
    ctrl.setSentences(sampleSentences);
    video.currentTime = 1.5;
    video.play();

    // Enable loop -> monitoring starts via requestVideoFrameCallback
    ctrl.setLoopEnabled(true);
    expect(ctrl.isMonitoring()).toBe(true);
    expect(ctrl.getTrackedIndex()).toBe(0);

    // Mid-sentence -> does not loop
    video.currentTime = 3.5;
    video.triggerFrame();
    expect(video.currentTime).toBe(3.5);

    // At sentence end (within 0.04s tolerance) -> jumps back to sentence 0 start (1.0)
    video.currentTime = 3.97;
    video.triggerFrame();
    expect(video.currentTime).toBe(1.0);

    // User jumps to sentence 1 (e.g. clicks row or presses D) -> loop follows sentence 1!
    ctrl.handleAction('next');
    expect(onSeekSentence).toHaveBeenCalledWith(sampleSentences[1]);
    expect(ctrl.getTrackedIndex()).toBe(1);

    video.currentTime = 7.47;
    video.triggerFrame();
    expect(video.currentTime).toBe(4.0);

    // Pausing stops frame monitoring cleanly
    video.pause();
    expect(ctrl.isMonitoring()).toBe(false);
  });

  it('auto-pauses accurately at sentence end and resumes cleanly into next sentence on Space/play', () => {
    const video = createMockVideo();
    const ctrl = new PlaybackController({
      onToggleLoop: vi.fn(),
      onToggleAutoPause: vi.fn(),
      onSeekSentence: vi.fn(),
    });

    ctrl.attachVideo(video);
    ctrl.setSentences(sampleSentences);
    ctrl.setAutoPauseEnabled(true);

    video.currentTime = 1.2;
    video.play();
    expect(ctrl.isMonitoring()).toBe(true);

    // Reach end of sentence 0 -> pauses automatically and stops monitoring
    video.currentTime = 3.97;
    video.triggerFrame();
    expect(video.paused).toBe(true);
    expect(ctrl.isMonitoring()).toBe(false);

    // User presses Space to resume from 3.97 -> does NOT immediately re-pause on sentence 0!
    video.play();
    video.currentTime = 3.99;
    video.triggerFrame();
    expect(video.paused).toBe(false);

    // Playback enters sentence 1 -> advances tracking and pauses cleanly at sentence 1 end (7.5)
    video.currentTime = 4.2;
    video.triggerFrame();
    expect(video.paused).toBe(false);
    expect(ctrl.getTrackedIndex()).toBe(1);

    video.currentTime = 7.47;
    video.triggerFrame();
    expect(video.paused).toBe(true);
  });
});
