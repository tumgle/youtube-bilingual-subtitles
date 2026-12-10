export type DisplayMode = 'original' | 'bilingual';
export type TranslationSource = 'youtube' | 'llm' | 'chrome';
export type AsrTranslationSource = 'chrome' | 'llm';
export type LookupTrigger = 'click' | 'hover';
export type OverlayFontSize = 'small' | 'medium' | 'large';

export interface SyncSettings {
  extensionEnabled: boolean;
  displayMode: DisplayMode;
  targetLang: string;
  translationSource: TranslationSource;
  asrTranslationSource: AsrTranslationSource;
  pauseOnLookup: boolean;
  hoverLookup: boolean;
  panelCollapsed: boolean;
  // v2 settings
  debugMode: boolean;
  overlayEnabled: boolean;
  overlayFontSize: OverlayFontSize;
  overlayBgOpacity: number;
  overlayBottomPercent: number;
  shortcutsEnabled: boolean;
  loopSentence: boolean;
  autoPauseSentence: boolean;
}

export interface LlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface CaptionTrack {
  baseUrl: string;
  vssId: string;
  languageCode: string;
  name: string;
  kind?: string; // 'asr' for auto-generated
  isTranslatable: boolean;
}

export interface TranslationLanguage {
  languageCode: string;
  name: string;
}

export interface PlayerCaptionsInfo {
  videoId: string;
  title?: string;
  tracks: CaptionTrack[];
  translationLanguages: TranslationLanguage[];
  defaultTrackIndex?: number;
}

export interface Json3Seg {
  utf8?: string;
  tOffsetMs?: number;
  acAsrConf?: number;
}

export interface Json3Event {
  tStartMs?: number;
  dDurationMs?: number;
  segs?: Json3Seg[];
  aAppend?: number;
  wWinId?: number;
}

export interface Json3Response {
  wireMagic?: string;
  events?: Json3Event[];
}

export interface Sentence {
  id: string;
  index: number;
  start: number; // seconds
  end: number; // seconds
  text: string;
  /** Original json3 event tStartMs values merged into this row (set in cue-boundary mode). */
  cueStartsMs?: number[];
}

export interface WordToken {
  text: string;
  isWord: boolean;
  startOffset: number;
  endOffset: number;
  wordIndex: number; // >= 0 for word-like tokens, -1 otherwise
}

export interface LookupResult {
  word: string;
  lemma?: string;
  phonetic?: string;
  pos?: string;
  contextMeaning?: string;
  commonMeaning: string;
  chromeTranslation?: string;
  source: 'llm' | 'offline' | 'chrome';
  cached?: boolean;
  notFound?: boolean;
  fallbackNotice?: string;
  error?: string;
}

export interface TranslationBatchItem {
  id: string;
  text: string;
}

export interface CacheStats {
  translationEntries: number;
  lookupEntries: number;
  timedtextEntries: number;
  ecdictEntries: number;
  ecdictReady: boolean;
}

export interface VocabItem {
  key: string; // `${wordLower}::${sentenceHash}`
  word: string;
  wordLower: string;
  lemma?: string;
  phonetic?: string;
  pos?: string;
  meaning: string;
  contextMeaning?: string;
  sentence: string;
  translation: string;
  videoId: string;
  videoTitle: string;
  startTime: number; // seconds
  createdAt: number; // timestamp ms
  source: 'llm' | 'offline' | 'chrome';
}

export interface VocabHighlightIndex {
  /** Saved `wordLower` + `lemma` (lowercased) for highlighting in sidebar & overlay */
  words: string[];
  /** Exact `wordLower::sentenceHash` keys currently saved */
  keys: string[];
}

// Messages between Content/Options and Background Service Worker
export type BgRequest =
  | {
      type: 'GET_TRANSLATION_CACHE';
      cacheKey: string;
    }
  | {
      type: 'SET_TRANSLATION_CACHE';
      cacheKey: string;
      translations: Record<string, string>;
    }
  | {
      type: 'LLM_TRANSLATE_BATCH';
      requestId: string;
      cacheKey: string;
      targetLang: string;
      targetLangName: string;
      items: TranslationBatchItem[];
      contextBefore: string[];
      contextAfter: string[];
    }
  | {
      type: 'CANCEL_REQUESTS';
      requestIds: string[];
    }
  | {
      type: 'LOOKUP_TERM';
      requestId: string;
      term: string;
      sentence: string;
      sourceLang: string;
      targetLang: string;
      targetLangName: string;
      translationSource: TranslationSource;
    }
  | {
      type: 'LLM_TEST_CONNECTION';
      config: LlmConfig;
    }
  | {
      type: 'GET_CACHE_STATS';
    }
  | {
      type: 'CLEAR_CACHE';
    }
  | {
      type: 'OPEN_OPTIONS';
    }
  | {
      type: 'OPEN_VOCAB_PAGE';
    }
  | {
      type: 'HAS_LLM_CONFIG';
    }
  | {
      type: 'GET_TIMEDTEXT_CACHE';
      cacheKey: string;
    }
  | {
      type: 'SET_TIMEDTEXT_CACHE';
      cacheKey: string;
      data: Json3Response;
    }
  | {
      type: 'VOCAB_LIST';
    }
  | {
      type: 'VOCAB_SAVE';
      item: VocabItem;
    }
  | {
      type: 'VOCAB_DELETE';
      keys: string[];
    }
  | {
      type: 'VOCAB_GET_INDEX';
    };

export type BgResponse =
  | { ok: true; data: unknown }
  | { ok: false; error: string; code?: string };
