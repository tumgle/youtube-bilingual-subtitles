import { computeSentenceTooltipPosition, type RectLike } from './sentence-hover-controller';

const TOOLTIP_SHADOW_CSS = `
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
  padding: 9px 12px;
  border-radius: 10px;
  background: rgba(24, 24, 27, 0.96);
  border: 1px solid rgba(255, 255, 255, 0.14);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.36);
  color: #f4f4f5;
  font-size: 13px;
  line-height: 1.5;
  word-break: break-word;
  pointer-events: none;
}

.card.visible {
  display: block;
}

.loading-row {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  color: #a1a1aa;
  font-size: 12px;
}

.spinner {
  width: 12px;
  height: 12px;
  border: 2px solid rgba(255, 255, 255, 0.18);
  border-top-color: #60a5fa;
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
  font-size: 12px;
}
`;

/**
 * Dark rounded floating card displaying a single hovered sentence's translation in original-only mode.
 */
export class SentenceTranslationTooltip {
  private readonly host: HTMLDivElement;
  private readonly shadow: ShadowRoot;
  private readonly card: HTMLDivElement;
  private visible = false;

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

  showLoading(rowRect: RectLike, panelRect: RectLike): void {
    this.mount();
    this.visible = true;
    this.card.innerHTML = '';

    const row = document.createElement('div');
    row.className = 'loading-row';
    const spinner = document.createElement('span');
    spinner.className = 'spinner';
    const text = document.createElement('span');
    text.textContent = '翻译中…';
    row.append(spinner, text);
    this.card.appendChild(row);

    this.card.classList.add('visible');
    this.positionCard(rowRect, panelRect);
  }

  showTranslation(translation: string, rowRect: RectLike, panelRect: RectLike): void {
    this.mount();
    this.visible = true;
    this.card.innerHTML = '';

    const textEl = document.createElement('div');
    textEl.className = 'translation-text';
    textEl.textContent = translation;
    this.card.appendChild(textEl);

    this.card.classList.add('visible');
    this.positionCard(rowRect, panelRect);
  }

  showError(message: string, rowRect: RectLike, panelRect: RectLike): void {
    this.mount();
    this.visible = true;
    this.card.innerHTML = '';

    const errEl = document.createElement('div');
    errEl.className = 'error-text';
    errEl.textContent = message;
    this.card.appendChild(errEl);

    this.card.classList.add('visible');
    this.positionCard(rowRect, panelRect);
  }

  hide(): void {
    if (!this.visible) return;
    this.visible = false;
    this.card.classList.remove('visible');
    this.card.innerHTML = '';
  }

  private positionCard(rowRect: RectLike, panelRect: RectLike): void {
    const maxW = Math.max(
      180,
      Math.min(340, Math.floor((panelRect.width || rowRect.width || 340) - 16), window.innerWidth - 16),
    );
    this.card.style.maxWidth = `${maxW}px`;

    const measured = this.card.getBoundingClientRect();
    const pos = computeSentenceTooltipPosition({
      rowRect,
      panelRect,
      tooltipSize: {
        width: measured.width || maxW,
        height: measured.height || 44,
      },
      viewport: {
        width: window.innerWidth,
        height: window.innerHeight,
      },
    });

    this.card.style.maxWidth = `${pos.maxWidth}px`;
    this.card.style.left = `${pos.left}px`;
    this.card.style.top = `${pos.top}px`;
  }
}
