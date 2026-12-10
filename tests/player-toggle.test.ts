import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ensureTogglePosition,
  findLeftControlsAnchorChild,
  PLAYER_TOGGLE_ATTR,
  PLAYER_TOGGLE_HOST_ID,
  PLAYER_TOGGLE_LABEL_OFF,
  PLAYER_TOGGLE_LABEL_ON,
  PlayerControlToggle,
  TOGGLE_SHADOW_CSS,
} from '../src/content/player-toggle';
import { DEFAULT_SYNC_SETTINGS, SYNC_STORAGE_KEY } from '../src/shared/constants';
import { getSyncSettings, saveSyncSettings } from '../src/shared/storage';

class FakeClassList {
  private set = new Set<string>();

  constructor(initial: string[] = []) {
    for (const c of initial) {
      if (c) this.set.add(c);
    }
  }

  add(...tokens: string[]): void {
    for (const t of tokens) this.set.add(t);
  }

  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t);
  }

  toggle(token: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.set.has(token)) {
        this.set.delete(token);
        return false;
      }
      this.set.add(token);
      return true;
    }
    if (force) {
      this.set.add(token);
      return true;
    }
    this.set.delete(token);
    return false;
  }

  contains(token: string): boolean {
    return this.set.has(token);
  }

  toString(): string {
    return Array.from(this.set).join(' ');
  }
}

class FakeElement {
  tagName: string;
  id = '';
  type = '';
  title = '';
  textContent = '';
  innerHTML = '';
  style: Record<string, string> = {};
  classList = new FakeClassList();
  attributes = new Map<string, string>();
  parentElement: FakeElement | null = null;
  children: FakeElement[] = [];
  shadowRoot: FakeElement | null = null;
  private listeners = new Map<string, Array<(e: Event) => void>>();
  blurCount = 0;
  doc: FakeDocument;

  constructor(tagName: string, doc: FakeDocument) {
    this.tagName = tagName.toUpperCase();
    this.doc = doc;
  }

  set className(val: string) {
    this.classList = new FakeClassList(val.trim().split(/\s+/).filter(Boolean));
  }

  get className(): string {
    return this.classList.toString();
  }

  get isConnected(): boolean {
    let cur: FakeElement | null = this;
    while (cur) {
      if (cur === this.doc.root) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  get nextSibling(): FakeElement | null {
    if (!this.parentElement) return null;
    const idx = this.parentElement.children.indexOf(this);
    if (idx === -1 || idx + 1 >= this.parentElement.children.length) return null;
    return this.parentElement.children[idx + 1];
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
  }

  getAttribute(name: string): string | null {
    if (name === 'id') return this.id || null;
    return this.attributes.get(name) ?? null;
  }

  attachShadow(_init: { mode: 'open' | 'closed' }): FakeElement {
    const sr = new FakeElement('#shadow-root', this.doc);
    this.shadowRoot = sr;
    return sr;
  }

  appendChild(child: FakeElement): FakeElement {
    if (child.parentElement) {
      child.remove();
    }
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  append(...nodes: FakeElement[]): void {
    for (const n of nodes) this.appendChild(n);
  }

  insertBefore(newNode: FakeElement, refNode: FakeElement | null): FakeElement {
    if (newNode.parentElement) {
      newNode.remove();
    }
    newNode.parentElement = this;
    if (!refNode) {
      this.children.push(newNode);
      return newNode;
    }
    const idx = this.children.indexOf(refNode);
    if (idx === -1) {
      this.children.push(newNode);
    } else {
      this.children.splice(idx, 0, newNode);
    }
    return newNode;
  }

  remove(): void {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx !== -1) {
      this.parentElement.children.splice(idx, 1);
    }
    this.parentElement = null;
  }

  addEventListener(type: string, fn: (e: Event) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  dispatch(type: string, eventInit?: Partial<MouseEvent>): {
    defaultPrevented: boolean;
    propagationStopped: boolean;
  } {
    let defaultPrevented = false;
    let propagationStopped = false;
    const evt = {
      type,
      detail: eventInit?.detail ?? 0,
      preventDefault: () => {
        defaultPrevented = true;
      },
      stopPropagation: () => {
        propagationStopped = true;
      },
    } as unknown as Event;
    for (const fn of this.listeners.get(type) ?? []) {
      fn(evt);
    }
    return { defaultPrevented, propagationStopped };
  }

  blur(): void {
    this.blurCount++;
  }

  matchesSingle(sel: string): boolean {
    const trimmed = sel.trim();
    if (trimmed.startsWith('#')) {
      return this.id === trimmed.slice(1);
    }
    if (trimmed.startsWith('.')) {
      return this.classList.contains(trimmed.slice(1));
    }
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      const inner = trimmed.slice(1, -1);
      const eqIdx = inner.indexOf('=');
      if (eqIdx === -1) return this.attributes.has(inner);
      const k = inner.slice(0, eqIdx).trim();
      const v = inner.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
      return this.getAttribute(k) === v;
    }
    return this.tagName === trimmed.toUpperCase();
  }

  querySelectorAll(selector: string): FakeElement[] {
    const selectors = selector.split(',').map((s) => s.trim());
    const results: FakeElement[] = [];
    const visit = (node: FakeElement) => {
      for (const child of node.children) {
        if (selectors.some((s) => child.matchesSingle(s))) {
          results.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return results;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

class FakeDocument {
  root: FakeElement;

  constructor() {
    this.root = new FakeElement('html', this);
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }

  getElementById(id: string): FakeElement | null {
    return this.root.querySelector(`#${id}`);
  }

  querySelector(selector: string): FakeElement | null {
    return this.root.querySelector(selector);
  }

  querySelectorAll(selector: string): FakeElement[] {
    return this.root.querySelectorAll(selector);
  }
}

class FakeMutationObserver {
  static instances: FakeMutationObserver[] = [];
  callback: MutationCallback;
  target: Node | null = null;
  options: MutationObserverInit | null = null;
  disconnected = false;

  constructor(cb: MutationCallback) {
    this.callback = cb;
    FakeMutationObserver.instances.push(this);
  }

  observe(target: Node, options?: MutationObserverInit): void {
    this.target = target;
    this.options = options ?? null;
    this.disconnected = false;
  }

  disconnect(): void {
    this.disconnected = true;
  }

  takeRecords(): MutationRecord[] {
    return [];
  }

  trigger(): void {
    if (!this.disconnected) {
      this.callback([], this as unknown as MutationObserver);
    }
  }
}

function buildYouTubePlayerDom(options?: { withChapter?: boolean; withTime?: boolean }) {
  const doc = new FakeDocument();
  const watchFlexy = doc.createElement('ytd-watch-flexy');
  const playerContainer = doc.createElement('div');
  playerContainer.id = 'player-container-inner';

  const moviePlayer = doc.createElement('div');
  moviePlayer.id = 'movie_player';
  moviePlayer.className = 'html5-video-player';

  const chromeControls = doc.createElement('div');
  chromeControls.className = 'ytp-chrome-controls';

  const leftControls = doc.createElement('div');
  leftControls.className = 'ytp-left-controls';

  const playBtn = doc.createElement('button');
  playBtn.className = 'ytp-play-button';
  leftControls.appendChild(playBtn);

  const volArea = doc.createElement('span');
  volArea.className = 'ytp-volume-area';
  leftControls.appendChild(volArea);

  let timeEl: FakeElement | null = null;
  if (options?.withTime !== false) {
    timeEl = doc.createElement('div');
    timeEl.className = 'ytp-time-display';
    leftControls.appendChild(timeEl);
  }

  let chapterEl: FakeElement | null = null;
  if (options?.withChapter !== false) {
    chapterEl = doc.createElement('div');
    chapterEl.className = 'ytp-chapter-container';
    leftControls.appendChild(chapterEl);
  }

  chromeControls.appendChild(leftControls);
  moviePlayer.appendChild(chromeControls);
  playerContainer.appendChild(moviePlayer);
  watchFlexy.appendChild(playerContainer);
  doc.root.appendChild(watchFlexy);

  return { doc, watchFlexy, playerContainer, moviePlayer, chromeControls, leftControls, timeEl, chapterEl };
}

describe('PlayerControlToggle', () => {
  afterEach(() => {
    FakeMutationObserver.instances = [];
    vi.restoreAllMocks();
  });

  it('inserts immediately after .ytp-chapter-container when present, else after .ytp-time-display, else appends', () => {
    // Case 1: With chapter container ("Intro >")
    const withChap = buildYouTubePlayerDom({ withChapter: true, withTime: true });
    const anchor1 = findLeftControlsAnchorChild(withChap.leftControls as unknown as HTMLElement);
    expect(anchor1).toBe(withChap.chapterEl);

    const toggle1 = new PlayerControlToggle(
      { onToggle: vi.fn() },
      { doc: withChap.doc as unknown as Document },
    );
    expect(toggle1.ensureMounted()).toBe(true);
    expect(withChap.leftControls.children.map((c) => c.className || c.id)).toEqual([
      'ytp-play-button',
      'ytp-volume-area',
      'ytp-time-display',
      'ytp-chapter-container',
      PLAYER_TOGGLE_HOST_ID,
    ]);

    // Case 2: No chapter container -> right after time display
    const noChap = buildYouTubePlayerDom({ withChapter: false, withTime: true });
    const trailingEl = noChap.doc.createElement('div');
    trailingEl.className = 'ytp-extra-slot';
    noChap.leftControls.appendChild(trailingEl);

    const toggle2 = new PlayerControlToggle(
      { onToggle: vi.fn() },
      { doc: noChap.doc as unknown as Document },
    );
    expect(toggle2.ensureMounted()).toBe(true);
    expect(noChap.leftControls.children.map((c) => c.className || c.id)).toEqual([
      'ytp-play-button',
      'ytp-volume-area',
      'ytp-time-display',
      PLAYER_TOGGLE_HOST_ID,
      'ytp-extra-slot',
    ]);

    // Case 3: Neither chapter nor time -> appended to end
    const minimal = buildYouTubePlayerDom({ withChapter: false, withTime: false });
    const toggle3 = new PlayerControlToggle(
      { onToggle: vi.fn() },
      { doc: minimal.doc as unknown as Document },
    );
    expect(toggle3.ensureMounted()).toBe(true);
    expect(minimal.leftControls.children[minimal.leftControls.children.length - 1].id).toBe(
      PLAYER_TOGGLE_HOST_ID,
    );
  });

  it('never inserts duplicates and cleans up stray toggle elements across repeated mounts and re-renders', () => {
    const dom = buildYouTubePlayerDom({ withChapter: true, withTime: true });
    const syncSchedule = (fn: () => void) => fn();

    const toggle = new PlayerControlToggle(
      { onToggle: vi.fn() },
      {
        doc: dom.doc as unknown as Document,
        observerCtor: FakeMutationObserver as unknown as typeof MutationObserver,
        scheduleMicrotask: syncSchedule,
      },
    );

    toggle.startWatching();
    expect(dom.doc.querySelectorAll(`[${PLAYER_TOGGLE_ATTR}="1"]`)).toHaveLength(1);

    // Repeated ensureMounted calls do not duplicate or unnecessarily mutate DOM
    expect(
      ensureTogglePosition(
        dom.leftControls as unknown as HTMLElement,
        toggle.getHost() as unknown as HTMLElement,
      ),
    ).toBe(false);
    toggle.ensureMounted();
    toggle.ensureMounted();
    expect(dom.doc.querySelectorAll(`[${PLAYER_TOGGLE_ATTR}="1"]`)).toHaveLength(1);

    // Inject a stray duplicate host manually -> ensureMounted removes it
    const stray = dom.doc.createElement('span');
    stray.id = PLAYER_TOGGLE_HOST_ID;
    stray.setAttribute(PLAYER_TOGGLE_ATTR, '1');
    dom.leftControls.appendChild(stray);
    expect(dom.doc.querySelectorAll(`[${PLAYER_TOGGLE_ATTR}="1"]`)).toHaveLength(2);

    toggle.ensureMounted();
    const remaining = dom.doc.querySelectorAll(`[${PLAYER_TOGGLE_ATTR}="1"]`);
    expect(remaining).toHaveLength(1);
    expect(remaining[0]).toBe(toggle.getHost());

    // Simulate YouTube re-rendering .ytp-left-controls (e.g. ad end / fullscreen / video switch)
    toggle.setEnabled(false);
    dom.leftControls.remove();
    const newLeftControls = dom.doc.createElement('div');
    newLeftControls.className = 'ytp-left-controls';
    const newTime = dom.doc.createElement('div');
    newTime.className = 'ytp-time-display';
    const newChapter = dom.doc.createElement('div');
    newChapter.className = 'ytp-chapter-container';
    newLeftControls.append(newTime, newChapter);
    dom.chromeControls.appendChild(newLeftControls);

    // Trigger player MutationObserver
    const playerObs = FakeMutationObserver.instances.find((o) => o.target === (dom.moviePlayer as unknown as Node));
    expect(playerObs).toBeDefined();
    playerObs!.trigger();

    expect(toggle.isMounted()).toBe(true);
    expect(toggle.isEnabled()).toBe(false);
    expect(newLeftControls.children.map((c) => c.className || c.id)).toEqual([
      'ytp-time-display',
      'ytp-chapter-container',
      PLAYER_TOGGLE_HOST_ID,
    ]);
    expect(dom.doc.querySelectorAll(`[${PLAYER_TOGGLE_ATTR}="1"]`)).toHaveLength(1);

    // Simulate theater mode attribute change on ytd-watch-flexy
    const flexyObs = FakeMutationObserver.instances.find((o) => o.target === (dom.watchFlexy as unknown as Node));
    expect(flexyObs).toBeDefined();
    flexyObs!.trigger();
    expect(dom.doc.querySelectorAll(`[${PLAYER_TOGGLE_ATTR}="1"]`)).toHaveLength(1);

    // Navigating away from /watch -> stopWatching unmounts cleanly and disconnects observers
    toggle.stopWatching();
    expect(toggle.isMounted()).toBe(false);
    expect(dom.doc.querySelectorAll(`[${PLAYER_TOGGLE_ATTR}="1"]`)).toHaveLength(0);
    expect(FakeMutationObserver.instances.every((o) => o.disconnected)).toBe(true);
  });

  it('repositions immediately after .ytp-chapter-container if YouTube appends chapters asynchronously', () => {
    const dom = buildYouTubePlayerDom({ withChapter: false, withTime: true });
    const toggle = new PlayerControlToggle(
      { onToggle: vi.fn() },
      {
        doc: dom.doc as unknown as Document,
        observerCtor: FakeMutationObserver as unknown as typeof MutationObserver,
        scheduleMicrotask: (fn) => fn(),
      },
    );

    toggle.startWatching();
    expect(dom.leftControls.children.map((c) => c.className || c.id)).toEqual([
      'ytp-play-button',
      'ytp-volume-area',
      'ytp-time-display',
      PLAYER_TOGGLE_HOST_ID,
    ]);

    // YouTube later appends .ytp-chapter-container after metadata loads
    const chapter = dom.doc.createElement('div');
    chapter.className = 'ytp-chapter-container';
    dom.leftControls.appendChild(chapter);

    const playerObs = FakeMutationObserver.instances.find(
      (o) => o.target === (dom.moviePlayer as unknown as Node),
    );
    playerObs!.trigger();

    expect(dom.leftControls.children.map((c) => c.className || c.id)).toEqual([
      'ytp-play-button',
      'ytp-volume-area',
      'ytp-time-display',
      'ytp-chapter-container',
      PLAYER_TOGGLE_HOST_ID,
    ]);
    expect(dom.doc.querySelectorAll(`[${PLAYER_TOGGLE_ATTR}="1"]`)).toHaveLength(1);
    toggle.stopWatching();
  });

  it('renders an icon-only 48x48 button, toggles ON/OFF aria/class/label on click, and stops player click bubbling', () => {
    const dom = buildYouTubePlayerDom();
    const onToggle = vi.fn();
    const toggle = new PlayerControlToggle(
      { onToggle },
      { doc: dom.doc as unknown as Document },
    );
    toggle.ensureMounted();

    const host = toggle.getHost() as unknown as FakeElement;
    const btn = toggle.getButton() as unknown as FakeElement;

    // Icon-only button matching YouTube native 48x48 click target & 24px SVG icon (no text or capsule)
    expect(host.style.width).toBe('48px');
    expect(TOGGLE_SHADOW_CSS).toContain('width: 48px;');
    expect(TOGGLE_SHADOW_CSS).toContain('height: 48px;');
    expect(TOGGLE_SHADOW_CSS).toContain('background: transparent;');
    expect(btn.innerHTML).toContain('<svg');
    expect(btn.innerHTML).toContain('width="24" height="24"');
    expect(btn.innerHTML).toContain('class="bar-orig"');
    expect(btn.innerHTML).toContain('class="bar-trans"');
    expect(btn.innerHTML).toContain('class="off-slash"');
    expect(btn.innerHTML).not.toMatch(/双语|LR|Language Reactor|\bON\b|\bOFF\b/);
    expect(btn.classList.contains('is-on')).toBe(true);
    expect(btn.classList.contains('is-off')).toBe(false);
    expect(btn.getAttribute('aria-pressed')).toBe('true');
    expect(btn.getAttribute('aria-label')).toBe(PLAYER_TOGGLE_LABEL_ON);
    expect(btn.title).toBe(PLAYER_TOGGLE_LABEL_ON);

    // Mousedown / dblclick stop propagation so YouTube player does not pause or fullscreen
    expect(btn.dispatch('mousedown').propagationStopped).toBe(true);
    expect(btn.dispatch('dblclick').propagationStopped).toBe(true);

    // Click ON -> OFF
    const res1 = btn.dispatch('click', { detail: 1 });
    expect(res1.defaultPrevented).toBe(true);
    expect(res1.propagationStopped).toBe(true);
    expect(btn.blurCount).toBe(1);
    expect(onToggle).toHaveBeenLastCalledWith(false);
    expect(toggle.isEnabled()).toBe(false);
    expect(btn.classList.contains('is-off')).toBe(true);
    expect(btn.classList.contains('is-on')).toBe(false);
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    expect(btn.getAttribute('aria-label')).toBe(PLAYER_TOGGLE_LABEL_OFF);
    expect(btn.title).toBe(PLAYER_TOGGLE_LABEL_OFF);

    // Click OFF -> ON
    btn.dispatch('click', { detail: 1 });
    expect(onToggle).toHaveBeenLastCalledWith(true);
    expect(toggle.isEnabled()).toBe(true);
    expect(btn.classList.contains('is-on')).toBe(true);
    expect(btn.classList.contains('is-off')).toBe(false);
    expect(btn.getAttribute('aria-pressed')).toBe('true');
    expect(btn.getAttribute('aria-label')).toBe(PLAYER_TOGGLE_LABEL_ON);
    expect(btn.title).toBe(PLAYER_TOGGLE_LABEL_ON);

    // External sync (e.g. popup/options storage change) updates UI without re-calling onToggle
    onToggle.mockClear();
    toggle.setEnabled(false);
    expect(onToggle).not.toHaveBeenCalled();
    expect(btn.classList.contains('is-off')).toBe(true);
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    expect(btn.getAttribute('aria-label')).toBe(PLAYER_TOGGLE_LABEL_OFF);
  });

  it('persists extensionEnabled in chrome.storage.sync and defaults to true', async () => {
    const store: Record<string, unknown> = {};
    const prevChrome = (globalThis as unknown as { chrome?: unknown }).chrome;
    (globalThis as unknown as { chrome: unknown }).chrome = {
      runtime: { id: 'test-ext' },
      storage: {
        sync: {
          get: vi.fn(async (key: string) => ({ [key]: store[key] })),
          set: vi.fn(async (obj: Record<string, unknown>) => {
            Object.assign(store, obj);
          }),
        },
      },
    };

    try {
      expect(DEFAULT_SYNC_SETTINGS.extensionEnabled).toBe(true);

      // Missing in storage -> defaults to enabled
      const initial = await getSyncSettings();
      expect(initial.extensionEnabled).toBe(true);

      // Turn OFF -> persisted across reloads / video switches
      const afterOff = await saveSyncSettings({ extensionEnabled: false });
      expect(afterOff.extensionEnabled).toBe(false);
      expect((store[SYNC_STORAGE_KEY] as { extensionEnabled: boolean }).extensionEnabled).toBe(false);

      const reloaded = await getSyncSettings();
      expect(reloaded.extensionEnabled).toBe(false);

      // Turn back ON -> persisted
      await saveSyncSettings({ extensionEnabled: true });
      const reloadedOn = await getSyncSettings();
      expect(reloadedOn.extensionEnabled).toBe(true);
    } finally {
      (globalThis as unknown as { chrome?: unknown }).chrome = prevChrome;
    }
  });
});
