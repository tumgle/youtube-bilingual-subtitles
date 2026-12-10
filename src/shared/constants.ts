import type { LlmConfig, SyncSettings } from './types';

export const DEFAULT_SYNC_SETTINGS: SyncSettings = {
  extensionEnabled: true,
  displayMode: 'bilingual',
  targetLang: 'zh-Hans',
  translationSource: 'youtube',
  asrTranslationSource: 'chrome',
  pauseOnLookup: true,
  hoverLookup: false,
  panelCollapsed: false,
  debugMode: false,
  overlayEnabled: false,
  overlayFontSize: 'medium',
  overlayBgOpacity: 0.72,
  overlayBottomPercent: 8,
  shortcutsEnabled: true,
  loopSentence: false,
  autoPauseSentence: false,
};

export const DEFAULT_LLM_CONFIG: LlmConfig = {
  baseUrl: 'https://api.openai.com/v1',
  apiKey: '',
  model: 'gpt-4o-mini',
};

export const TARGET_LANGUAGES: ReadonlyArray<{ code: string; label: string; llmName: string }> = [
  { code: 'zh-Hans', label: '简体中文', llmName: 'Simplified Chinese (简体中文)' },
  { code: 'zh-Hant', label: '繁體中文', llmName: 'Traditional Chinese (繁體中文)' },
  { code: 'en', label: 'English', llmName: 'English' },
  { code: 'ja', label: '日本語', llmName: 'Japanese (日本語)' },
  { code: 'ko', label: '한국어', llmName: 'Korean (한국어)' },
  { code: 'es', label: 'Español', llmName: 'Spanish (Español)' },
  { code: 'fr', label: 'Français', llmName: 'French (Français)' },
  { code: 'de', label: 'Deutsch', llmName: 'German (Deutsch)' },
  { code: 'ru', label: 'Русский', llmName: 'Russian (Русский)' },
  { code: 'pt', label: 'Português', llmName: 'Portuguese (Português)' },
];

export function getTargetLanguageName(code: string): string {
  const found = TARGET_LANGUAGES.find((l) => l.code === code);
  return found ? found.llmName : code;
}

export const SYNC_STORAGE_KEY = 'ytSubSyncSettings';
export const LOCAL_LLM_STORAGE_KEY = 'ytSubLlmConfig';

export const BRIDGE_CHANNEL = 'YT_SUB_SIDEBAR_BRIDGE_V1';

export const SEGMENTATION_VERSION = 3;
export const MANUAL_MAX_DURATION_SEC = 8;
export const MANUAL_MAX_WORDS = 20;
export const MANUAL_MAX_CJK_CHARS = 36;
export const ASR_MAX_DURATION_SEC = 7;
export const ASR_MAX_WORDS = 15;
export const ASR_MAX_CJK_CHARS = 28;
export const ASR_PAUSE_GAP_SEC = 0.6;
export const ASR_MICRO_PAUSE_GAP_SEC = 0.35;
export const ASR_MIN_PAUSE_WORDS = 3;
export const ASR_MIN_PAUSE_CJK_CHARS = 6;
export const ASR_CLAUSE_FLUSH_WORDS = 6;
export const ASR_CLAUSE_FLUSH_CJK_CHARS = 12;
export const MAX_SENTENCE_DURATION_SEC = ASR_MAX_DURATION_SEC;
export const MAX_SENTENCE_WORDS = ASR_MAX_WORDS;
export const MAX_SENTENCE_CJK_CHARS = ASR_MAX_CJK_CHARS;
export const MIN_CLAUSE_BREAK_WORDS = 5;
export const MIN_CLAUSE_BREAK_CJK_CHARS = 9;
export const MAX_ORPHAN_WORDS = 2;
export const MAX_ORPHAN_CJK_CHARS = 4;
export const SILENCE_GAP_SEC = 2.2;

export const LLM_BATCH_SIZE = 25;
export const LLM_CONTEXT_BEFORE = 3;
export const LLM_CONTEXT_AFTER = 1;
export const LLM_LOOKUP_TIMEOUT_MS = 15_000;
export const LLM_TRANSLATE_TIMEOUT_MS = 60_000;
export const LLM_TEST_TIMEOUT_MS = 15_000;
export const CONTENT_LOOKUP_TIMEOUT_MS = 20_000;
export const MANUAL_SCROLL_PAUSE_MS = 3000;
export const HOVER_LOOKUP_DELAY_MS = 350;
export const HOVER_CLOSE_GRACE_MS = 300;
export const SENTENCE_HOVER_DELAY_MS = 400;
export const TIMEDTEXT_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const TIMEDTEXT_CACHE_MAX_ENTRIES = 300;
