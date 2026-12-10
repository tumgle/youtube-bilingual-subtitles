import { MANUAL_SCROLL_PAUSE_MS, TARGET_LANGUAGES } from '../shared/constants';
import { formatTimestamp, tokenizeSentence } from '../shared/segmenter';
import {
  syncSourceSelectControls,
  type EffectiveSourceOverrideState,
} from '../shared/track-policy';
import type {
  CaptionTrack,
  DisplayMode,
  LookupTrigger,
  Sentence,
  SyncSettings,
  TranslationSource,
  WordToken,
} from '../shared/types';
import { PANEL_SHADOW_CSS } from './styles';

export interface WordHoverMeta {
  key: string;
  term: string;
  sentence: Sentence;
  getAnchorRect: () => DOMRect;
}

export interface RowHoverMeta {
  sentence: Sentence;
  getRowRect: () => DOMRect;
  getPanelRect: () => DOMRect;
}

/**
 * Row click seeks playback ONLY when clicking timestamp or non-word space, never when clicking a `.word` span.
 */
export function shouldSeekOnRowClick(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return true;
  const el = target as {
    classList?: { contains?: (c: string) => boolean };
    closest?: (sel: string) => unknown;
  };
  if (el.classList?.contains?.('word')) return false;
  if (typeof el.closest === 'function' && el.closest('.word')) return false;
  return true;
}

export interface PanelCallbacks {
  onModeChange: (mode: DisplayMode) => void;
  onTargetLangChange: (lang: string) => void;
  onSourceChange: (source: TranslationSource) => void;
  onTrackChange: (vssId: string) => void;
  onCollapseChange: (collapsed: boolean) => void;
  onOpenOptions: () => void;
  onOpenVocab: () => void;
  onSeek: (startSec: number, sentenceIndex?: number) => void;
  onPrevSentence: () => void;
  onNextSentence: () => void;
  onReplaySentence: () => void;
  onToggleLoop: () => void;
  onToggleAutoPause: () => void;
  onToggleOverlay: () => void;
  onLookupTerm: (
    term: string,
    sentence: Sentence,
    anchorRect: DOMRect,
    trigger: LookupTrigger,
  ) => void;
  onWordHoverEnter: (meta: WordHoverMeta) => void;
  onWordHoverLeave: (key: string) => void;
  onRowHoverEnter?: (meta: RowHoverMeta) => void;
  onRowHoverLeave?: (sentenceId: string) => void;
  onListScroll?: () => void;
  onDragStateChange: (dragging: boolean) => void;
  onWordClickOrPin: () => void;
}

interface RowRefs {
  rowEl: HTMLDivElement;
  transEl: HTMLDivElement;
  sentence: Sentence;
  wordTokens: WordToken[]; // only word-like tokens indexed by wordIndex
  wordSpans: HTMLSpanElement[];
}

export class SubtitlePanel {
  private host: HTMLDivElement;
  private shadow: ShadowRoot;
  private panelEl: HTMLDivElement;
  private progressEl: HTMLSpanElement;
  private collapseBtn: HTMLButtonElement;
  private origModeBtn: HTMLButtonElement;
  private biModeBtn: HTMLButtonElement;
  private langSelect: HTMLSelectElement;
  private sourceSelect: HTMLSelectElement;
  private ytSourceOption: HTMLOptionElement;
  private chromeSourceOption: HTMLOptionElement;
  private chromeSupported = true;
  private activeSourceOverride: EffectiveSourceOverrideState | null = null;
  private savedUserSource: TranslationSource = 'youtube';
  private trackSelect: HTMLSelectElement;
  private loopBtn: HTMLButtonElement;
  private autoPauseBtn: HTMLButtonElement;
  private overlayBtn: HTMLButtonElement;
  private bannerEl: HTMLDivElement;
  private bannerTextEl: HTMLSpanElement;
  private bannerActionBtn: HTMLButtonElement;
  private listEl: HTMLDivElement;
  private jumpBtn: HTMLButtonElement;

  private callbacks: PanelCallbacks;
  private rows = new Map<string, RowRefs>();
  private orderedIds: string[] = [];
  private activeId: string | null = null;
  private hoveredWordSpan: HTMLSpanElement | null = null;
  private collapsed = false;
  private isVocabWord: (word: string) => boolean = () => false;

  // Smart auto-scroll state
  private userScrollPausedUntil = 0;
  private resumeScrollTimer: number | null = null;
  private programmaticScroll = false;

  // Word drag-select & Shift+click state
  private dragState: {
    sentenceId: string;
    startWordIdx: number;
    endWordIdx: number;
  } | null = null;
  private shiftAnchor: { sentenceId: string; wordIdx: number } | null = null;
  private suppressRowClickUntil = 0;

  private readonly handleWindowPointerUp: () => void;

  constructor(callbacks: PanelCallbacks) {
    this.callbacks = callbacks;

    this.host = document.createElement('div');
    this.host.id = 'yt-bilingual-subtitle-panel-host';
    this.shadow = this.host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = PANEL_SHADOW_CSS;
    this.shadow.appendChild(style);

    this.panelEl = document.createElement('div');
    this.panelEl.className = 'panel';
    this.shadow.appendChild(this.panelEl);

    // Header
    const header = document.createElement('div');
    header.className = 'header';

    const headerLeft = document.createElement('div');
    headerLeft.className = 'header-left';
    const dot = document.createElement('span');
    dot.className = 'logo-dot';
    const title = document.createElement('span');
    title.className = 'title';
    title.textContent = '双语字幕';
    this.progressEl = document.createElement('span');
    this.progressEl.className = 'progress-pill';
    headerLeft.append(dot, title, this.progressEl);

    const headerActions = document.createElement('div');
    headerActions.className = 'header-actions';

    const vocabBtn = document.createElement('button');
    vocabBtn.type = 'button';
    vocabBtn.className = 'icon-btn';
    vocabBtn.title = '打开生词本';
    vocabBtn.setAttribute('aria-label', '打开生词本');
    vocabBtn.textContent = '★';
    vocabBtn.addEventListener('click', () => this.callbacks.onOpenVocab());

    const settingsBtn = document.createElement('button');
    settingsBtn.type = 'button';
    settingsBtn.className = 'icon-btn';
    settingsBtn.title = '扩展设置（配置大模型、清除缓存）';
    settingsBtn.setAttribute('aria-label', '扩展设置');
    settingsBtn.textContent = '⚙';
    settingsBtn.addEventListener('click', () => this.callbacks.onOpenOptions());

    this.collapseBtn = document.createElement('button');
    this.collapseBtn.type = 'button';
    this.collapseBtn.className = 'icon-btn';
    this.collapseBtn.title = '折叠面板';
    this.collapseBtn.setAttribute('aria-label', '折叠或展开面板');
    this.collapseBtn.textContent = '▾';
    this.collapseBtn.addEventListener('click', () => {
      this.setCollapsed(!this.collapsed);
      this.callbacks.onCollapseChange(this.collapsed);
    });

    headerActions.append(vocabBtn, settingsBtn, this.collapseBtn);
    header.append(headerLeft, headerActions);

    // Toolbar
    const toolbar = document.createElement('div');
    toolbar.className = 'toolbar';

    const modeToggle = document.createElement('div');
    modeToggle.className = 'mode-toggle';
    this.origModeBtn = document.createElement('button');
    this.origModeBtn.type = 'button';
    this.origModeBtn.className = 'mode-btn';
    this.origModeBtn.textContent = '仅原文';
    this.origModeBtn.addEventListener('click', () => this.callbacks.onModeChange('original'));

    this.biModeBtn = document.createElement('button');
    this.biModeBtn.type = 'button';
    this.biModeBtn.className = 'mode-btn active';
    this.biModeBtn.textContent = '双语';
    this.biModeBtn.addEventListener('click', () => this.callbacks.onModeChange('bilingual'));
    modeToggle.append(this.origModeBtn, this.biModeBtn);

    this.langSelect = document.createElement('select');
    this.langSelect.className = 'select-ctrl';
    this.langSelect.title = '目标语言';
    for (const lang of TARGET_LANGUAGES) {
      const opt = document.createElement('option');
      opt.value = lang.code;
      opt.textContent = lang.label;
      this.langSelect.appendChild(opt);
    }
    this.langSelect.addEventListener('change', () => {
      this.callbacks.onTargetLangChange(this.langSelect.value);
    });

    this.sourceSelect = document.createElement('select');
    this.sourceSelect.className = 'select-ctrl';
    this.sourceSelect.title = '翻译来源';
    this.ytSourceOption = document.createElement('option');
    this.ytSourceOption.value = 'youtube';
    this.ytSourceOption.textContent = 'YT 自动翻译';
    this.chromeSourceOption = document.createElement('option');
    this.chromeSourceOption.value = 'chrome';
    this.chromeSourceOption.textContent = 'Chrome 翻译';
    const llmOpt = document.createElement('option');
    llmOpt.value = 'llm';
    llmOpt.textContent = '大模型翻译';
    this.sourceSelect.append(this.ytSourceOption, this.chromeSourceOption, llmOpt);
    this.sourceSelect.addEventListener('change', () => {
      this.callbacks.onSourceChange(this.sourceSelect.value as TranslationSource);
    });

    this.trackSelect = document.createElement('select');
    this.trackSelect.className = 'select-ctrl select-track';
    this.trackSelect.title = '原文轨道';
    this.trackSelect.addEventListener('change', () => {
      this.callbacks.onTrackChange(this.trackSelect.value);
    });

    toolbar.append(modeToggle, this.langSelect, this.sourceSelect, this.trackSelect);

    // Learning playback controls + overlay toggle bar (B3 + B1)
    const controlsBar = document.createElement('div');
    controlsBar.className = 'controls-bar';

    const playGroup = document.createElement('div');
    playGroup.className = 'controls-group';

    const makeCtrlBtn = (label: string, title: string, onClick: () => void): HTMLButtonElement => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ctrl-btn';
      btn.textContent = label;
      btn.title = title;
      btn.addEventListener('click', onClick);
      return btn;
    };

    const prevBtn = makeCtrlBtn('⏮', '上一句 (快捷键 A)', () => this.callbacks.onPrevSentence());
    const replayBtn = makeCtrlBtn('↻', '重播当前句 (快捷键 S)', () =>
      this.callbacks.onReplaySentence(),
    );
    const nextBtn = makeCtrlBtn('⏭', '下一句 (快捷键 D)', () => this.callbacks.onNextSentence());
    this.loopBtn = makeCtrlBtn('🔁 循环', '单句循环开关 (快捷键 R)', () =>
      this.callbacks.onToggleLoop(),
    );
    this.autoPauseBtn = makeCtrlBtn('⏸ 句停', '每句自动暂停开关 (快捷键 Q)', () =>
      this.callbacks.onToggleAutoPause(),
    );
    playGroup.append(prevBtn, replayBtn, nextBtn, this.loopBtn, this.autoPauseBtn);

    const extraGroup = document.createElement('div');
    extraGroup.className = 'controls-group';
    this.overlayBtn = makeCtrlBtn('画面字幕', '开启/关闭视频底部双语覆盖层', () =>
      this.callbacks.onToggleOverlay(),
    );
    extraGroup.append(this.overlayBtn);

    controlsBar.append(playGroup, extraGroup);

    // Status / Error Banner
    this.bannerEl = document.createElement('div');
    this.bannerEl.className = 'banner';
    this.bannerTextEl = document.createElement('span');
    this.bannerTextEl.className = 'banner-text';
    this.bannerActionBtn = document.createElement('button');
    this.bannerActionBtn.type = 'button';
    this.bannerActionBtn.className = 'banner-action';
    this.bannerActionBtn.style.display = 'none';
    this.bannerEl.append(this.bannerTextEl, this.bannerActionBtn);

    // Body + Scrollable List
    const bodyWrap = document.createElement('div');
    bodyWrap.className = 'body-wrap';

    this.listEl = document.createElement('div');
    this.listEl.className = 'list';

    this.jumpBtn = document.createElement('button');
    this.jumpBtn.type = 'button';
    this.jumpBtn.className = 'jump-active-btn';
    this.jumpBtn.textContent = '↓ 回到当前句';
    this.jumpBtn.addEventListener('click', () => {
      this.resumeAutoScrollImmediately();
      if (this.activeId) {
        this.scrollRowIntoPanel(this.activeId, true);
      }
    });

    bodyWrap.append(this.listEl, this.jumpBtn);
    this.panelEl.append(header, toolbar, controlsBar, this.bannerEl, bodyWrap);

    // Detect manual scrolling to pause auto-scroll for 3 seconds
    const onUserScrollIntent = () => this.pauseAutoScroll();
    this.listEl.addEventListener('wheel', onUserScrollIntent, { passive: true });
    this.listEl.addEventListener('touchstart', onUserScrollIntent, { passive: true });
    this.listEl.addEventListener('scroll', () => {
      this.callbacks.onListScroll?.();
      if (!this.programmaticScroll) {
        this.pauseAutoScroll();
      }
    });
    this.listEl.addEventListener('pointerleave', () => {
      this.callbacks.onListScroll?.();
    });

    this.handleWindowPointerUp = () => {
      if (!this.dragState) return;
      const { sentenceId, startWordIdx, endWordIdx } = this.dragState;
      this.dragState = null;
      this.callbacks.onDragStateChange(false);
      this.callbacks.onWordClickOrPin();
      this.suppressRowClickUntil = Date.now() + 180;

      const row = this.rows.get(sentenceId);
      if (!row) return;

      const lo = Math.min(startWordIdx, endWordIdx);
      const hi = Math.max(startWordIdx, endWordIdx);
      const firstTok = row.wordTokens[lo];
      const lastTok = row.wordTokens[hi];
      if (!firstTok || !lastTok) return;

      const term = row.sentence.text.slice(firstTok.startOffset, lastTok.endOffset).trim();
      const rect = computeWordRangeRect(row.wordSpans, lo, hi);
      this.shiftAnchor = { sentenceId, wordIdx: lo };
      if (term) {
        this.callbacks.onLookupTerm(term, row.sentence, rect, 'click');
      }
    };

    window.addEventListener('pointerup', this.handleWindowPointerUp);
  }

  mount(container: HTMLElement): void {
    if (this.host.parentElement === container && container.firstElementChild === this.host) {
      return;
    }
    container.prepend(this.host);
  }

  unmount(): void {
    this.host.remove();
  }

  isMounted(): boolean {
    return this.host.isConnected;
  }

  setTheme(dark: boolean): void {
    this.host.setAttribute('data-theme', dark ? 'dark' : 'light');
  }

  setHeight(px: number): void {
    const clamped = Math.max(360, Math.min(Math.round(px), Math.round(window.innerHeight * 0.78)));
    this.panelEl.style.height = `${clamped}px`;
  }

  applySettings(settings: SyncSettings): void {
    this.setDisplayMode(settings.displayMode);
    this.langSelect.value = settings.targetLang;
    this.savedUserSource = settings.translationSource;
    this.syncSourceSelect();
    this.setCollapsed(settings.panelCollapsed);
    this.loopBtn.classList.toggle('is-on', settings.loopSentence);
    this.loopBtn.setAttribute('aria-pressed', String(settings.loopSentence));
    this.autoPauseBtn.classList.toggle('is-on', settings.autoPauseSentence);
    this.autoPauseBtn.setAttribute('aria-pressed', String(settings.autoPauseSentence));
    this.overlayBtn.classList.toggle('is-on', settings.overlayEnabled);
    this.overlayBtn.setAttribute('aria-pressed', String(settings.overlayEnabled));
  }

  /**
   * Update the toolbar translation-source dropdown for manual vs ASR tracks:
   * - ASR tracks stay clickable (Chrome / LLM selectable), disabling only the YouTube option.
   * - Manual tracks re-enable YouTube and restore the user's saved manual translationSource.
   */
  setEffectiveSourceOverride(override: EffectiveSourceOverrideState | null): void {
    this.activeSourceOverride = override?.active ? override : null;
    this.syncSourceSelect();
  }

  setChromeTranslatorSupported(supported: boolean): void {
    this.chromeSupported = supported;
    this.syncSourceSelect();
  }

  private syncSourceSelect(): void {
    syncSourceSelectControls({
      selectEl: this.sourceSelect,
      ytOption: this.ytSourceOption,
      chromeOption: this.chromeSourceOption,
      chromeSupported: this.chromeSupported,
      savedManualSource: this.savedUserSource,
      override: this.activeSourceOverride,
    });
  }

  setVocabMatcher(matcher: (word: string) => boolean): void {
    this.isVocabWord = matcher;
    this.refreshVocabHighlights();
  }

  refreshVocabHighlights(): void {
    for (const row of this.rows.values()) {
      for (let i = 0; i < row.wordSpans.length; i++) {
        const tok = row.wordTokens[i];
        const sp = row.wordSpans[i];
        if (!tok || !sp) continue;
        sp.classList.toggle('is-vocab', this.isVocabWord(tok.text));
      }
    }
  }

  setDisplayMode(mode: DisplayMode): void {
    const isOrig = mode === 'original';
    this.panelEl.classList.toggle('mode-original', isOrig);
    this.origModeBtn.classList.toggle('active', isOrig);
    this.biModeBtn.classList.toggle('active', !isOrig);
  }

  setCollapsed(collapsed: boolean): void {
    this.collapsed = collapsed;
    this.panelEl.classList.toggle('is-collapsed', collapsed);
    this.collapseBtn.textContent = collapsed ? '▸' : '▾';
    this.collapseBtn.title = collapsed ? '展开面板' : '折叠面板';
  }

  setTracks(tracks: CaptionTrack[], selectedVssId?: string): void {
    this.trackSelect.innerHTML = '';
    if (tracks.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '无可用轨道';
      this.trackSelect.appendChild(opt);
      this.trackSelect.disabled = true;
      return;
    }
    this.trackSelect.disabled = false;
    for (const track of tracks) {
      const opt = document.createElement('option');
      opt.value = track.vssId;
      const isAsr = track.kind === 'asr';
      const hasAutoLabel = /auto|自动/i.test(track.name);
      opt.textContent = isAsr && !hasAutoLabel ? `${track.name} (自动生成)` : track.name;
      this.trackSelect.appendChild(opt);
    }
    if (selectedVssId) {
      this.trackSelect.value = selectedVssId;
    }
  }

  setProgress(text: string | null): void {
    if (!text) {
      this.progressEl.textContent = '';
      this.progressEl.classList.remove('visible');
    } else {
      this.progressEl.textContent = text;
      this.progressEl.classList.add('visible');
    }
  }

  setBanner(
    kind: 'error' | 'warn' | null,
    message = '',
    action?: { label: string; onClick: () => void },
  ): void {
    if (!kind || !message) {
      this.bannerEl.className = 'banner';
      this.bannerTextEl.textContent = '';
      this.bannerActionBtn.style.display = 'none';
      return;
    }
    this.bannerEl.className = `banner visible ${kind}`;
    this.bannerTextEl.textContent = message;
    if (action) {
      this.bannerActionBtn.textContent = action.label;
      this.bannerActionBtn.style.display = 'inline-block';
      this.bannerActionBtn.onclick = action.onClick;
    } else {
      this.bannerActionBtn.style.display = 'none';
      this.bannerActionBtn.onclick = null;
    }
  }

  showLoading(message = '正在加载字幕...'): void {
    this.clearRows();
    const wrap = document.createElement('div');
    wrap.className = 'empty-state';
    const spinner = document.createElement('div');
    spinner.className = 'spinner';
    const span = document.createElement('span');
    span.textContent = message;
    wrap.append(spinner, span);
    this.listEl.appendChild(wrap);
  }

  showEmptyMessage(message: string): void {
    this.clearRows();
    const wrap = document.createElement('div');
    wrap.className = 'empty-state';
    wrap.textContent = message;
    this.listEl.appendChild(wrap);
  }

  renderSentences(sentences: Sentence[], langCode: string, pendingTranslation: boolean): void {
    this.clearRows();
    if (sentences.length === 0) {
      this.showEmptyMessage('该视频没有可用字幕');
      return;
    }

    const frag = document.createDocumentFragment();

    for (const sentence of sentences) {
      const rowEl = document.createElement('div');
      rowEl.className = 'row';
      rowEl.dataset.sentenceId = sentence.id;

      const tsEl = document.createElement('span');
      tsEl.className = 'ts';
      tsEl.textContent = formatTimestamp(sentence.start);

      const contentEl = document.createElement('div');
      contentEl.className = 'content';

      const origEl = document.createElement('div');
      origEl.className = 'orig';

      const tokens = tokenizeSentence(sentence.text, langCode);
      const wordTokens: WordToken[] = [];
      const wordSpans: HTMLSpanElement[] = [];

      for (const tok of tokens) {
        if (tok.isWord) {
          const span = document.createElement('span');
          span.className = 'word';
          if (this.isVocabWord(tok.text)) {
            span.classList.add('is-vocab');
          }
          span.textContent = tok.text;
          span.dataset.wordIdx = String(tok.wordIndex);
          wordTokens.push(tok);
          wordSpans.push(span);

          const wordKey = `${sentence.id}:${tok.wordIndex}`;

          span.addEventListener('pointerdown', (e: PointerEvent) => {
            if (e.button !== 0) return;
            e.stopPropagation();

            // Shift + Click range selection within the same sentence
            if (e.shiftKey && this.shiftAnchor && this.shiftAnchor.sentenceId === sentence.id) {
              const lo = Math.min(this.shiftAnchor.wordIdx, tok.wordIndex);
              const hi = Math.max(this.shiftAnchor.wordIdx, tok.wordIndex);
              this.highlightWordRange(sentence.id, lo, hi);
              this.callbacks.onWordClickOrPin();
              this.suppressRowClickUntil = Date.now() + 180;
              const firstTok = wordTokens[lo];
              const lastTok = wordTokens[hi];
              if (firstTok && lastTok) {
                const phrase = sentence.text.slice(firstTok.startOffset, lastTok.endOffset).trim();
                const rect = computeWordRangeRect(wordSpans, lo, hi);
                if (phrase) {
                  this.callbacks.onLookupTerm(phrase, sentence, rect, 'click');
                }
              }
              return;
            }

            this.dragState = {
              sentenceId: sentence.id,
              startWordIdx: tok.wordIndex,
              endWordIdx: tok.wordIndex,
            };
            this.callbacks.onDragStateChange(true);
            this.highlightWordRange(sentence.id, tok.wordIndex, tok.wordIndex);
          });

          span.addEventListener('pointerenter', () => {
            if (this.dragState) {
              if (this.dragState.sentenceId !== sentence.id) return;
              this.dragState.endWordIdx = tok.wordIndex;
              const lo = Math.min(this.dragState.startWordIdx, tok.wordIndex);
              const hi = Math.max(this.dragState.startWordIdx, tok.wordIndex);
              this.highlightWordRange(sentence.id, lo, hi);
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

          span.addEventListener('click', (e: MouseEvent) => {
            // Prevent bubbling to row click (seek)
            e.stopPropagation();
          });

          origEl.appendChild(span);
        } else {
          origEl.appendChild(document.createTextNode(tok.text));
        }
      }

      const transEl = document.createElement('div');
      transEl.className = pendingTranslation ? 'trans is-pending' : 'trans';
      transEl.textContent = pendingTranslation ? '翻译中...' : '';

      contentEl.append(origEl, transEl);
      rowEl.append(tsEl, contentEl);

      rowEl.addEventListener('pointerenter', () => {
        this.callbacks.onRowHoverEnter?.({
          sentence,
          getRowRect: () => rowEl.getBoundingClientRect(),
          getPanelRect: () => this.panelEl.getBoundingClientRect(),
        });
      });

      rowEl.addEventListener('pointerleave', () => {
        this.callbacks.onRowHoverLeave?.(sentence.id);
      });

      rowEl.addEventListener('click', (e: MouseEvent) => {
        if (e.button !== 0) return;
        if (Date.now() < this.suppressRowClickUntil) return;
        if (!shouldSeekOnRowClick(e.target)) return;
        this.callbacks.onSeek(sentence.start, sentence.index);
      });

      this.rows.set(sentence.id, {
        rowEl,
        transEl,
        sentence,
        wordTokens,
        wordSpans,
      });
      this.orderedIds.push(sentence.id);
      frag.appendChild(rowEl);
    }

    this.listEl.appendChild(frag);
  }

  markTranslationsPending(): void {
    for (const row of this.rows.values()) {
      row.transEl.textContent = '翻译中...';
      row.transEl.classList.add('is-pending');
      row.transEl.classList.remove('is-failed');
      row.transEl.onclick = null;
    }
  }

  markBatchPending(sentenceIds: string[]): void {
    for (const id of sentenceIds) {
      const row = this.rows.get(id);
      if (!row) continue;
      row.transEl.textContent = '翻译中...';
      row.transEl.classList.add('is-pending');
      row.transEl.classList.remove('is-failed');
      row.transEl.onclick = null;
    }
  }

  markBatchFailed(sentenceIds: string[], onRetry: () => void): void {
    const handleClick = (e: MouseEvent) => {
      e.stopPropagation();
      this.markBatchPending(sentenceIds);
      onRetry();
    };
    for (const id of sentenceIds) {
      const row = this.rows.get(id);
      if (!row) continue;
      row.transEl.textContent = '翻译失败，点击重试';
      row.transEl.classList.remove('is-pending');
      row.transEl.classList.add('is-failed');
      row.transEl.onclick = handleClick;
    }
  }

  clearPendingPlaceholders(): void {
    for (const row of this.rows.values()) {
      if (row.transEl.classList.contains('is-pending')) {
        row.transEl.textContent = '';
        row.transEl.classList.remove('is-pending');
      }
    }
  }

  applyTranslations(map: Record<string, string>): void {
    for (const [id, text] of Object.entries(map)) {
      const row = this.rows.get(id);
      if (!row) continue;
      row.transEl.textContent = text;
      row.transEl.classList.remove('is-pending', 'is-failed');
      row.transEl.onclick = null;
    }
  }

  setActiveSentence(sentenceId: string | null, forceScroll = false): void {
    if (forceScroll) {
      this.resumeAutoScrollImmediately();
    }

    if (this.activeId !== sentenceId) {
      if (this.activeId) {
        this.rows.get(this.activeId)?.rowEl.classList.remove('is-active');
      }
      this.activeId = sentenceId;
      if (sentenceId) {
        this.rows.get(sentenceId)?.rowEl.classList.add('is-active');
      }
    }

    if (sentenceId && (forceScroll || Date.now() >= this.userScrollPausedUntil)) {
      this.scrollRowIntoPanel(sentenceId, !forceScroll);
    }
  }

  clearWordSelection(): void {
    for (const row of this.rows.values()) {
      for (const sp of row.wordSpans) {
        sp.classList.remove('is-selected');
      }
    }
  }

  setHoveredWord(wordKey: string | null): void {
    if (this.hoveredWordSpan) {
      this.hoveredWordSpan.classList.remove('is-hover-gloss');
      this.hoveredWordSpan = null;
    }
    if (!wordKey) return;
    const sep = wordKey.lastIndexOf(':');
    if (sep <= 0) return;
    const sentenceId = wordKey.slice(0, sep);
    const wordIdx = Number(wordKey.slice(sep + 1));
    const row = this.rows.get(sentenceId);
    const span = Number.isInteger(wordIdx) ? row?.wordSpans[wordIdx] : undefined;
    if (span) {
      span.classList.add('is-hover-gloss');
      this.hoveredWordSpan = span;
    }
  }

  destroy(): void {
    window.removeEventListener('pointerup', this.handleWindowPointerUp);
    if (this.resumeScrollTimer !== null) {
      window.clearTimeout(this.resumeScrollTimer);
    }
    this.unmount();
  }

  private highlightWordRange(sentenceId: string, lo: number, hi: number): void {
    this.clearWordSelection();
    const row = this.rows.get(sentenceId);
    if (!row) return;
    for (let i = lo; i <= hi; i++) {
      row.wordSpans[i]?.classList.add('is-selected');
    }
  }

  private clearRows(): void {
    this.rows.clear();
    this.orderedIds = [];
    this.activeId = null;
    this.dragState = null;
    this.shiftAnchor = null;
    this.listEl.innerHTML = '';
    this.jumpBtn.classList.remove('visible');
  }

  private pauseAutoScroll(): void {
    this.userScrollPausedUntil = Date.now() + MANUAL_SCROLL_PAUSE_MS;
    if (this.activeId) {
      this.jumpBtn.classList.add('visible');
    }
    if (this.resumeScrollTimer !== null) {
      window.clearTimeout(this.resumeScrollTimer);
    }
    this.resumeScrollTimer = window.setTimeout(() => {
      this.resumeScrollTimer = null;
      this.jumpBtn.classList.remove('visible');
    }, MANUAL_SCROLL_PAUSE_MS + 50);
  }

  private resumeAutoScrollImmediately(): void {
    this.userScrollPausedUntil = 0;
    if (this.resumeScrollTimer !== null) {
      window.clearTimeout(this.resumeScrollTimer);
      this.resumeScrollTimer = null;
    }
    this.jumpBtn.classList.remove('visible');
  }

  private scrollRowIntoPanel(sentenceId: string, smooth: boolean): void {
    if (this.collapsed) return;
    const row = this.rows.get(sentenceId);
    if (!row) return;

    const list = this.listEl;
    const rowEl = row.rowEl;
    const listHeight = list.clientHeight;
    if (listHeight <= 0) return;

    const rowTop = rowEl.offsetTop;
    const rowBottom = rowTop + rowEl.offsetHeight;
    const viewTop = list.scrollTop;
    const viewBottom = viewTop + listHeight;

    // Only scroll if row is outside the comfortable middle band
    const padTop = listHeight * 0.2;
    const padBot = listHeight * 0.25;
    if (rowTop >= viewTop + padTop && rowBottom <= viewBottom - padBot) {
      return;
    }

    const targetTop = Math.max(0, rowTop - listHeight * 0.32);
    this.programmaticScroll = true;
    list.scrollTo({
      top: targetTop,
      behavior: smooth ? 'smooth' : 'auto',
    });
    window.setTimeout(() => {
      this.programmaticScroll = false;
    }, 350);
  }
}

function computeWordRangeRect(spans: HTMLSpanElement[], lo: number, hi: number): DOMRect {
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
