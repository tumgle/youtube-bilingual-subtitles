import { tokenizeSentence } from '../shared/segmenter';
import type {
  DisplayMode,
  LookupTrigger,
  OverlayFontSize,
  Sentence,
  WordToken,
} from '../shared/types';
import type { WordHoverMeta } from './panel';

export interface OverlayCallbacks {
  onLookupTerm: (
    term: string,
    sentence: Sentence,
    anchorRect: DOMRect,
    trigger: LookupTrigger,
  ) => void;
  onWordHoverEnter: (meta: WordHoverMeta) => void;
  onWordHoverLeave: (key: string) => void;
  onDragStateChange: (dragging: boolean) => void;
  onWordClickOrPin: () => void;
  onPositionChange: (bottomPercent: number) => void;
}

const OVERLAY_CSS = `
:host {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  bottom: 0;
  pointer-events: none;
  z-index: 35;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
}

*, *::before, *::after {
  box-sizing: border-box;
}

.overlay-wrap {
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  max-width: 88%;
  display: none;
  flex-direction: column;
  align-items: center;
  pointer-events: auto;
  transition: bottom 0.18s ease;
}

.overlay-wrap.visible {
  display: flex;
}

.overlay-wrap.is-repositioning {
  transition: none;
}

.overlay-box {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  padding: 8px 18px 9px;
  border-radius: 10px;
  background: rgba(12, 12, 16, var(--overlay-opacity, 0.72));
  color: #ffffff;
  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.85);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.28);
  user-select: none;
  -webkit-user-select: none;
}

.drag-handle {
  position: absolute;
  top: -12px;
  left: 50%;
  transform: translateX(-50%);
  height: 18px;
  padding: 0 10px;
  border-radius: 999px;
  background: rgba(24, 24, 30, 0.88);
  border: 1px solid rgba(255, 255, 255, 0.22);
  color: rgba(255, 255, 255, 0.82);
  font-size: 11px;
  line-height: 16px;
  cursor: ns-resize;
  opacity: 0;
  transition: opacity 0.15s ease;
  pointer-events: auto;
}

.overlay-wrap:hover .drag-handle,
.overlay-wrap.is-repositioning .drag-handle {
  opacity: 1;
}

.orig {
  font-weight: 500;
  line-height: 1.42;
  color: #ffffff;
  font-size: var(--orig-size, 20px);
}

.trans {
  margin-top: 4px;
  line-height: 1.4;
  color: #fde68a;
  font-size: var(--trans-size, 17px);
}

.overlay-wrap.mode-original .trans,
.trans:empty {
  display: none;
}

.overlay-wrap.size-small {
  --orig-size: 16px;
  --trans-size: 14px;
}

.overlay-wrap.size-medium {
  --orig-size: 20px;
  --trans-size: 17px;
}

.overlay-wrap.size-large {
  --orig-size: 26px;
  --trans-size: 21px;
}

.word {
  cursor: pointer;
  border-radius: 4px;
  padding: 0 2px;
  transition: background 0.1s ease;
}

.word:hover {
  background: rgba(96, 165, 250, 0.32);
  text-decoration: underline;
  text-underline-offset: 3px;
  text-decoration-color: #93c5fd;
}

.word.is-selected {
  background: rgba(59, 130, 246, 0.48);
  text-decoration: underline;
  text-decoration-color: #bfdbfe;
}

.word.is-vocab {
  text-decoration: underline;
  text-decoration-style: solid;
  text-decoration-thickness: 2px;
  text-underline-offset: 4px;
  text-decoration-color: #f59e0b;
}
`;

const NATIVE_HIDE_STYLE_ID = 'yt-sub-hide-native-captions';

/**
 * Find the sentence strictly covering `currentTime` (returns null during inter-sentence gaps).
 */
export function findStrictSentenceAtTime(sentences: Sentence[], currentTime: number): Sentence | null {
  if (sentences.length === 0) return null;
  let lo = 0;
  let hi = sentences.length - 1;
  let candidate = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sentences[mid].start <= currentTime + 0.04) {
      candidate = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (candidate === -1) return null;
  const s = sentences[candidate];
  if (currentTime >= s.start - 0.04 && currentTime <= s.end + 0.04) {
    return s;
  }
  return null;
}

export function clampOverlayBottomPercent(pct: number): number {
  if (!Number.isFinite(pct)) return 8;
  return Math.max(4, Math.min(75, Math.round(pct)));
}

export class VideoSubtitleOverlay {
  private host: HTMLDivElement;
  private shadow: ShadowRoot;
  private wrapEl: HTMLDivElement;
  private boxEl: HTMLDivElement;
  private handleEl: HTMLDivElement;
  private origEl: HTMLDivElement;
  private transEl: HTMLDivElement;

  private callbacks: OverlayCallbacks;
  private playerEl: HTMLElement | null = null;
  private classObserver: MutationObserver | null = null;

  private enabled = false;
  private displayMode: DisplayMode = 'bilingual';
  private fontSize: OverlayFontSize = 'medium';
  private bgOpacity = 0.72;
  private bottomPercent = 8;
  private controlsVisible = false;

  private currentSentence: Sentence | null = null;
  private currentLang = 'en';
  private wordTokens: WordToken[] = [];
  private wordSpans: HTMLSpanElement[] = [];
  private isVocabWord: (word: string) => boolean = () => false;

  // Phrase drag-select state inside overlay
  private dragState: { startIdx: number; endIdx: number } | null = null;
  private shiftAnchorIdx: number | null = null;

  // Vertical repositioning drag state
  private repositionState: { startY: number; startBottomPct: number; playerHeight: number } | null =
    null;

  private readonly handleWindowPointerMove: (e: PointerEvent) => void;
  private readonly handleWindowPointerUp: () => void;

  constructor(callbacks: OverlayCallbacks) {
    this.callbacks = callbacks;

    this.host = document.createElement('div');
    this.host.id = 'yt-sub-video-overlay-host';
    this.shadow = this.host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = OVERLAY_CSS;
    this.shadow.appendChild(style);

    this.wrapEl = document.createElement('div');
    this.wrapEl.className = 'overlay-wrap size-medium';

    this.boxEl = document.createElement('div');
    this.boxEl.className = 'overlay-box';

    this.handleEl = document.createElement('div');
    this.handleEl.className = 'drag-handle';
    this.handleEl.title = '上下拖动调整字幕位置';
    this.handleEl.textContent = '↕ 拖动位置';

    this.origEl = document.createElement('div');
    this.origEl.className = 'orig';

    this.transEl = document.createElement('div');
    this.transEl.className = 'trans';

    this.boxEl.append(this.handleEl, this.origEl, this.transEl);
    this.wrapEl.appendChild(this.boxEl);
    this.shadow.appendChild(this.wrapEl);

    // Prevent clicks/dblclicks on overlay from pausing or fullscreening YouTube player
    const stopPlayerBubble = (e: Event) => {
      e.stopPropagation();
    };
    for (const evtName of ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown']) {
      this.wrapEl.addEventListener(evtName, stopPlayerBubble);
    }

    // Vertical drag repositioning via handle
    this.handleEl.addEventListener('pointerdown', (e: PointerEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const playerH = this.playerEl?.getBoundingClientRect().height || 480;
      this.repositionState = {
        startY: e.clientY,
        startBottomPct: this.bottomPercent,
        playerHeight: Math.max(200, playerH),
      };
      this.wrapEl.classList.add('is-repositioning');
    });

    this.handleWindowPointerMove = (e: PointerEvent) => {
      if (!this.repositionState) return;
      const dy = this.repositionState.startY - e.clientY; // dragging up increases bottom%
      const deltaPct = (dy / this.repositionState.playerHeight) * 100;
      this.bottomPercent = clampOverlayBottomPercent(
        this.repositionState.startBottomPct + deltaPct,
      );
      this.applyBottomPosition();
    };

    this.handleWindowPointerUp = () => {
      if (this.repositionState) {
        this.repositionState = null;
        this.wrapEl.classList.remove('is-repositioning');
        this.callbacks.onPositionChange(this.bottomPercent);
      }

      if (!this.dragState || !this.currentSentence) return;
      const { startIdx, endIdx } = this.dragState;
      this.dragState = null;
      this.callbacks.onDragStateChange(false);
      this.callbacks.onWordClickOrPin();

      const lo = Math.min(startIdx, endIdx);
      const hi = Math.max(startIdx, endIdx);
      const firstTok = this.wordTokens[lo];
      const lastTok = this.wordTokens[hi];
      if (!firstTok || !lastTok) return;

      const term = this.currentSentence.text.slice(firstTok.startOffset, lastTok.endOffset).trim();
      const rect = computeSpanRangeRect(this.wordSpans, lo, hi);
      this.shiftAnchorIdx = lo;
      if (term) {
        this.callbacks.onLookupTerm(term, this.currentSentence, rect, 'click');
      }
    };

    window.addEventListener('pointermove', this.handleWindowPointerMove);
    window.addEventListener('pointerup', this.handleWindowPointerUp);
  }

  mount(playerEl: HTMLElement | null): void {
    if (this.playerEl === playerEl && this.host.isConnected) return;
    this.unmount();

    this.playerEl = playerEl;
    if (!playerEl) return;

    playerEl.appendChild(this.host);
    this.updateControlsVisibility();

    this.classObserver = new MutationObserver(() => this.updateControlsVisibility());
    this.classObserver.observe(playerEl, {
      attributes: true,
      attributeFilter: ['class'],
    });
    this.syncNativeCaptionsHiding();
  }

  unmount(): void {
    if (this.classObserver) {
      this.classObserver.disconnect();
      this.classObserver = null;
    }
    this.playerEl = null;
    this.host.remove();
    this.setNativeCaptionsHidden(false);
  }

  setVocabMatcher(matcher: (word: string) => boolean): void {
    this.isVocabWord = matcher;
    this.refreshVocabHighlights();
  }

  applyConfig(cfg: {
    enabled: boolean;
    displayMode: DisplayMode;
    fontSize: OverlayFontSize;
    bgOpacity: number;
    bottomPercent: number;
  }): void {
    this.enabled = cfg.enabled;
    this.displayMode = cfg.displayMode;
    this.fontSize = cfg.fontSize;
    this.bgOpacity = Math.max(0, Math.min(1, cfg.bgOpacity));
    this.bottomPercent = clampOverlayBottomPercent(cfg.bottomPercent);

    this.wrapEl.classList.toggle('mode-original', this.displayMode === 'original');
    this.wrapEl.classList.remove('size-small', 'size-medium', 'size-large');
    this.wrapEl.classList.add(`size-${this.fontSize}`);
    this.boxEl.style.setProperty('--overlay-opacity', String(this.bgOpacity));
    this.applyBottomPosition();
    this.syncNativeCaptionsHiding();

    if (!this.enabled || !this.currentSentence) {
      this.wrapEl.classList.remove('visible');
    } else {
      this.wrapEl.classList.add('visible');
    }
  }

  updateSentence(sentence: Sentence | null, translation: string | null, langCode: string): void {
    if (!sentence) {
      this.currentSentence = null;
      this.wordTokens = [];
      this.wordSpans = [];
      this.origEl.innerHTML = '';
      this.transEl.textContent = '';
      this.wrapEl.classList.remove('visible');
      return;
    }

    const sameSentence =
      this.currentSentence?.id === sentence.id &&
      this.currentSentence?.text === sentence.text &&
      this.currentLang === langCode;

    if (!sameSentence) {
      this.currentSentence = sentence;
      this.currentLang = langCode;
      this.dragState = null;
      this.shiftAnchorIdx = null;
      this.renderOriginalWords(sentence, langCode);
    }

    // Never show "翻译中..." placeholder on video overlay
    const cleanTrans = (translation || '').trim();
    this.transEl.textContent =
      cleanTrans && cleanTrans !== '翻译中...' && cleanTrans !== '翻译失败，点击重试'
        ? cleanTrans
        : '';

    this.wrapEl.classList.toggle('visible', this.enabled);
  }

  clearWordSelection(): void {
    for (const sp of this.wordSpans) {
      sp.classList.remove('is-selected');
    }
  }

  refreshVocabHighlights(): void {
    for (let i = 0; i < this.wordSpans.length; i++) {
      const tok = this.wordTokens[i];
      const sp = this.wordSpans[i];
      if (!tok || !sp) continue;
      sp.classList.toggle('is-vocab', this.isVocabWord(tok.text));
    }
  }

  destroy(): void {
    window.removeEventListener('pointermove', this.handleWindowPointerMove);
    window.removeEventListener('pointerup', this.handleWindowPointerUp);
    this.unmount();
  }

  private renderOriginalWords(sentence: Sentence, langCode: string): void {
    this.origEl.innerHTML = '';
    this.wordTokens = [];
    this.wordSpans = [];

    const tokens = tokenizeSentence(sentence.text, langCode);
    for (const tok of tokens) {
      if (tok.isWord) {
        const span = document.createElement('span');
        span.className = 'word';
        span.textContent = tok.text;
        if (this.isVocabWord(tok.text)) {
          span.classList.add('is-vocab');
        }
        const wordIdx = tok.wordIndex;
        const wordKey = `ov:${sentence.id}:${wordIdx}`;

        this.wordTokens.push(tok);
        this.wordSpans.push(span);

        span.addEventListener('pointerdown', (e: PointerEvent) => {
          if (e.button !== 0) return;
          e.stopPropagation();

          if (e.shiftKey && this.shiftAnchorIdx !== null) {
            const lo = Math.min(this.shiftAnchorIdx, wordIdx);
            const hi = Math.max(this.shiftAnchorIdx, wordIdx);
            this.highlightWordRange(lo, hi);
            this.callbacks.onWordClickOrPin();
            const firstTok = this.wordTokens[lo];
            const lastTok = this.wordTokens[hi];
            if (firstTok && lastTok) {
              const phrase = sentence.text.slice(firstTok.startOffset, lastTok.endOffset).trim();
              const rect = computeSpanRangeRect(this.wordSpans, lo, hi);
              if (phrase) {
                this.callbacks.onLookupTerm(phrase, sentence, rect, 'click');
              }
            }
            return;
          }

          this.dragState = { startIdx: wordIdx, endIdx: wordIdx };
          this.callbacks.onDragStateChange(true);
          this.highlightWordRange(wordIdx, wordIdx);
        });

        span.addEventListener('pointerenter', () => {
          if (this.dragState) {
            this.dragState.endIdx = wordIdx;
            this.highlightWordRange(
              Math.min(this.dragState.startIdx, wordIdx),
              Math.max(this.dragState.startIdx, wordIdx),
            );
            return;
          }
          this.callbacks.onWordHoverEnter({
            key: wordKey,
            term: tok.text,
            sentence,
            getAnchorRect: () => span.getBoundingClientRect(),
          });
        });

        span.addEventListener('pointerleave', () => {
          this.callbacks.onWordHoverLeave(wordKey);
        });

        this.origEl.appendChild(span);
      } else {
        this.origEl.appendChild(document.createTextNode(tok.text));
      }
    }
  }

  private highlightWordRange(lo: number, hi: number): void {
    this.clearWordSelection();
    for (let i = lo; i <= hi; i++) {
      this.wordSpans[i]?.classList.add('is-selected');
    }
  }

  private updateControlsVisibility(): void {
    if (!this.playerEl) return;
    // YouTube adds `.ytp-autohide` when the bottom control bar is hidden
    this.controlsVisible = !this.playerEl.classList.contains('ytp-autohide');
    this.applyBottomPosition();
  }

  private applyBottomPosition(): void {
    if (this.controlsVisible && !this.repositionState) {
      // Shift upward when player control bar is visible so scrub bar is never obstructed
      this.wrapEl.style.bottom = `max(68px, calc(${this.bottomPercent}% + 50px))`;
    } else {
      this.wrapEl.style.bottom = `${this.bottomPercent}%`;
    }
  }

  private syncNativeCaptionsHiding(): void {
    this.setNativeCaptionsHidden(Boolean(this.enabled && this.playerEl));
  }

  private setNativeCaptionsHidden(hidden: boolean): void {
    const existing = document.getElementById(NATIVE_HIDE_STYLE_ID);
    if (hidden) {
      if (!existing) {
        const style = document.createElement('style');
        style.id = NATIVE_HIDE_STYLE_ID;
        style.textContent = '#movie_player .ytp-caption-window-container { display: none !important; }';
        (document.head || document.documentElement).appendChild(style);
      }
    } else if (existing) {
      existing.remove();
    }
  }
}

function computeSpanRangeRect(spans: HTMLSpanElement[], lo: number, hi: number): DOMRect {
  let minLeft = Infinity;
  let minTop = Infinity;
  let maxRight = -Infinity;
  let maxBottom = -Infinity;

  for (let i = lo; i <= hi; i++) {
    const sp = spans[i];
    if (!sp) continue;
    const r = sp.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    minLeft = Math.min(minLeft, r.left);
    minTop = Math.min(minTop, r.top);
    maxRight = Math.max(maxRight, r.right);
    maxBottom = Math.max(maxBottom, r.bottom);
  }

  if (!Number.isFinite(minLeft)) {
    return new DOMRect(window.innerWidth / 2, window.innerHeight / 2, 10, 10);
  }
  return new DOMRect(minLeft, minTop, maxRight - minLeft, maxBottom - minTop);
}
