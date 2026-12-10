export const PANEL_SHADOW_CSS = `
:host {
  --bg-panel: #ffffff;
  --bg-surface: #f8f9fa;
  --bg-hover: #f1f3f5;
  --bg-active: #eef4ff;
  --border-color: rgba(0, 0, 0, 0.1);
  --border-strong: rgba(0, 0, 0, 0.16);
  --text-primary: #0f0f0f;
  --text-secondary: #535862;
  --text-muted: #717680;
  --accent: #2563eb;
  --accent-soft: rgba(37, 99, 235, 0.14);
  --word-hover-bg: rgba(37, 99, 235, 0.1);
  --word-gloss-bg: rgba(0, 0, 0, 0.12);
  --word-select-bg: rgba(37, 99, 235, 0.24);
  --danger-bg: #fef2f2;
  --danger-border: #fecaca;
  --danger-text: #b91c1c;
  --warn-bg: #fffbeb;
  --warn-border: #fde68a;
  --warn-text: #92400e;
  --scrollbar-thumb: rgba(0, 0, 0, 0.2);
  --shadow-panel: 0 1px 3px rgba(0, 0, 0, 0.06);

  display: block;
  width: 100%;
  margin-bottom: 16px;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  font-size: 13px;
  line-height: 1.5;
  color: var(--text-primary);
  box-sizing: border-box;
}

:host([data-theme="dark"]) {
  --bg-panel: #18181b;
  --bg-surface: #202024;
  --bg-hover: #27272c;
  --bg-active: rgba(59, 130, 246, 0.18);
  --border-color: rgba(255, 255, 255, 0.12);
  --border-strong: rgba(255, 255, 255, 0.2);
  --text-primary: #f4f4f5;
  --text-secondary: #b4b4be;
  --text-muted: #8a8a96;
  --accent: #60a5fa;
  --accent-soft: rgba(96, 165, 250, 0.2);
  --word-hover-bg: rgba(96, 165, 250, 0.16);
  --word-gloss-bg: rgba(255, 255, 255, 0.22);
  --word-select-bg: rgba(96, 165, 250, 0.34);
  --danger-bg: rgba(185, 28, 28, 0.18);
  --danger-border: rgba(248, 113, 113, 0.35);
  --danger-text: #fca5a5;
  --warn-bg: rgba(180, 83, 9, 0.2);
  --warn-border: rgba(251, 191, 36, 0.35);
  --warn-text: #fcd34d;
  --scrollbar-thumb: rgba(255, 255, 255, 0.22);
  --shadow-panel: 0 2px 8px rgba(0, 0, 0, 0.35);
}

*, *::before, *::after {
  box-sizing: border-box;
}

.panel {
  display: flex;
  flex-direction: column;
  width: 100%;
  background: var(--bg-panel);
  border: 1px solid var(--border-color);
  border-radius: 12px;
  overflow: hidden;
  box-shadow: var(--shadow-panel);
  position: relative;
}

.panel.is-collapsed {
  height: auto !important;
  min-height: 0 !important;
}

.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border-color);
  flex-shrink: 0;
}

.panel.is-collapsed .header {
  border-bottom: none;
}

.header-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.logo-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--accent);
  flex-shrink: 0;
}

.title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
}

.progress-pill {
  font-size: 11px;
  color: var(--text-muted);
  background: var(--bg-hover);
  padding: 2px 7px;
  border-radius: 999px;
  white-space: nowrap;
  display: none;
}

.progress-pill.visible {
  display: inline-flex;
  align-items: center;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
  padding: 0;
  font-size: 14px;
}

.icon-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 8px 12px;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border-color);
  flex-shrink: 0;
}

.panel.is-collapsed .toolbar,
.panel.is-collapsed .controls-bar,
.panel.is-collapsed .banner,
.panel.is-collapsed .body-wrap {
  display: none;
}

.controls-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 6px 12px;
  background: var(--bg-panel);
  border-bottom: 1px solid var(--border-color);
  flex-shrink: 0;
}

.controls-group {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.ctrl-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  height: 26px;
  padding: 0 8px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 11.5px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
  white-space: nowrap;
}

.ctrl-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.ctrl-btn.is-on {
  background: var(--accent-soft);
  border-color: var(--accent);
  color: var(--accent);
  font-weight: 600;
}

.mode-toggle {
  display: inline-flex;
  background: var(--bg-panel);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  padding: 2px;
  flex-shrink: 0;
}

.mode-btn {
  border: none;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  padding: 3px 9px;
  border-radius: 6px;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
  font-family: inherit;
}

.mode-btn.active {
  background: var(--accent);
  color: #ffffff;
}

.select-ctrl {
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--border-color);
  border-radius: 7px;
  background: var(--bg-panel);
  color: var(--text-primary);
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
  max-width: 145px;
  outline: none;
}

.select-ctrl:focus {
  border-color: var(--accent);
}

.select-track {
  flex: 1 1 120px;
  max-width: none;
  min-width: 110px;
}

.banner {
  display: none;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  font-size: 12px;
  line-height: 1.45;
  border-bottom: 1px solid var(--border-color);
  flex-shrink: 0;
}

.banner.visible {
  display: flex;
}

.banner.error {
  background: var(--danger-bg);
  border-bottom-color: var(--danger-border);
  color: var(--danger-text);
}

.banner.warn {
  background: var(--warn-bg);
  border-bottom-color: var(--warn-border);
  color: var(--warn-text);
}

.banner-text {
  flex: 1;
  min-width: 0;
  word-break: break-word;
}

.banner-action {
  border: 1px solid currentColor;
  background: transparent;
  color: inherit;
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 6px;
  cursor: pointer;
  white-space: nowrap;
  font-family: inherit;
}

.banner-action:hover {
  opacity: 0.85;
}

.body-wrap {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.list {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 6px 0;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: var(--scrollbar-thumb) transparent;
}

.list::-webkit-scrollbar {
  width: 6px;
}

.list::-webkit-scrollbar-track {
  background: transparent;
}

.list::-webkit-scrollbar-thumb {
  background: var(--scrollbar-thumb);
  border-radius: 999px;
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: 40px 20px;
  color: var(--text-muted);
  gap: 8px;
  font-size: 13px;
}

.spinner {
  width: 20px;
  height: 20px;
  border: 2px solid var(--border-strong);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: spin 0.7s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

.row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 8px 12px 8px 10px;
  border-left: 3px solid transparent;
  cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease;
}

.row:hover {
  background: var(--bg-hover);
}

.row.is-active {
  background: var(--bg-active);
  border-left-color: var(--accent);
}

.ts {
  flex-shrink: 0;
  min-width: 44px;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--text-muted);
  padding-top: 2px;
  user-select: none;
}

.row.is-active .ts {
  color: var(--accent);
  font-weight: 600;
}

.content {
  flex: 1;
  min-width: 0;
}

.orig {
  font-size: 14px;
  line-height: 1.55;
  color: var(--text-primary);
  word-wrap: break-word;
  user-select: none;
  -webkit-user-select: none;
}

.word {
  cursor: pointer;
  border-radius: 3px;
  padding: 0 1px;
  transition: background 0.1s ease;
}

.word:hover {
  text-decoration: underline;
  text-underline-offset: 3px;
  text-decoration-thickness: 1.5px;
  text-decoration-color: var(--accent);
  background: var(--word-hover-bg);
}

.word.is-hover-gloss {
  background: var(--word-gloss-bg);
  border-radius: 4px;
  padding: 0 2px;
  text-decoration: none;
}

.word.is-selected {
  background: var(--word-select-bg);
  text-decoration: underline;
  text-decoration-color: var(--accent);
}

.word.is-vocab {
  text-decoration: underline;
  text-decoration-style: solid;
  text-decoration-thickness: 2px;
  text-underline-offset: 3px;
  text-decoration-color: #f59e0b;
}

.trans {
  margin-top: 3px;
  font-size: 13px;
  line-height: 1.48;
  color: var(--text-secondary);
  word-wrap: break-word;
}

.trans.is-pending {
  color: var(--text-muted);
  font-style: italic;
  font-size: 12px;
}

.trans.is-failed {
  color: var(--danger-text);
  font-size: 12px;
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 2px;
}

.trans.is-failed:hover {
  opacity: 0.85;
}

.panel.mode-original .trans {
  display: none;
}

.jump-active-btn {
  position: absolute;
  bottom: 12px;
  right: 14px;
  display: none;
  align-items: center;
  gap: 5px;
  padding: 5px 11px;
  border: 1px solid var(--border-strong);
  border-radius: 999px;
  background: var(--bg-panel);
  color: var(--accent);
  font-size: 12px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  box-shadow: 0 3px 10px rgba(0, 0, 0, 0.16);
  z-index: 4;
}

.jump-active-btn.visible {
  display: inline-flex;
}

.jump-active-btn:hover {
  background: var(--bg-hover);
}
`;

export const POPOVER_SHADOW_CSS = `
:host {
  --pop-bg: #ffffff;
  --pop-surface: #f8fafc;
  --pop-border: rgba(0, 0, 0, 0.12);
  --pop-text: #0f172a;
  --pop-secondary: #475569;
  --pop-muted: #64748b;
  --pop-accent: #2563eb;
  --pop-accent-bg: rgba(37, 99, 235, 0.08);
  --pop-accent-border: rgba(37, 99, 235, 0.22);
  --pop-shadow: 0 12px 32px rgba(0, 0, 0, 0.18), 0 2px 6px rgba(0, 0, 0, 0.08);

  position: fixed;
  top: 0;
  left: 0;
  z-index: 2147483640;
  pointer-events: none;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  font-size: 13px;
  line-height: 1.5;
  color: var(--pop-text);
}

:host([data-theme="dark"]) {
  --pop-bg: #1e1e24;
  --pop-surface: #272730;
  --pop-border: rgba(255, 255, 255, 0.14);
  --pop-text: #f4f4f5;
  --pop-secondary: #c4c4cf;
  --pop-muted: #9393a3;
  --pop-accent: #60a5fa;
  --pop-accent-bg: rgba(96, 165, 250, 0.12);
  --pop-accent-border: rgba(96, 165, 250, 0.28);
  --pop-shadow: 0 14px 36px rgba(0, 0, 0, 0.55), 0 2px 8px rgba(0, 0, 0, 0.35);
}

*, *::before, *::after {
  box-sizing: border-box;
}

.popover {
  position: fixed;
  width: 330px;
  max-width: calc(100vw - 24px);
  max-height: 380px;
  overflow-y: auto;
  background: var(--pop-bg);
  border: 1px solid var(--pop-border);
  border-radius: 12px;
  box-shadow: var(--pop-shadow);
  padding: 12px 14px;
  pointer-events: auto;
  display: none;
}

.popover.visible {
  display: block;
}

.pop-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}

.term-group {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
}

.term {
  font-size: 16px;
  font-weight: 700;
  color: var(--pop-text);
  word-break: break-word;
}

.lemma-tag {
  font-size: 11px;
  color: var(--pop-accent);
  background: var(--pop-accent-bg);
  padding: 1px 6px;
  border-radius: 5px;
}

.pop-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.pop-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--pop-secondary);
  cursor: pointer;
  font-size: 14px;
  padding: 0;
}

.pop-btn:hover {
  background: var(--pop-surface);
  color: var(--pop-text);
}

.star-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 26px;
  padding: 0 8px;
  border: 1px solid var(--pop-border);
  border-radius: 6px;
  background: transparent;
  color: var(--pop-secondary);
  font-size: 11.5px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
}

.star-btn:hover {
  background: var(--pop-surface);
  color: var(--pop-text);
}

.star-btn.is-saved {
  border-color: #f59e0b;
  background: rgba(245, 158, 11, 0.14);
  color: #d97706;
}

:host([data-theme="dark"]) .star-btn.is-saved {
  color: #fbbf24;
}

.meta-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
  font-size: 12px;
  color: var(--pop-muted);
}

.phonetic {
  font-family: "Lucida Sans Unicode", "Segoe UI", sans-serif;
  color: var(--pop-secondary);
}

.pos-badge {
  font-size: 11px;
  font-weight: 600;
  color: var(--pop-secondary);
  background: var(--pop-surface);
  border: 1px solid var(--pop-border);
  padding: 1px 6px;
  border-radius: 5px;
}

.source-badge {
  margin-left: auto;
  font-size: 10px;
  color: var(--pop-muted);
  background: var(--pop-surface);
  padding: 1px 6px;
  border-radius: 999px;
}

.context-box {
  background: var(--pop-accent-bg);
  border: 1px solid var(--pop-accent-border);
  border-radius: 8px;
  padding: 8px 10px;
  margin-bottom: 10px;
}

.section-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--pop-accent);
  margin-bottom: 3px;
}

.context-text {
  font-size: 13px;
  color: var(--pop-text);
  line-height: 1.5;
}

.common-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--pop-muted);
  margin-bottom: 3px;
}

.common-text {
  font-size: 13px;
  color: var(--pop-secondary);
  white-space: pre-line;
  line-height: 1.55;
}

.loading-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 0;
  color: var(--pop-muted);
  font-size: 12px;
}

.pop-spinner {
  width: 16px;
  height: 16px;
  border: 2px solid var(--pop-border);
  border-top-color: var(--pop-accent);
  border-radius: 50%;
  animation: pop-spin 0.7s linear infinite;
}

@keyframes pop-spin {
  to { transform: rotate(360deg); }
}

.not-found-box {
  padding: 6px 0 2px;
  color: var(--pop-secondary);
  font-size: 13px;
}

.config-link {
  display: inline-block;
  margin-top: 8px;
  padding: 4px 10px;
  border: 1px solid var(--pop-accent);
  border-radius: 6px;
  background: transparent;
  color: var(--pop-accent);
  font-size: 12px;
  cursor: pointer;
  font-family: inherit;
}

.config-link:hover {
  background: var(--pop-accent-bg);
}

.error-box {
  color: #ef4444;
  font-size: 12px;
  line-height: 1.45;
  padding: 4px 0;
}

.fallback-notice {
  font-size: 11px;
  line-height: 1.4;
  color: #b45309;
  background: rgba(245, 158, 11, 0.12);
  border: 1px solid rgba(245, 158, 11, 0.28);
  border-radius: 6px;
  padding: 5px 8px;
  margin-bottom: 8px;
}

:host([data-theme="dark"]) .fallback-notice {
  color: #fcd34d;
  background: rgba(245, 158, 11, 0.16);
  border-color: rgba(251, 191, 36, 0.3);
}

.chrome-trans-row {
  margin-top: 8px;
  padding-top: 7px;
  border-top: 1px dashed var(--pop-border);
  font-size: 12.5px;
  color: var(--pop-text);
  line-height: 1.5;
}

.chrome-trans-label {
  font-weight: 600;
  color: var(--pop-accent);
}
`;
