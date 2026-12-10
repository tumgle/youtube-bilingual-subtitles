import { computeSentenceTooltipPosition, type RectLike } from './sentence-hover-controller';

export interface WordGlossData {
  word: string;
  meaning: string;
}

export const TOOLTIP_SHADOW_CSS = `
:host {
  all: initial;
  position: fixed;
  top: 0;
  left: 0;
  z-index: 2147483645;
  pointer-events: none;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
}

*, *::before, *::after {
  box-sizing: border-box;
}

.card {
  position: fixed;
  display: none;
  min-width: 240px;
  max-width: 400px;
  padding: 13px 18px;
  border-radius: 14px;
  background: #222224;
  border: 1px solid rgba(255, 255, 255, 0.08);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.42);
  color: #f4f4f5;
  font-size: 15.5px;
  line-height: 1.55;
  text-align: right;
  word-break: break-word;
  pointer-events: none;
}

.card.visible {
  display: block;
}

.card.is-fallback {
  text-align: left;
  font-size: 14px;
  padding: 10px 14px;
  border-radius: 10px;
}

.gloss-section {
  display: none;
  padding-bottom: 10px;
  margin-bottom: 10px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.28);
  font-size: 15.5px;
  line-height: 1.45;
}

.gloss-section.visible {
  display: block;
}

.gloss-word {
  color: #c9c46b;
  font-weight: 500;
}

.gloss-sep {
  color: #c9c46b;
  margin: 0 5px;
}

.gloss-meaning {
  color: #f4f4f5;
}

.sentence-section {
  color: #f4f4f5;
}

.loading-row {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  color: #a1a1aa;
  font-size: 13.5px;
}

.spinner {
  width: 13px;
  height: 13px;
  border: 2px solid rgba(255, 255, 255, 0.18);
  border-top-color: #c9c46b;
  border-radius: 50%;
  animation: spin 0.7s linear infinite;
  flex-shrink: 0;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

.translation-text {
  color: #f4f4f5;
}

.error-text {
  color: #fca5a5;
  font-size: 13px;
}
`;

/**
 * LR-style dark rounded floating card placed to the left of the sidebar in original-only mode.
 * Supports optional top word-gloss section (`word : short meaning`) separated by a hairline
 * from the bottom sentence translation section.
 */
export class SentenceTranslationTooltip {
  private readonly host: HTMLDivElement;
  private readonly shadow: ShadowRoot;
  private readonly card: HTMLDivElement;
  private readonly glossSection: HTMLDivElement;
  private readonly glossWordEl: HTMLSpanElement;
  private readonly glossSepEl: HTMLSpanElement;
  private readonly glossMeaningEl: HTMLSpanElement;
  private readonly sentenceSection: HTMLDivElement;

  private visible = false;
  private lastRowRect: RectLike | null = null;
  private lastPanelRect: RectLike | null = null;

  constructor() {
    this.host = document.createElement('div');
    this.host.id = 'yt-sub-sentence-tooltip-host';
    this.shadow = this.host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = TOOLTIP_SHADOW_CSS;
    this.shadow.appendChild(style);

    this.card = document.createElement('div');
    this.card.className = 'card';
    this.card.setAttribute('role', 'tooltip');

    this.glossSection = document.createElement('div');
    this.glossSection.className = 'gloss-section';
    this.glossWordEl = document.createElement('span');
    this.glossWordEl.className = 'gloss-word';
    this.glossSepEl = document.createElement('span');
    this.glossSepEl.className = 'gloss-sep';
    this.glossSepEl.textContent = ':';
    this.glossMeaningEl = document.createElement('span');
    this.glossMeaningEl.className = 'gloss-meaning';
    this.glossSection.append(this.glossWordEl, this.glossSepEl, this.glossMeaningEl);

    this.sentenceSection = document.createElement('div');
    this.sentenceSection.className = 'sentence-section';

    this.card.append(this.glossSection, this.sentenceSection);
    this.shadow.appendChild(this.card);
  }

  mount(): void {
    const targetParent = document.fullscreenElement || document.documentElement;
    if (this.host.parentElement !== targetParent) {
      targetParent.appendChild(this.host);
    }
  }

  isVisible(): boolean {
    return this.visible;
  }

  setWordGloss(gloss: WordGlossData | null): void {
    this.renderGloss(gloss);
    if (this.visible && this.lastRowRect && this.lastPanelRect) {
      this.positionCard(this.lastRowRect, this.lastPanelRect);
    }
  }

  showLoading(rowRect: RectLike, panelRect: RectLike, gloss?: WordGlossData | null): void {
    this.mount();
    this.visible = true;
    this.lastRowRect = rowRect;
    this.lastPanelRect = panelRect;
    if (gloss !== undefined) {
      this.renderGloss(gloss);
    }

    this.sentenceSection.innerHTML = '';
    const row = document.createElement('div');
    row.className = 'loading-row';
    const spinner = document.createElement('span');
    spinner.className = 'spinner';
    const text = document.createElement('span');
    text.textContent = '翻译中…';
    row.append(spinner, text);
    this.sentenceSection.appendChild(row);

    this.card.classList.add('visible');
    this.positionCard(rowRect, panelRect);
  }

  showTranslation(
    translation: string,
    rowRect: RectLike,
    panelRect: RectLike,
    gloss?: WordGlossData | null,
  ): void {
    this.mount();
    this.visible = true;
    this.lastRowRect = rowRect;
    this.lastPanelRect = panelRect;
    if (gloss !== undefined) {
      this.renderGloss(gloss);
    }

    this.sentenceSection.innerHTML = '';
    const textEl = document.createElement('div');
    textEl.className = 'translation-text';
    textEl.textContent = translation;
    this.sentenceSection.appendChild(textEl);

    this.card.classList.add('visible');
    this.positionCard(rowRect, panelRect);
  }

  showError(
    message: string,
    rowRect: RectLike,
    panelRect: RectLike,
    gloss?: WordGlossData | null,
  ): void {
    this.mount();
    this.visible = true;
    this.lastRowRect = rowRect;
    this.lastPanelRect = panelRect;
    if (gloss !== undefined) {
      this.renderGloss(gloss);
    }

    this.sentenceSection.innerHTML = '';
    const errEl = document.createElement('div');
    errEl.className = 'error-text';
    errEl.textContent = message;
    this.sentenceSection.appendChild(errEl);

    this.card.classList.add('visible');
    this.positionCard(rowRect, panelRect);
  }

  hide(): void {
    if (!this.visible) return;
    this.visible = false;
    this.lastRowRect = null;
    this.lastPanelRect = null;
    this.card.classList.remove('visible', 'is-fallback');
    this.renderGloss(null);
    this.sentenceSection.innerHTML = '';
  }

  private renderGloss(gloss: WordGlossData | null): void {
    if (gloss && gloss.word.trim() && gloss.meaning.trim()) {
      this.glossWordEl.textContent = gloss.word.trim();
      this.glossMeaningEl.textContent = gloss.meaning.trim();
      this.glossSection.classList.add('visible');
    } else {
      this.glossWordEl.textContent = '';
      this.glossMeaningEl.textContent = '';
      this.glossSection.classList.remove('visible');
    }
  }

  private positionCard(rowRect: RectLike, panelRect: RectLike): void {
    const isFullscreen = Boolean(document.fullscreenElement);
    // First pass: apply maxWidth so getBoundingClientRect() measures wrapped height accurately
    const initial = computeSentenceTooltipPosition({
      rowRect,
      panelRect,
      tooltipSize: { width: 380, height: 52 },
      viewport: { width: window.innerWidth, height: window.innerHeight },
      isFullscreen,
    });
    this.card.classList.toggle('is-fallback', initial.placement !== 'left');
    this.card.style.maxWidth = `${initial.maxWidth}px`;

    const measured = this.card.getBoundingClientRect();
    const pos = computeSentenceTooltipPosition({
      rowRect,
      panelRect,
      tooltipSize: {
        width: measured.width || initial.maxWidth,
        height: measured.height || 52,
      },
      viewport: {
        width: window.innerWidth,
        height: window.innerHeight,
      },
      isFullscreen,
    });

    this.card.classList.toggle('is-fallback', pos.placement !== 'left');
    this.card.style.maxWidth = `${pos.maxWidth}px`;
    this.card.style.left = `${pos.left}px`;
    this.card.style.top = `${pos.top}px`;
  }
}
