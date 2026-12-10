import { DEFAULT_SYNC_SETTINGS, SYNC_STORAGE_KEY } from '../shared/constants';
import {
  addSafeStorageChangeListener,
  isExtensionContextValid,
  notifyExtensionContextInvalidated,
  safeGetExtensionUrl,
} from '../shared/extension-context';
import { getLlmConfig, getSyncSettings, isLlmConfigured, saveSyncSettings } from '../shared/storage';
import type { SyncSettings } from '../shared/types';

async function init(): Promise<void> {
  const toggleEl = document.getElementById('extensionEnabledToggle') as HTMLInputElement;
  const toggleLabel = document.getElementById('extensionEnabledLabel')!;
  const srcLabel = document.getElementById('srcLabel')!;
  const llmLabel = document.getElementById('llmLabel')!;
  const openVocabBtn = document.getElementById('openVocabBtn')!;
  const openBtn = document.getElementById('openOptionsBtn')!;

  const renderEnabled = (enabled: boolean) => {
    toggleEl.checked = enabled;
    toggleLabel.textContent = enabled ? 'ON' : 'OFF';
  };

  const [sync, llm] = await Promise.all([getSyncSettings(), getLlmConfig()]);
  renderEnabled(sync.extensionEnabled);
  srcLabel.textContent =
    sync.translationSource === 'llm'
      ? '大模型接口'
      : sync.translationSource === 'chrome'
        ? 'Chrome 内置翻译'
        : 'YT 自动翻译';
  llmLabel.textContent = isLlmConfigured(llm) ? llm.model : '未配置（离线词典）';

  toggleEl.addEventListener('change', () => {
    const enabled = toggleEl.checked;
    renderEnabled(enabled);
    void saveSyncSettings({ extensionEnabled: enabled });
  });

  addSafeStorageChangeListener((changes, areaName) => {
    if (areaName === 'sync' && changes[SYNC_STORAGE_KEY]?.newValue) {
      const next = {
        ...DEFAULT_SYNC_SETTINGS,
        ...(changes[SYNC_STORAGE_KEY].newValue as Partial<SyncSettings>),
      };
      renderEnabled(next.extensionEnabled);
    }
  });

  openVocabBtn.addEventListener('click', () => {
    const url = safeGetExtensionUrl('vocab.html');
    if (url) void chrome.tabs.create({ url });
  });

  openBtn.addEventListener('click', () => {
    if (!isExtensionContextValid()) {
      notifyExtensionContextInvalidated();
      return;
    }
    void chrome.runtime.openOptionsPage();
  });
}

void init();
