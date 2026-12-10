import { DEFAULT_SYNC_SETTINGS, SYNC_STORAGE_KEY, TARGET_LANGUAGES } from '../shared/constants';
import {
  addSafeStorageChangeListener,
  isExtensionContextInvalidatedError,
  isExtensionContextValid,
  notifyExtensionContextInvalidated,
  safeGetExtensionUrl,
} from '../shared/extension-context';
import {
  extractOriginPattern,
  getLlmConfig,
  getSyncSettings,
  saveLlmConfig,
  saveSyncSettings,
} from '../shared/storage';
import type {
  BgRequest,
  BgResponse,
  CacheStats,
  DisplayMode,
  LlmConfig,
  OverlayFontSize,
  SyncSettings,
  TranslationSource,
} from '../shared/types';

async function sendBg<T>(msg: BgRequest): Promise<T> {
  if (!isExtensionContextValid()) {
    notifyExtensionContextInvalidated();
    return undefined as T;
  }
  try {
    const resp = (await chrome.runtime.sendMessage(msg)) as BgResponse;
    if (!resp || !resp.ok) {
      throw new Error(resp?.error || '后台请求失败');
    }
    return resp.data as T;
  } catch (err) {
    if (isExtensionContextInvalidatedError(err)) {
      notifyExtensionContextInvalidated();
      return undefined as T;
    }
    throw err;
  }
}

function setStatus(el: HTMLElement, text: string, kind: 'ok' | 'error' | 'info' = 'info'): void {
  el.textContent = text;
  el.className = `status-msg ${kind}`;
}

async function init(): Promise<void> {
  const extensionEnabledEl = document.getElementById('extensionEnabled') as HTMLInputElement;
  const displayModeEl = document.getElementById('displayMode') as HTMLSelectElement;
  const targetLangEl = document.getElementById('targetLang') as HTMLSelectElement;
  const sourceEl = document.getElementById('translationSource') as HTMLSelectElement;
  const chromeSourceOpt = document.getElementById('chromeSourceOpt') as HTMLOptionElement | null;
  const pauseEl = document.getElementById('pauseOnLookup') as HTMLInputElement;
  const hoverEl = document.getElementById('hoverLookup') as HTMLInputElement;
  const debugEl = document.getElementById('debugMode') as HTMLInputElement;
  const shortcutsEl = document.getElementById('shortcutsEnabled') as HTMLInputElement;
  const overlayEnabledEl = document.getElementById('overlayEnabled') as HTMLInputElement;
  const overlayFontSizeEl = document.getElementById('overlayFontSize') as HTMLSelectElement;
  const overlayBgOpacityEl = document.getElementById('overlayBgOpacity') as HTMLInputElement;
  const overlayOpacityValEl = document.getElementById('overlayOpacityVal') as HTMLElement;

  const chromeSupported =
    'Translator' in self &&
    typeof (self as unknown as { Translator?: { availability?: unknown } }).Translator
      ?.availability === 'function';
  if (chromeSourceOpt && !chromeSupported) {
    chromeSourceOpt.disabled = true;
    chromeSourceOpt.textContent = 'Chrome 内置翻译（需 Chrome 138+）';
  }

  const baseUrlEl = document.getElementById('baseUrl') as HTMLInputElement;
  const apiKeyEl = document.getElementById('apiKey') as HTMLInputElement;
  const modelEl = document.getElementById('model') as HTMLInputElement;
  const toggleKeyBtn = document.getElementById('toggleKeyBtn') as HTMLButtonElement;
  const saveLlmBtn = document.getElementById('saveLlmBtn') as HTMLButtonElement;
  const testLlmBtn = document.getElementById('testLlmBtn') as HTMLButtonElement;
  const clearLlmBtn = document.getElementById('clearLlmBtn') as HTMLButtonElement;
  const llmStatusEl = document.getElementById('llmStatus') as HTMLDivElement;

  const statTimedtextEl = document.getElementById('statTimedtext') as HTMLDivElement;
  const statTranslationsEl = document.getElementById('statTranslations') as HTMLDivElement;
  const statLookupsEl = document.getElementById('statLookups') as HTMLDivElement;
  const statEcdictEl = document.getElementById('statEcdict') as HTMLDivElement;
  const clearCacheBtn = document.getElementById('clearCacheBtn') as HTMLButtonElement;
  const refreshStatsBtn = document.getElementById('refreshStatsBtn') as HTMLButtonElement;
  const cacheStatusEl = document.getElementById('cacheStatus') as HTMLDivElement;

  // Populate target languages
  for (const lang of TARGET_LANGUAGES) {
    const opt = document.createElement('option');
    opt.value = lang.code;
    opt.textContent = lang.label;
    targetLangEl.appendChild(opt);
  }

  // Load sync settings
  const syncSettings = await getSyncSettings();
  extensionEnabledEl.checked = syncSettings.extensionEnabled;
  displayModeEl.value = syncSettings.displayMode;
  targetLangEl.value = syncSettings.targetLang;
  sourceEl.value = syncSettings.translationSource;
  pauseEl.checked = syncSettings.pauseOnLookup;
  hoverEl.checked = syncSettings.hoverLookup;
  debugEl.checked = syncSettings.debugMode;
  shortcutsEl.checked = syncSettings.shortcutsEnabled;
  overlayEnabledEl.checked = syncSettings.overlayEnabled;
  overlayFontSizeEl.value = syncSettings.overlayFontSize;
  const opacityPct = Math.round(syncSettings.overlayBgOpacity * 100);
  overlayBgOpacityEl.value = String(opacityPct);
  overlayOpacityValEl.textContent = `${opacityPct}%`;

  extensionEnabledEl.addEventListener('change', () => {
    void saveSyncSettings({ extensionEnabled: extensionEnabledEl.checked });
  });
  displayModeEl.addEventListener('change', () => {
    void saveSyncSettings({ displayMode: displayModeEl.value as DisplayMode });
  });
  targetLangEl.addEventListener('change', () => {
    void saveSyncSettings({ targetLang: targetLangEl.value });
  });
  sourceEl.addEventListener('change', () => {
    void saveSyncSettings({ translationSource: sourceEl.value as TranslationSource });
  });
  pauseEl.addEventListener('change', () => {
    void saveSyncSettings({ pauseOnLookup: pauseEl.checked });
  });
  hoverEl.addEventListener('change', () => {
    void saveSyncSettings({ hoverLookup: hoverEl.checked });
  });
  debugEl.addEventListener('change', () => {
    void saveSyncSettings({ debugMode: debugEl.checked });
  });
  shortcutsEl.addEventListener('change', () => {
    void saveSyncSettings({ shortcutsEnabled: shortcutsEl.checked });
  });
  overlayEnabledEl.addEventListener('change', () => {
    void saveSyncSettings({ overlayEnabled: overlayEnabledEl.checked });
  });
  overlayFontSizeEl.addEventListener('change', () => {
    void saveSyncSettings({ overlayFontSize: overlayFontSizeEl.value as OverlayFontSize });
  });
  overlayBgOpacityEl.addEventListener('input', () => {
    const pct = Number(overlayBgOpacityEl.value);
    overlayOpacityValEl.textContent = `${pct}%`;
    void saveSyncSettings({ overlayBgOpacity: pct / 100 });
  });

  addSafeStorageChangeListener((changes, areaName) => {
    if (areaName === 'sync' && changes[SYNC_STORAGE_KEY]?.newValue) {
      const next = {
        ...DEFAULT_SYNC_SETTINGS,
        ...(changes[SYNC_STORAGE_KEY].newValue as Partial<SyncSettings>),
      };
      extensionEnabledEl.checked = next.extensionEnabled;
    }
  });

  // Load local LLM config
  const llmConfig = await getLlmConfig();
  baseUrlEl.value = llmConfig.baseUrl;
  apiKeyEl.value = llmConfig.apiKey;
  modelEl.value = llmConfig.model;

  toggleKeyBtn.addEventListener('click', () => {
    const isPassword = apiKeyEl.type === 'password';
    apiKeyEl.type = isPassword ? 'text' : 'password';
    toggleKeyBtn.textContent = isPassword ? '隐藏' : '显示';
  });

  const readFormConfig = (): LlmConfig => ({
    baseUrl: baseUrlEl.value.trim(),
    apiKey: apiKeyEl.value.trim(),
    model: modelEl.value.trim(),
  });

  async function requestHostPermissionFor(baseUrl: string): Promise<boolean> {
    const originPattern = extractOriginPattern(baseUrl);
    if (!originPattern) {
      setStatus(llmStatusEl, '请输入有效的 http:// 或 https:// 接口地址', 'error');
      return false;
    }
    const already = await chrome.permissions.contains({ origins: [originPattern] });
    if (already) return true;
    const granted = await chrome.permissions.request({ origins: [originPattern] });
    if (!granted) {
      setStatus(
        llmStatusEl,
        `您拒绝了对 ${originPattern} 的网络访问授权，无法发送大模型请求`,
        'error',
      );
      return false;
    }
    return true;
  }

  saveLlmBtn.addEventListener('click', async () => {
    const cfg = readFormConfig();
    if (!cfg.baseUrl || !cfg.apiKey || !cfg.model) {
      setStatus(llmStatusEl, '请完整填写接口地址、API Key 和模型名', 'error');
      return;
    }
    const permitted = await requestHostPermissionFor(cfg.baseUrl);
    if (!permitted) return;

    await saveLlmConfig(cfg);
    setStatus(llmStatusEl, '已保存大模型配置并完成域名授权', 'ok');
  });

  testLlmBtn.addEventListener('click', async () => {
    const cfg = readFormConfig();
    if (!cfg.baseUrl || !cfg.apiKey || !cfg.model) {
      setStatus(llmStatusEl, '请先完整填写接口地址、API Key 和模型名', 'error');
      return;
    }
    const permitted = await requestHostPermissionFor(cfg.baseUrl);
    if (!permitted) return;

    testLlmBtn.disabled = true;
    setStatus(llmStatusEl, '正在测试连接...', 'info');
    try {
      const reply = await sendBg<string>({ type: 'LLM_TEST_CONNECTION', config: cfg });
      await saveLlmConfig(cfg);
      setStatus(llmStatusEl, `连接成功（模型回复：${reply}），配置已自动保存`, 'ok');
    } catch (err) {
      setStatus(
        llmStatusEl,
        err instanceof Error ? err.message : '连接测试失败',
        'error',
      );
    } finally {
      testLlmBtn.disabled = false;
    }
  });

  clearLlmBtn.addEventListener('click', async () => {
    baseUrlEl.value = 'https://api.openai.com/v1';
    apiKeyEl.value = '';
    modelEl.value = 'gpt-4o-mini';
    await saveLlmConfig({ baseUrl: 'https://api.openai.com/v1', apiKey: '', model: 'gpt-4o-mini' });
    setStatus(llmStatusEl, '已清空 API Key（查词将回退至内置离线词典）', 'info');
  });

  async function loadStats(): Promise<void> {
    try {
      const stats = await sendBg<CacheStats>({ type: 'GET_CACHE_STATS' });
      statTimedtextEl.textContent = String(stats.timedtextEntries);
      statTranslationsEl.textContent = String(stats.translationEntries);
      statLookupsEl.textContent = String(stats.lookupEntries);
      statEcdictEl.textContent = stats.ecdictReady
        ? `${stats.ecdictEntries.toLocaleString()} 词`
        : '首次查词自动导入';
    } catch {
      statTimedtextEl.textContent = '-';
      statTranslationsEl.textContent = '-';
      statLookupsEl.textContent = '-';
      statEcdictEl.textContent = '-';
    }
  }

  clearCacheBtn.addEventListener('click', async () => {
    clearCacheBtn.disabled = true;
    try {
      await sendBg({ type: 'CLEAR_CACHE' });
      const openVocabBtn = document.getElementById('openVocabBtn') as HTMLButtonElement | null;
  openVocabBtn?.addEventListener('click', () => {
    const url = safeGetExtensionUrl('vocab.html');
    if (url) void chrome.tabs.create({ url });
  });

  await loadStats();
      setStatus(cacheStatusEl, '已清除全部字幕、翻译和查词缓存（离线词典与生词本保留）', 'ok');
    } catch (err) {
      setStatus(cacheStatusEl, err instanceof Error ? err.message : '清除缓存失败', 'error');
    } finally {
      clearCacheBtn.disabled = false;
    }
  });

  refreshStatsBtn.addEventListener('click', () => {
    void loadStats();
  });

  const openVocabBtn = document.getElementById('openVocabBtn') as HTMLButtonElement | null;
  openVocabBtn?.addEventListener('click', () => {
    const url = safeGetExtensionUrl('vocab.html');
    if (url) void chrome.tabs.create({ url });
  });

  await loadStats();
}

void init();
