import type { LookupResult, LookupTrigger } from '../shared/types';
import { POPOVER_SHADOW_CSS } from './styles';

export interface PopoverCallbacks {
  onOpen: (trigger: LookupTrigger) => void;
  onClose: (resumeVideo: boolean) => void;
  onOpenOptions: () => void;
  onToggleSave?: (result: LookupResult) => Promise<boolean> | boolean;
  onPointerEnter?: () => void;
  onPointerLeave?: () => void;
}

export class LookupPopover {
  private host: HTMLDivElement;
  private shadow: ShadowRoot;
  private box: HTMLDivElement;
  private visible = false;
  private loading = false;
  private mode: 'pinned' | 'hover' | null = null;
  private currentTerm = '';
  private currentLang = 'en-US';
  private callbacks: PopoverCallbacks;
  private openedAt = 0;

  private readonly handleDocPointerDown: (e: PointerEvent) => void;
  private readonly handleDocKeyDown: (e: KeyboardEvent) => void;

  constructor(callbacks: PopoverCallbacks) {
    this.callbacks = callbacks;

    this.host = document.createElement('div');
    this.host.id = 'yt-sub-lookup-popover-host';
    this.shadow = this.host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = POPOVER_SHADOW_CSS;
    this.shadow.appendChild(style);

    this.box = document.createElement('div');
    this.box.className = 'popover';
    this.box.setAttribute('role', 'dialog');
    this.box.setAttribute('aria-label', '查词释义');
    this.box.addEventListener('pointerenter', () => {
      this.callbacks.onPointerEnter?.();
    });
    this.box.addEventListener('pointerleave', () => {
      this.callbacks.onPointerLeave?.();
    });
    this.shadow.appendChild(this.box);

    this.handleDocPointerDown = (e: PointerEvent) => {
      if (!this.visible) return;
      // Ignore the pointerdown that just opened this popover
      if (Date.now() - this.openedAt < 120) return;
      const path = e.composedPath();
      if (path.includes(this.host) || path.includes(this.box)) {
        return;
      }
      // If user starts clicking/dragging another word in the panel, panel will handle opening a new lookup
      const clickedWord = path.some(
        (node) => node instanceof HTMLElement && node.classList?.contains('word'),
      );
      if (clickedWord) return;

      this.close(true);
    };

    this.handleDocKeyDown = (e: KeyboardEvent) => {
      if (!this.visible) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.close(true);
      }
    };

    document.addEventListener('pointerdown', this.handleDocPointerDown, true);
    document.addEventListener('keydown', this.handleDocKeyDown, true);
  }

  mount(): void {
    // Mount inside active fullscreen element when in fullscreen mode so popover remains visible!
    const targetParent = document.fullscreenElement || document.documentElement;
    if (this.host.parentElement !== targetParent) {
      targetParent.appendChild(this.host);
    }
  }

  setTheme(dark: boolean): void {
    this.host.setAttribute('data-theme', dark ? 'dark' : 'light');
  }

  isOpen(): boolean {
    return this.visible;
  }

  isPinned(): boolean {
    return this.visible && this.mode === 'pinned';
  }

  isHoverOpen(): boolean {
    return this.visible && this.mode === 'hover';
  }

  isLoading(): boolean {
    return this.visible && this.loading;
  }

  showLoading(
    term: string,
    sourceLang: string,
    anchorRect: DOMRect,
    trigger: LookupTrigger = 'click',
  ): void {
    this.mount();
    const wasVisible = this.visible;
    const prevMode = this.mode;
    const nextMode = trigger === 'hover' ? 'hover' : 'pinned';

    this.visible = true;
    this.loading = true;
    this.mode = nextMode;
    this.openedAt = Date.now();
    this.currentTerm = term;
    this.currentLang = mapLangToSpeechLocale(sourceLang);

    this.box.innerHTML = '';
    this.box.appendChild(this.buildHeader(term));

    const loading = document.createElement('div');
    loading.className = 'loading-row';
    const spinner = document.createElement('div');
    spinner.className = 'pop-spinner';
    const label = document.createElement('span');
    label.textContent = '正在查询释义...';
    loading.append(spinner, label);
    this.box.appendChild(loading);

    this.box.classList.add('visible');
    this.positionNear(anchorRect);

    if (!wasVisible || (prevMode === 'hover' && nextMode === 'pinned')) {
      this.callbacks.onOpen(trigger);
    }
  }

  showResult(result: LookupResult, anchorRect: DOMRect, isSaved = false): void {
    if (!this.visible) return;
    this.loading = false;

    this.currentTerm = result.word;
    this.box.innerHTML = '';
    this.box.appendChild(
      this.buildHeader(result.word, result.lemma, !result.notFound ? result : undefined, isSaved),
    );

    if (result.fallbackNotice) {
      const notice = document.createElement('div');
      notice.className = 'fallback-notice';
      notice.textContent = result.fallbackNotice;
      this.box.appendChild(notice);
    }

    // Meta row: phonetic, pos, source badge
    const meta = document.createElement('div');
    meta.className = 'meta-row';

    if (result.phonetic) {
      const ph = document.createElement('span');
      ph.className = 'phonetic';
      ph.textContent = result.phonetic;
      meta.appendChild(ph);
    }

    if (result.pos) {
      const pos = document.createElement('span');
      pos.className = 'pos-badge';
      pos.textContent = result.pos;
      meta.appendChild(pos);
    }

    const sourceBadge = document.createElement('span');
    sourceBadge.className = 'source-badge';
    const sourceLabel =
      result.source === 'llm'
        ? '大模型'
        : result.source === 'chrome'
          ? 'Chrome 翻译'
          : '离线词典';
    sourceBadge.textContent = result.cached ? `${sourceLabel} · 缓存` : sourceLabel;
    meta.appendChild(sourceBadge);
    this.box.appendChild(meta);

    if (result.notFound) {
      const nf = document.createElement('div');
      nf.className = 'not-found-box';
      const p = document.createElement('div');
      p.textContent = result.commonMeaning || '词典未收录，可配置大模型查询';
      nf.appendChild(p);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'config-link';
      btn.textContent = '前往配置大模型';
      btn.addEventListener('click', () => this.callbacks.onOpenOptions());
      nf.appendChild(btn);
      this.box.appendChild(nf);
    } else {
      if (result.source === 'llm' && result.contextMeaning) {
        const ctxBox = document.createElement('div');
        ctxBox.className = 'context-box';
        const lbl = document.createElement('div');
        lbl.className = 'section-label';
        lbl.textContent = '在本句中的意思';
        const txt = document.createElement('div');
        txt.className = 'context-text';
        txt.textContent = result.contextMeaning;
        ctxBox.append(lbl, txt);
        this.box.appendChild(ctxBox);
      }

      if (result.commonMeaning) {
        const comLbl = document.createElement('div');
        comLbl.className = 'common-label';
        comLbl.textContent = result.source === 'llm' ? '常用释义' : '释义';
        const comTxt = document.createElement('div');
        comTxt.className = 'common-text';
        comTxt.textContent = result.commonMeaning;
        this.box.append(comLbl, comTxt);
      }

      if (result.chromeTranslation) {
        const ctRow = document.createElement('div');
        ctRow.className = 'chrome-trans-row';
        const ctLabel = document.createElement('span');
        ctLabel.className = 'chrome-trans-label';
        ctLabel.textContent = 'Chrome 翻译：';
        const ctVal = document.createElement('span');
        ctVal.textContent = result.chromeTranslation;
        ctRow.append(ctLabel, ctVal);
        this.box.appendChild(ctRow);
      }
    }

    this.positionNear(anchorRect);
  }

  showError(message: string, anchorRect: DOMRect, showConfigBtn = false): void {
    if (!this.visible) return;
    this.loading = false;
    this.box.innerHTML = '';
    this.box.appendChild(this.buildHeader(this.currentTerm));

    const err = document.createElement('div');
    err.className = 'error-box';
    err.textContent = message;
    this.box.appendChild(err);

    if (showConfigBtn) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'config-link';
      btn.textContent = '打开设置页';
      btn.addEventListener('click', () => this.callbacks.onOpenOptions());
      this.box.appendChild(btn);
    }

    this.positionNear(anchorRect);
  }

  close(resumeVideo = true): void {
    if (!this.visible) return;
    this.visible = false;
    this.loading = false;
    this.mode = null;
    this.box.classList.remove('visible');
    try {
      window.speechSynthesis?.cancel();
    } catch {
      // ignore
    }
    this.callbacks.onClose(resumeVideo);
  }

  destroy(): void {
    this.close(false);
    document.removeEventListener('pointerdown', this.handleDocPointerDown, true);
    document.removeEventListener('keydown', this.handleDocKeyDown, true);
    this.host.remove();
  }

  private buildHeader(
    term: string,
    lemma?: string,
    saveableResult?: LookupResult,
    isSaved = false,
  ): HTMLElement {
    const header = document.createElement('div');
    header.className = 'pop-header';

    const termGroup = document.createElement('div');
    termGroup.className = 'term-group';

    const termEl = document.createElement('span');
    termEl.className = 'term';
    termEl.textContent = term;
    termGroup.appendChild(termEl);

    if (lemma && lemma.toLowerCase() !== term.toLowerCase()) {
      const lemmaEl = document.createElement('span');
      lemmaEl.className = 'lemma-tag';
      lemmaEl.textContent = `原形: ${lemma}`;
      termGroup.appendChild(lemmaEl);
    }

    const actions = document.createElement('div');
    actions.className = 'pop-actions';

    if (saveableResult && this.callbacks.onToggleSave) {
      const starBtn = document.createElement('button');
      starBtn.type = 'button';
      starBtn.className = isSaved ? 'star-btn is-saved' : 'star-btn';
      starBtn.textContent = isSaved ? '★ 已收藏' : '☆ 收藏';
      starBtn.title = isSaved ? '取消收藏' : '加入生词本';
      starBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const nextSaved = await this.callbacks.onToggleSave!(saveableResult);
        starBtn.className = nextSaved ? 'star-btn is-saved' : 'star-btn';
        starBtn.textContent = nextSaved ? '★ 已收藏' : '☆ 收藏';
        starBtn.title = nextSaved ? '取消收藏' : '加入生词本';
      });
      actions.appendChild(starBtn);
    }

    const speakBtn = document.createElement('button');
    speakBtn.type = 'button';
    speakBtn.className = 'pop-btn';
    speakBtn.title = '朗读发音';
    speakBtn.setAttribute('aria-label', '朗读发音');
    speakBtn.textContent = '🔊';
    speakBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.speak(term);
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'pop-btn';
    closeBtn.title = '关闭 (Esc)';
    closeBtn.setAttribute('aria-label', '关闭');
    closeBtn.textContent = '✕';
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.close(true);
    });

    actions.append(speakBtn, closeBtn);
    header.append(termGroup, actions);
    return header;
  }

  private speak(text: string): void {
    if (!('speechSynthesis' in window) || !text.trim()) return;
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = this.currentLang;
      utter.rate = 0.95;
      window.speechSynthesis.speak(utter);
    } catch {
      // ignore TTS errors
    }
  }

  private positionNear(anchor: DOMRect): void {
    // Measure popover after making it visible
    const popRect = this.box.getBoundingClientRect();
    const popW = popRect.width || 330;
    const popH = popRect.height || 180;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 10;

    let left = anchor.left;
    if (left + popW > vw - margin) {
      left = vw - popW - margin;
    }
    if (left < margin) {
      left = margin;
    }

    let top = anchor.bottom + 8;
    if (top + popH > vh - margin) {
      // Flip above anchor if there's more room above
      const aboveTop = anchor.top - popH - 8;
      top = aboveTop >= margin ? aboveTop : Math.max(margin, vh - popH - margin);
    }

    this.box.style.left = `${Math.round(left)}px`;
    this.box.style.top = `${Math.round(top)}px`;
  }
}

function mapLangToSpeechLocale(langCode: string): string {
  const lower = (langCode || 'en').toLowerCase();
  if (lower.startsWith('en')) return 'en-US';
  if (lower === 'zh-hans' || lower === 'zh-cn') return 'zh-CN';
  if (lower === 'zh-hant' || lower === 'zh-tw') return 'zh-TW';
  if (lower.startsWith('ja')) return 'ja-JP';
  if (lower.startsWith('ko')) return 'ko-KR';
  if (lower.startsWith('fr')) return 'fr-FR';
  if (lower.startsWith('de')) return 'de-DE';
  if (lower.startsWith('es')) return 'es-ES';
  return lower;
}
