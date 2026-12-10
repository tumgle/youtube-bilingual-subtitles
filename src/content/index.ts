import {
  CONTENT_LOOKUP_TIMEOUT_MS,
  DEFAULT_SYNC_SETTINGS,
  getTargetLanguageName,
  LOCAL_LLM_STORAGE_KEY,
  SYNC_STORAGE_KEY,
} from '../shared/constants';
import {
  addSafeStorageChangeListener,
  isExtensionContextValid,
  onExtensionContextInvalidated,
} from '../shared/extension-context';
import { formatShortOfflineGloss } from '../shared/gloss';
import { buildTimedtextCacheKey, buildVocabKey } from '../shared/hash';
import { findActiveSentenceIndex, segmentSubtitles } from '../shared/segmenter';
import { getLlmConfig, getSyncSettings, isLlmConfigured, saveSyncSettings } from '../shared/storage';
import {
  loadTrackWithEffectiveSource,
  pickDefaultTrack,
  resolveEffectiveTranslationSource,
  toEffectiveSourceOverride,
  type EffectiveTranslationResolution,
} from '../shared/track-policy';
import { matchesSavedVocab } from '../shared/vocab';
import type {
  CaptionTrack,
  DisplayMode,
  Json3Response,
  LookupResult,
  LookupTrigger,
  Sentence,
  SyncSettings,
  TranslationSource,
  VocabHighlightIndex,
  VocabItem,
} from '../shared/types';
import {
  fetchTimedtextJson3,
  getPlayerCaptionsInfo,
  sendBgMessage,
  setPageHookDebugMode,
} from './bridge';
import {
  ChromeTranslatorError,
  ChromeTranslatorManager,
  mergeChromeLookupResult,
} from './chrome-translator';
import { HoverLookupController } from './hover-controller';
import { findStrictSentenceAtTime, VideoSubtitleOverlay } from './overlay';
import { SubtitlePanel, type RowHoverMeta, type WordHoverMeta } from './panel';
import { mapKeyToPlaybackAction, PlaybackController } from './playback-controller';
import { PlayerControlToggle } from './player-toggle';
import { LookupPopover } from './popover';
import { createTranslationProvider, translateSingleSentence } from './providers';
import { SentenceHoverController, type HoverWordInfo } from './sentence-hover-controller';
import { SentenceTranslationTooltip } from './sentence-tooltip';

class YouTubeSubtitleController {
  private settings: SyncSettings = { ...DEFAULT_SYNC_SETTINGS };
  private panel: SubtitlePanel;
  private overlay: VideoSubtitleOverlay;
  private playerToggle: PlayerControlToggle;
  private popover: LookupPopover;
  private sentenceTooltip: SentenceTranslationTooltip;
  private hoverController: HoverLookupController<WordHoverMeta>;
  private sentenceHoverController: SentenceHoverController<RowHoverMeta>;
  private playbackController: PlaybackController;
  private chromeTranslator = new ChromeTranslatorManager();
  private chromeSupported: boolean | null = null;
  private chromeSupportPromise: Promise<boolean> | null = null;
  private currentResolution: EffectiveTranslationResolution | null = null;

  private currentVideoId: string | null = null;
  private currentVideoTitle = '';
  private tracks: CaptionTrack[] = [];
  private currentTrack: CaptionTrack | null = null;
  private currentRawJson3: Json3Response | null = null;
  private sentences: Sentence[] = [];
  private translationsById: Record<string, string> = {};
  private activeSentenceIdx = -1;

  private loadAbort: AbortController | null = null;
  private translateAbort: AbortController | null = null;
  private singleTranslateAbort: AbortController | null = null;
  private offlineGlossCache = new Map<string, string | null>();
  private glossRequestSeq = 0;
  private activeLookupRequestId: string | null = null;
  private activeLookupAbort: AbortController | null = null;
  private activeLookupSentence: Sentence | null = null;

  private savedVocabKeys = new Set<string>();
  private savedVocabWords = new Set<string>();

  private videoEl: HTMLVideoElement | null = null;
  private pausedByPopover = false;
  private contextInvalidated = false;
  private themeObserver: MutationObserver | null = null;
  private unsubscribeStorage: (() => void) | null = null;
  private playerResizeObserver: ResizeObserver | null = null;
  private mountRetryTimer: number | null = null;

  private readonly onVideoTimeUpdate = () => this.syncPlaybackHighlight(false);
  private readonly onVideoSeeked = () => this.syncPlaybackHighlight(true);
  private readonly onDocKeyDown = (e: KeyboardEvent) => {
    if (
      this.contextInvalidated ||
      !this.settings.extensionEnabled ||
      !this.currentVideoId ||
      this.sentences.length === 0
    ) {
      return;
    }
    const action = mapKeyToPlaybackAction(e, this.settings.shortcutsEnabled);
    if (!action) return;
    e.preventDefault();
    e.stopPropagation();
    this.playbackController.handleAction(action);
  };
  private readonly onDocVisibilityChange = () => {
    if (!this.contextInvalidated && !document.hidden && this.currentVideoId) {
      void this.refreshVocabIndex();
    }
  };
  private readonly onYtNavigateStart = () => {
    if (this.contextInvalidated) return;
    if (this.currentVideoId) {
      this.cleanupCurrentVideo();
      this.currentVideoId = null;
    }
  };
  private readonly onRouteEvent = () => {
    if (this.contextInvalidated) return;
    this.handleRouteChange();
  };
  private readonly onFullscreenChange = () => {
    if (this.contextInvalidated) return;
    this.popover.mount();
    this.sentenceTooltip.mount();
    this.resetSentenceHover();
    if (this.currentVideoId) {
      this.playerToggle.ensureMounted();
      if (this.settings.extensionEnabled) {
        const player = document.getElementById('movie_player');
        if (player) this.overlay.mount(player);
      }
    }
  };
  private readonly onYtPlayerEvent = () => {
    if (this.contextInvalidated) return;
    if (this.currentVideoId) {
      this.playerToggle.ensureMounted();
    }
  };

  constructor() {
    this.panel = new SubtitlePanel({
      onModeChange: (mode) => this.handleModeChange(mode),
      onTargetLangChange: (lang) => this.handleTargetLangChange(lang),
      onSourceChange: (src) => this.handleSourceChange(src),
      onTrackChange: (vssId) => this.handleTrackChange(vssId),
      onCollapseChange: (collapsed) => this.handleCollapseChange(collapsed),
      onOpenOptions: () => this.openOptionsPage(),
      onOpenVocab: () => this.openVocabPage(),
      onSeek: (startSec, sentenceIndex) => this.seekTo(startSec, sentenceIndex),
      onPrevSentence: () => this.playbackController.handleAction('prev'),
      onNextSentence: () => this.playbackController.handleAction('next'),
      onReplaySentence: () => this.playbackController.handleAction('replay'),
      onToggleLoop: () => this.playbackController.handleAction('toggleLoop'),
      onToggleAutoPause: () => this.playbackController.handleAction('toggleAutoPause'),
      onToggleOverlay: () => void this.handleToggleOverlay(),
      onLookupTerm: (term, sentence, rect, trigger) =>
        this.handleLookupTerm(term, sentence, rect, trigger),
      onWordHoverEnter: (meta) => {
        this.sentenceHoverController.onWordEnter(meta.sentence.id, {
          key: meta.key,
          term: meta.term,
        });
        this.hoverController.onWordEnter({ key: meta.key, meta });
      },
      onWordHoverLeave: (key) => {
        const sep = key.lastIndexOf(':');
        const sentenceId = sep >= 0 ? key.slice(0, sep) : key;
        this.sentenceHoverController.onWordLeave(sentenceId, key);
        this.hoverController.onWordLeave(key);
      },
      onRowHoverEnter: (meta) =>
        this.sentenceHoverController.onRowEnter({ sentenceId: meta.sentence.id, meta }),
      onRowHoverLeave: (sentenceId) => this.sentenceHoverController.onRowLeave(sentenceId),
      onListScroll: () => this.sentenceHoverController.onModeOrContextReset(),
      onDragStateChange: (dragging) => {
        this.hoverController.setDragging(dragging);
        this.sentenceHoverController.setDragging(dragging);
      },
      onWordClickOrPin: () => {
        this.hoverController.onClickOrPin();
        this.sentenceHoverController.onLookupPopoverOpened();
      },
    });

    this.popover = new LookupPopover({
      onOpen: (trigger) => this.handlePopoverOpen(trigger),
      onClose: (resumeVideo) => this.handlePopoverClose(resumeVideo),
      onOpenOptions: () => this.openOptionsPage(),
      onToggleSave: (result) => this.handleToggleSaveVocab(result),
      onPointerEnter: () => this.hoverController.onPopoverEnter(),
      onPointerLeave: () => this.hoverController.onPopoverLeave(),
    });

    this.sentenceTooltip = new SentenceTranslationTooltip();

    this.overlay = new VideoSubtitleOverlay({
      onLookupTerm: (term, sentence, rect, trigger) =>
        this.handleLookupTerm(term, sentence, rect, trigger),
      onWordHoverEnter: (meta) => this.hoverController.onWordEnter({ key: meta.key, meta }),
      onWordHoverLeave: (key) => this.hoverController.onWordLeave(key),
      onDragStateChange: (dragging) => this.hoverController.setDragging(dragging),
      onWordClickOrPin: () => this.hoverController.onClickOrPin(),
      onPositionChange: (bottomPercent) => {
        this.settings = { ...this.settings, overlayBottomPercent: bottomPercent };
        void saveSyncSettings({ overlayBottomPercent: bottomPercent });
      },
    });

    this.playerToggle = new PlayerControlToggle({
      onToggle: (nextEnabled) => this.handleExtensionToggle(nextEnabled),
    });

    this.hoverController = new HoverLookupController<WordHoverMeta>({
      enabled: this.settings.hoverLookup,
      isPinnedPopoverOpen: () => this.popover.isPinned(),
      isHoverPopoverOpen: () => this.popover.isHoverOpen(),
      isHoverPopoverLoading: () => this.popover.isHoverOpen() && this.popover.isLoading(),
      onTriggerLookup: (target) => {
        void this.handleLookupTerm(
          target.meta.term,
          target.meta.sentence,
          target.meta.getAnchorRect(),
          'hover',
        );
      },
      onCancelLookup: () => this.cancelLookup(),
      onCloseHoverPopover: () => this.popover.close(false),
    });

    this.sentenceHoverController = new SentenceHoverController<RowHoverMeta>({
      isActiveMode: () => this.settings.extensionEnabled && this.settings.displayMode === 'original',
      isLookupPopoverOpen: () => this.popover.isOpen(),
      isHoverLookupEnabled: () => this.settings.hoverLookup,
      onTriggerSentence: (target, word) => {
        void this.handleSentenceHoverTranslate(target.meta, word);
      },
      onActiveWordChange: (target, word) => {
        void this.handleHoverWordGlossUpdate(target.meta, word);
      },
      onCancelAndHide: () => this.cancelSingleSentenceTranslationAndHide(),
    });

    this.playbackController = new PlaybackController({
      onToggleLoop: (enabled) => {
        this.settings = { ...this.settings, loopSentence: enabled };
        this.panel.applySettings(this.settings);
        void saveSyncSettings({ loopSentence: enabled });
      },
      onToggleAutoPause: (enabled) => {
        this.settings = { ...this.settings, autoPauseSentence: enabled };
        this.panel.applySettings(this.settings);
        void saveSyncSettings({ autoPauseSentence: enabled });
      },
      onSeekSentence: (sentence) => {
        this.seekTo(sentence.start, sentence.index);
      },
    });
  }

  async init(): Promise<void> {
    onExtensionContextInvalidated(() => this.handleExtensionContextInvalidated());
    if (!isExtensionContextValid()) {
      this.handleExtensionContextInvalidated();
      return;
    }

    this.settings = await getSyncSettings();
    if (this.contextInvalidated) return;

    this.playerToggle.setEnabled(this.settings.extensionEnabled);
    this.panel.applySettings(this.settings);
    this.applyOverlaySettings();
    this.hoverController.setEnabled(this.settings.hoverLookup);
    this.playbackController.setLoopEnabled(this.settings.loopSentence);
    this.playbackController.setAutoPauseEnabled(this.settings.autoPauseSentence);
    void setPageHookDebugMode(this.settings.debugMode);
    this.syncTheme();

    // Global keyboard shortcuts for learning playback control (active only on /watch when enabled)
    document.addEventListener('keydown', this.onDocKeyDown);

    // Detect Chrome Built-in Translator API support (ISOLATED or MAIN world)
    void this.ensureChromeSupportDetected();

    // Wire vocab matcher and load saved vocabulary index from IndexedDB
    const vocabMatcher = (word: string) => matchesSavedVocab(word, this.savedVocabWords);
    this.panel.setVocabMatcher(vocabMatcher);
    this.overlay.setVocabMatcher(vocabMatcher);
    void this.refreshVocabIndex();

    document.addEventListener('visibilitychange', this.onDocVisibilityChange);

    // Observe YouTube dark/light theme changes
    this.themeObserver = new MutationObserver(() => {
      if (!this.contextInvalidated) this.syncTheme();
    });
    this.themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['dark'],
    });

    // Listen for settings changes from options page, popup, or other tabs
    this.unsubscribeStorage = addSafeStorageChangeListener((changes, areaName) => {
      if (this.contextInvalidated) return;
      if (areaName === 'sync' && changes[SYNC_STORAGE_KEY]?.newValue) {
        const prev = this.settings;
        this.settings = {
          ...DEFAULT_SYNC_SETTINGS,
          ...(changes[SYNC_STORAGE_KEY].newValue as Partial<SyncSettings>),
        };
        this.playerToggle.setEnabled(this.settings.extensionEnabled);
        this.panel.applySettings(this.settings);
        this.applyOverlaySettings();
        this.hoverController.setEnabled(this.settings.hoverLookup);
        this.playbackController.setLoopEnabled(this.settings.loopSentence);
        this.playbackController.setAutoPauseEnabled(this.settings.autoPauseSentence);
        if (prev.debugMode !== this.settings.debugMode) {
          void setPageHookDebugMode(this.settings.debugMode);
        }

        if (prev.extensionEnabled !== this.settings.extensionEnabled) {
          this.applyExtensionEnabledState();
          return;
        }

        if (!this.settings.extensionEnabled) {
          return;
        }

        const isCurrentAsr = this.currentTrack?.kind === 'asr';
        const translationParamsChanged =
          prev.targetLang !== this.settings.targetLang ||
          (!isCurrentAsr && prev.translationSource !== this.settings.translationSource) ||
          (isCurrentAsr && prev.asrTranslationSource !== this.settings.asrTranslationSource);
        if (translationParamsChanged || prev.displayMode !== this.settings.displayMode) {
          this.resetSentenceHover();
        }
        if (translationParamsChanged) {
          this.translationsById = {};
        }

        const segChanged =
          !isCurrentAsr &&
          (prev.translationSource === 'youtube') !== (this.settings.translationSource === 'youtube');
        if (segChanged && this.currentRawJson3 && this.currentTrack) {
          this.resegmentAndRenderFromRaw();
        }

        const translationSettingsChanged =
          translationParamsChanged ||
          (prev.displayMode === 'original' && this.settings.displayMode === 'bilingual');
        if (isCurrentAsr && prev.asrTranslationSource !== this.settings.asrTranslationSource && this.sentences.length === 0) {
          void this.resolveTranslationForTrack(this.currentTrack).then((res) => {
            if (this.contextInvalidated || this.currentTrack?.kind !== 'asr') return;
            this.currentResolution = res;
            this.panel.setEffectiveSourceOverride(toEffectiveSourceOverride(res));
          });
        }
        if (translationSettingsChanged && this.sentences.length > 0 && this.settings.displayMode === 'bilingual') {
          void this.startTranslation();
        }
      }
      if (areaName === 'local' && changes[LOCAL_LLM_STORAGE_KEY]) {
        // User just saved or updated LLM config -> retry LLM translation if active or if ASR needs fallback
        const needsLlmForAsr =
          this.currentTrack?.kind === 'asr' &&
          this.currentResolution?.effectiveSource !== 'chrome';
        if (
          this.settings.extensionEnabled &&
          this.currentVideoId &&
          this.sentences.length > 0 &&
          this.settings.displayMode === 'bilingual' &&
          (this.settings.translationSource === 'llm' || needsLlmForAsr)
        ) {
          void this.startTranslation();
        }
      }
    });

    // YouTube SPA navigation listeners:
    // On yt-navigate-start: immediately cancel in-flight translation/lookup requests for the old video
    // On yt-navigate-finish: load the new video once YouTube's player has switched
    window.addEventListener('yt-navigate-start', this.onYtNavigateStart);
    window.addEventListener('yt-navigate-finish', this.onRouteEvent);
    window.addEventListener('popstate', this.onRouteEvent);

    // Re-mount popover, control bar toggle, and overlay on fullscreen or YouTube player refresh
    document.addEventListener('fullscreenchange', this.onFullscreenChange);
    window.addEventListener('yt-page-data-updated', this.onYtPlayerEvent);
    window.addEventListener('yt-player-updated', this.onYtPlayerEvent);

    // Initial check
    this.handleRouteChange();
  }

  private handleExtensionContextInvalidated(): void {
    if (this.contextInvalidated) return;
    this.contextInvalidated = true;

    // 1. Remove global document/window/storage listeners
    document.removeEventListener('keydown', this.onDocKeyDown);
    document.removeEventListener('visibilitychange', this.onDocVisibilityChange);
    document.removeEventListener('fullscreenchange', this.onFullscreenChange);
    window.removeEventListener('yt-navigate-start', this.onYtNavigateStart);
    window.removeEventListener('yt-navigate-finish', this.onRouteEvent);
    window.removeEventListener('popstate', this.onRouteEvent);
    window.removeEventListener('yt-page-data-updated', this.onYtPlayerEvent);
    window.removeEventListener('yt-player-updated', this.onYtPlayerEvent);
    this.unsubscribeStorage?.();
    this.unsubscribeStorage = null;

    // 2. Disconnect all MutationObservers / ResizeObservers and stop video playback listeners
    this.themeObserver?.disconnect();
    this.themeObserver = null;
    this.stopObservingPlayer();
    this.detachVideoElement();
    this.playbackController.setSentences([]);

    // 3. Cancel in-flight requests and clear timers
    this.loadAbort?.abort();
    this.loadAbort = null;
    this.cancelTranslation();
    this.resetSentenceHover();
    this.cancelLookup();
    this.hoverController.reset();
    this.popover.close(false);
    this.pausedByPopover = false;
    void this.chromeTranslator.destroy();
    if (this.mountRetryTimer !== null) {
      window.clearTimeout(this.mountRetryTimer);
      this.mountRetryTimer = null;
    }

    // 4. Remove overlay & player toggle so stale observers/CSS never linger; show reload prompt if panel is visible
    this.overlay.unmount();
    this.playerToggle.stopWatching();
    if (this.panel.isMounted()) {
      this.panel.clearPendingPlaceholders();
      this.panel.setProgress(null);
      this.panel.setBanner('warn', '插件已更新，请刷新页面', {
        label: '刷新',
        onClick: () => location.reload(),
      });
    }
  }

  private detachVideoElement(): void {
    if (this.videoEl) {
      this.videoEl.removeEventListener('timeupdate', this.onVideoTimeUpdate);
      this.videoEl.removeEventListener('seeked', this.onVideoSeeked);
      this.videoEl = null;
    }
    this.playbackController.attachVideo(null);
  }

  private getWatchVideoId(): string | null {
    if (location.pathname !== '/watch') return null;
    const v = new URLSearchParams(location.search).get('v');
    return v && v.trim() ? v.trim() : null;
  }

  private handleRouteChange(): void {
    if (this.contextInvalidated) return;
    const videoId = this.getWatchVideoId();

    if (!videoId) {
      // Non-watch pages (Home, Shorts, Search, etc.): cleanly hide/unmount and cancel requests
      this.cleanupCurrentVideo();
      this.currentVideoId = null;
      this.panel.unmount();
      this.overlay.unmount();
      this.playerToggle.stopWatching();
      this.stopObservingPlayer();
      return;
    }

    this.playerToggle.startWatching();

    if (!this.settings.extensionEnabled) {
      if (videoId !== this.currentVideoId) {
        this.cleanupCurrentVideo();
        this.currentVideoId = videoId;
      }
      this.panel.unmount();
      this.overlay.unmount();
      this.stopObservingPlayer();
      return;
    }

    if (videoId === this.currentVideoId && this.panel.isMounted()) {
      this.attachVideoElement();
      this.playerToggle.ensureMounted();
      return;
    }

    // Switching to a new watch video
    this.cleanupCurrentVideo();
    this.currentVideoId = videoId;
    this.ensureMountedAndLoad(videoId);
  }

  private handleExtensionToggle(nextEnabled: boolean): void {
    if (this.contextInvalidated) return;
    if (this.settings.extensionEnabled === nextEnabled) return;
    this.settings = { ...this.settings, extensionEnabled: nextEnabled };
    this.playerToggle.setEnabled(nextEnabled);
    this.applyExtensionEnabledState();
    void saveSyncSettings({ extensionEnabled: nextEnabled });
  }

  private applyExtensionEnabledState(): void {
    if (!this.settings.extensionEnabled) {
      this.cleanupCurrentVideo();
      this.panel.unmount();
      this.overlay.unmount();
      this.stopObservingPlayer();
      this.applyOverlaySettings();
      if (this.currentVideoId) {
        this.playerToggle.startWatching();
      }
      return;
    }

    const videoId = this.getWatchVideoId();
    if (!videoId) return;
    this.currentVideoId = videoId;
    this.playerToggle.startWatching();
    this.ensureMountedAndLoad(videoId);
  }

  private cleanupCurrentVideo(): void {
    this.loadAbort?.abort();
    this.loadAbort = null;
    this.cancelTranslation();
    this.resetSentenceHover();
    this.cancelLookup();
    this.hoverController.reset();
    void this.chromeTranslator.destroy();

    this.popover.close(false);
    this.pausedByPopover = false;

    this.tracks = [];
    this.currentTrack = null;
    this.currentResolution = null;
    this.currentRawJson3 = null;
    this.currentVideoTitle = '';
    this.sentences = [];
    this.translationsById = {};
    this.activeSentenceIdx = -1;
    this.playbackController.setSentences([]);
    this.overlay.updateSentence(null, null, 'en');

    this.panel.setEffectiveSourceOverride(null);
    this.panel.setBanner(null);
    this.panel.setProgress(null);
    this.panel.setTracks([]);
    this.panel.showLoading('正在加载字幕...');

    if (this.mountRetryTimer !== null) {
      window.clearTimeout(this.mountRetryTimer);
      this.mountRetryTimer = null;
    }
  }

  private ensureMountedAndLoad(videoId: string): void {
    const tryMount = (attempt: number) => {
      if (this.currentVideoId !== videoId || !this.settings.extensionEnabled) return;

      const secondary = this.findSecondaryContainer();
      if (secondary) {
        this.panel.mount(secondary);
        this.overlay.mount(document.getElementById('movie_player'));
        this.playerToggle.ensureMounted();
        this.applyOverlaySettings();
        this.observePlayerHeight();
        this.attachVideoElement();
        void this.loadVideoSubtitles(videoId);
        return;
      }

      if (attempt < 40) {
        this.mountRetryTimer = window.setTimeout(() => tryMount(attempt + 1), 200);
      }
    };

    tryMount(0);
  }

  private findSecondaryContainer(): HTMLElement | null {
    // Prefer #secondary-inner inside ytd-watch-flexy #secondary so panel sits cleanly at top of sidebar
    const inner = document.querySelector<HTMLElement>('ytd-watch-flexy #secondary #secondary-inner');
    if (inner) return inner;
    const secondary = document.querySelector<HTMLElement>('ytd-watch-flexy #secondary');
    if (secondary) return secondary;
    return document.getElementById('secondary');
  }

  private observePlayerHeight(): void {
    this.stopObservingPlayer();

    const updateHeight = () => {
      const player =
        document.getElementById('movie_player') ||
        document.querySelector<HTMLElement>('#player-container-outer');
      const h = player?.getBoundingClientRect().height ?? 0;
      if (h >= 240) {
        this.panel.setHeight(h);
      } else {
        this.panel.setHeight(520);
      }
    };

    updateHeight();

    const target =
      document.getElementById('movie_player') ||
      document.querySelector<HTMLElement>('#player-container-outer');
    if (target && typeof ResizeObserver !== 'undefined') {
      this.playerResizeObserver = new ResizeObserver(() => updateHeight());
      this.playerResizeObserver.observe(target);
    }
  }

  private stopObservingPlayer(): void {
    if (this.playerResizeObserver) {
      this.playerResizeObserver.disconnect();
      this.playerResizeObserver = null;
    }
  }

  private attachVideoElement(): void {
    const video = document.querySelector<HTMLVideoElement>('video.html5-main-video') || document.querySelector<HTMLVideoElement>('video');
    if (video === this.videoEl) return;

    if (this.videoEl) {
      this.videoEl.removeEventListener('timeupdate', this.onVideoTimeUpdate);
      this.videoEl.removeEventListener('seeked', this.onVideoSeeked);
    }

    this.videoEl = video;
    this.playbackController.attachVideo(video);
    if (this.videoEl) {
      this.videoEl.addEventListener('timeupdate', this.onVideoTimeUpdate);
      this.videoEl.addEventListener('seeked', this.onVideoSeeked);
    }
  }

  private syncTheme(): void {
    const isDark = document.documentElement.hasAttribute('dark');
    this.panel.setTheme(isDark);
    this.popover.setTheme(isDark);
  }

  private async loadVideoSubtitles(videoId: string): Promise<void> {
    if (this.contextInvalidated || !this.settings.extensionEnabled) return;
    this.loadAbort?.abort();
    const abort = new AbortController();
    this.loadAbort = abort;

    this.panel.setBanner(null);
    this.panel.setProgress(null);
    this.panel.showLoading('正在获取字幕轨道...');

    try {
      const info = await getPlayerCaptionsInfo(videoId);
      if (abort.signal.aborted || this.currentVideoId !== videoId) return;

      this.currentVideoTitle = info.title || document.title.replace(/\s*-\s*YouTube$/i, '').trim();
      this.tracks = info.tracks;
      if (this.tracks.length === 0) {
        this.panel.setTracks([]);
        this.panel.showEmptyMessage('该视频没有可用字幕');
        return;
      }

      const defaultTrack = pickDefaultTrack(
        this.tracks,
        info.defaultTrackIndex,
        this.settings.targetLang,
      );
      this.panel.setTracks(this.tracks, defaultTrack.vssId);
      await this.loadTrack(videoId, defaultTrack, abort.signal);
    } catch (err) {
      if (abort.signal.aborted || this.currentVideoId !== videoId) return;
      if (this.tracks.length === 0) {
        this.panel.setTracks([]);
      }
      const msg = err instanceof Error ? err.message : '加载字幕失败，请稍后重试';
      this.panel.showEmptyMessage(msg.replace(/^RATE_LIMIT:/, ''));
    }
  }

  private async loadTrack(
    videoId: string,
    track: CaptionTrack,
    signal: AbortSignal,
  ): Promise<void> {
    this.cancelTranslation();
    this.currentTrack = track;
    this.currentRawJson3 = null;
    this.sentences = [];
    this.translationsById = {};
    this.activeSentenceIdx = -1;
    this.overlay.updateSentence(null, null, track.languageCode);

    this.panel.setBanner(null);
    this.panel.setProgress(null);
    this.panel.showLoading(`正在拉取字幕 (${track.name})...`);

    const isCancelled = () =>
      signal.aborted || this.currentVideoId !== videoId || this.currentTrack !== track;

    // Apply effective translation source immediately on track selection (before fetching caption body)
    // so loading/failed ASR tracks still show the ASR translation mode and manual tracks restore user choice.
    if (track.kind !== 'asr') {
      this.panel.setEffectiveSourceOverride(null);
    }

    const loaded = await loadTrackWithEffectiveSource<Json3Response>({
      resolve: () => this.resolveTranslationForTrack(track),
      applyOverride: (resolution, override) => {
        this.currentResolution = resolution;
        this.panel.setEffectiveSourceOverride(override);
      },
      isCancelled,
      fetchTrackData: async () => {
        const ttCacheKey = buildTimedtextCacheKey(videoId, track.vssId, '');
        let json3: Json3Response | null = null;

        // Read original json3 from IndexedDB timedtext_cache first (zero YouTube request on hit)
        try {
          const cached = await sendBgMessage<Json3Response | null>({
            type: 'GET_TIMEDTEXT_CACHE',
            cacheKey: ttCacheKey,
          });
          if (cached && Array.isArray(cached.events) && cached.events.length > 0) {
            json3 = cached;
          }
        } catch {
          // ignore cache read failure
        }
        if (isCancelled()) return { events: [] };

        if (!json3) {
          json3 = await fetchTimedtextJson3({
            videoId,
            baseUrl: track.baseUrl,
            lang: track.languageCode,
            kind: track.kind,
            name: track.name,
          });
          if (isCancelled()) return { events: [] };
          if (json3 && Array.isArray(json3.events) && json3.events.length > 0) {
            sendBgMessage({
              type: 'SET_TIMEDTEXT_CACHE',
              cacheKey: ttCacheKey,
              data: json3,
            }).catch(() => {});
          }
        }

        return json3;
      },
    });
    if (!loaded || isCancelled()) return;

    const { resolution, data: json3 } = loaded;
    this.currentRawJson3 = json3;

    const sentences = segmentSubtitles(
      json3,
      track.languageCode,
      this.settings.translationSource,
      track.kind,
    );
    if (sentences.length === 0) {
      this.panel.showEmptyMessage('该视频没有可用字幕');
      return;
    }

    this.sentences = sentences;
    this.playbackController.setSentences(sentences);
    const isBilingual = this.settings.displayMode === 'bilingual';
    const canTranslate = isBilingual && resolution.effectiveSource !== null;
    this.panel.renderSentences(sentences, track.languageCode, canTranslate);

    this.attachVideoElement();
    this.syncPlaybackHighlight(true);

    if (isBilingual) {
      void this.startTranslation();
    }
  }

  /**
   * Re-segment cached raw json3 locally (no network re-fetch) when switching between
   * cue-boundary mode ('youtube') and sentence mode ('llm' / 'chrome'), then snap highlight & scroll.
   */
  private resegmentAndRenderFromRaw(): void {
    if (!this.currentRawJson3 || !this.currentTrack) return;
    this.popover.close(false);
    this.resetSentenceHover();
    const sentences = segmentSubtitles(
      this.currentRawJson3,
      this.currentTrack.languageCode,
      this.settings.translationSource,
      this.currentTrack.kind,
    );
    this.sentences = sentences;
    this.translationsById = {};
    this.playbackController.setSentences(sentences);
    this.activeSentenceIdx = -1;
    const isBilingual = this.settings.displayMode === 'bilingual';
    this.panel.renderSentences(sentences, this.currentTrack.languageCode, isBilingual);
    this.attachVideoElement();
    this.syncPlaybackHighlight(true);
  }

  private cancelTranslation(): void {
    if (this.translateAbort) {
      this.translateAbort.abort();
      this.translateAbort = null;
    }
  }

  private ensureChromeSupportDetected(): Promise<boolean> {
    if (this.chromeSupported !== null) {
      return Promise.resolve(this.chromeSupported);
    }
    if (!this.chromeSupportPromise) {
      this.chromeSupportPromise = this.chromeTranslator
        .detectSupport()
        .then((supported) => {
          this.chromeSupported = supported;
          this.panel.setChromeTranslatorSupported(supported);
          return supported;
        })
        .catch(() => {
          this.chromeSupported = false;
          this.panel.setChromeTranslatorSupported(false);
          return false;
        });
    }
    return this.chromeSupportPromise;
  }

  private async resolveTranslationForTrack(
    track: CaptionTrack | null,
  ): Promise<EffectiveTranslationResolution> {
    const isAsr = track?.kind === 'asr';
    if (!isAsr) {
      return resolveEffectiveTranslationSource({
        trackKind: track?.kind,
        userSource: this.settings.translationSource,
        chromeSupported: Boolean(this.chromeSupported),
        llmConfigured: false,
      });
    }

    const [chromeSupported, llmConfig] = await Promise.all([
      this.ensureChromeSupportDetected(),
      getLlmConfig(),
    ]);
    return resolveEffectiveTranslationSource({
      trackKind: track.kind,
      userSource: this.settings.translationSource,
      asrUserSource: this.settings.asrTranslationSource,
      chromeSupported,
      llmConfigured: isLlmConfigured(llmConfig),
    });
  }

  private async startTranslation(options?: {
    allowChromeDownload?: boolean;
    forceAsrLlmFallback?: boolean;
    fallbackNotice?: string;
  }): Promise<void> {
    this.cancelTranslation();
    if (this.contextInvalidated || !this.settings.extensionEnabled) return;

    const videoId = this.currentVideoId;
    const track = this.currentTrack;
    if (!videoId || !track || this.sentences.length === 0) return;

    const abort = new AbortController();
    this.translateAbort = abort;

    const isAsrTrack = track.kind === 'asr';
    let resolution = await this.resolveTranslationForTrack(track);
    if (abort.signal.aborted || this.currentVideoId !== videoId || this.currentTrack !== track) {
      return;
    }

    if (isAsrTrack && options?.forceAsrLlmFallback) {
      const llmConfig = await getLlmConfig();
      if (abort.signal.aborted || this.currentVideoId !== videoId || this.currentTrack !== track) {
        return;
      }
      if (isLlmConfigured(llmConfig)) {
        resolution = {
          effectiveSource: 'llm',
          isAsrOverride: true,
          fellBackToLlm: true,
          notice:
            options.fallbackNotice ??
            'Chrome 内置翻译当前不可用，自动生成字幕已退回大模型翻译',
        };
      } else {
        resolution = {
          effectiveSource: null,
          isAsrOverride: true,
          fellBackToLlm: false,
          notice:
            options.fallbackNotice ??
            'Chrome 内置翻译不支持该语言对且未配置大模型，自动生成字幕当前仅显示原文',
        };
      }
    }

    this.currentResolution = resolution;
    this.panel.setEffectiveSourceOverride(toEffectiveSourceOverride(resolution));

    this.panel.setBanner(null);
    this.translationsById = {};

    if (!resolution.effectiveSource) {
      this.panel.clearPendingPlaceholders();
      this.panel.setProgress(null);
      this.syncOverlaySentence();
      this.panel.setBanner(
        'warn',
        resolution.notice ||
          '自动生成字幕需使用 Chrome 翻译（Chrome 138+）或已配置的大模型，当前仅显示原文',
        { label: '打开设置', onClick: () => this.openOptionsPage() },
      );
      return;
    }

    this.panel.markTranslationsPending();
    this.syncOverlaySentence();

    if (resolution.fellBackToLlm && resolution.notice) {
      this.panel.setBanner('warn', resolution.notice);
    }

    const provider = createTranslationProvider(resolution.effectiveSource, this.chromeTranslator);
    const total = this.sentences.length;

    if (provider.id === 'llm' || provider.id === 'chrome') {
      this.panel.setProgress(`0/${total}`);
    } else {
      this.panel.setProgress('翻译中...');
    }

    try {
      await provider.translate({
        videoId,
        track,
        sentences: this.sentences,
        targetLang: this.settings.targetLang,
        getCurrentIndex: () => Math.max(0, this.activeSentenceIdx),
        signal: abort.signal,
        allowDownload: options?.allowChromeDownload ?? false,
        onDownloadProgress: (pct) => {
          if (abort.signal.aborted) return;
          this.panel.setProgress(`下载模型 ${pct}%`);
        },
        onBatch: (partial) => {
          if (abort.signal.aborted) return;
          Object.assign(this.translationsById, partial);
          this.panel.applyTranslations(partial);
          this.syncOverlaySentence();
        },
        onProgress: (done, all) => {
          if (abort.signal.aborted) return;
          if (done >= all) {
            this.panel.setProgress(null);
          } else {
            this.panel.setProgress(`${done}/${all}`);
          }
        },
        onError: (message, code, info) => {
          if (abort.signal.aborted) return;
          const isFatal = info ? info.fatal : true;
          const showSettings =
            code === 'AUTH_ERROR' ||
            code === 'PERMISSION_DENIED' ||
            code === 'NOT_CONFIGURED' ||
            code === 'INVALID_URL' ||
            code === 'NOT_FOUND';
          this.panel.setBanner(
            'error',
            message,
            showSettings
              ? { label: '打开设置', onClick: () => this.openOptionsPage() }
              : undefined,
          );
          if (isFatal) {
            this.panel.clearPendingPlaceholders();
            this.panel.setProgress(null);
          } else if (info?.failedIds?.length && info.retry) {
            const retryFn = info.retry;
            this.panel.markBatchFailed(info.failedIds, () => {
              this.panel.setBanner(null);
              void retryFn();
            });
          }
        },
      });

      if (!abort.signal.aborted) {
        this.panel.clearPendingPlaceholders();
        this.panel.setProgress(null);
      }
    } catch (err) {
      if (abort.signal.aborted) return;
      if (err instanceof ChromeTranslatorError) {
        if (err.code === 'ABORTED') return;
        this.panel.clearPendingPlaceholders();
        this.panel.setProgress(null);

        if (err.code === 'NEEDS_DOWNLOAD') {
          this.panel.setBanner('warn', 'Chrome 内置翻译模型尚未下载', {
            label: '点击下载 Chrome 翻译模型',
            onClick: () => {
              void this.startTranslation({ allowChromeDownload: true });
            },
          });
          return;
        }
        if (err.code === 'UNAVAILABLE') {
          if (isAsrTrack) {
            const llmConfig = await getLlmConfig();
            if (abort.signal.aborted) return;
            if (isLlmConfigured(llmConfig)) {
              void this.startTranslation({
                forceAsrLlmFallback: true,
                fallbackNotice: 'Chrome 内置翻译不支持该语言对，自动生成字幕已自动退回大模型翻译',
              });
              return;
            }
            this.currentResolution = {
              effectiveSource: null,
              isAsrOverride: true,
              fellBackToLlm: false,
            };
            this.panel.setEffectiveSourceOverride({ active: true, effectiveSource: null });
            this.panel.setBanner(
              'warn',
              'Chrome 内置翻译不支持该语言对，且未配置大模型，自动生成字幕当前仅显示原文',
              { label: '打开设置', onClick: () => this.openOptionsPage() },
            );
            return;
          }
          this.panel.setBanner(
            'warn',
            'Chrome 内置翻译不支持该语言对，可切换至 YT 自动翻译或大模型',
            {
              label: '切回 YT 自动翻译',
              onClick: () => {
                void this.handleSourceChange('youtube');
              },
            },
          );
          return;
        }
        if (isAsrTrack) {
          const llmConfig = await getLlmConfig();
          if (abort.signal.aborted) return;
          if (isLlmConfigured(llmConfig)) {
            void this.startTranslation({
              forceAsrLlmFallback: true,
              fallbackNotice: `Chrome 翻译不可用（${err.message}），自动生成字幕已退回大模型翻译`,
            });
            return;
          }
          this.currentResolution = {
            effectiveSource: null,
            isAsrOverride: true,
            fellBackToLlm: false,
          };
          this.panel.setEffectiveSourceOverride({ active: true, effectiveSource: null });
          this.panel.setBanner(
            'warn',
            `Chrome 翻译不可用（${err.message}），且未配置大模型，自动生成字幕当前仅显示原文`,
            { label: '打开设置', onClick: () => this.openOptionsPage() },
          );
          return;
        }
        this.panel.setBanner('error', err.message, {
          label: '切回 YT 自动翻译',
          onClick: () => {
            void this.handleSourceChange('youtube');
          },
        });
        return;
      }

      const msg = err instanceof Error ? err.message : '翻译失败';
      const isYouTube = provider.id === 'youtube';
      this.panel.setBanner(
        isYouTube ? 'warn' : 'error',
        msg,
        isYouTube
          ? {
              label: '切换大模型',
              onClick: () => this.handleSourceChange('llm'),
            }
          : {
              label: '打开设置',
              onClick: () => this.openOptionsPage(),
            },
      );
      this.panel.clearPendingPlaceholders();
      this.panel.setProgress(null);
    }
  }

  private syncPlaybackHighlight(forceScroll: boolean): void {
    if (!this.videoEl || this.sentences.length === 0) return;
    const t = this.videoEl.currentTime;
    const idx = findActiveSentenceIndex(this.sentences, t);
    this.activeSentenceIdx = idx;
    const sentenceId = idx >= 0 ? this.sentences[idx].id : null;
    this.panel.setActiveSentence(sentenceId, forceScroll);
    this.syncOverlaySentence();
  }

  private syncOverlaySentence(): void {
    if (!this.videoEl || this.sentences.length === 0) {
      this.overlay.updateSentence(null, null, this.currentTrack?.languageCode || 'en');
      return;
    }
    const strict = findStrictSentenceAtTime(this.sentences, this.videoEl.currentTime);
    const trans = strict ? this.translationsById[strict.id] ?? null : null;
    this.overlay.updateSentence(strict, trans, this.currentTrack?.languageCode || 'en');
  }

  private applyOverlaySettings(): void {
    this.overlay.applyConfig({
      enabled: this.settings.extensionEnabled && this.settings.overlayEnabled,
      displayMode: this.settings.displayMode,
      fontSize: this.settings.overlayFontSize,
      bgOpacity: this.settings.overlayBgOpacity,
      bottomPercent: this.settings.overlayBottomPercent,
    });
  }

  private seekTo(startSec: number, sentenceIndex?: number): void {
    this.attachVideoElement();
    if (!this.videoEl) return;
    if (typeof sentenceIndex === 'number') {
      this.playbackController.onManualJumpToSentence(sentenceIndex);
    }
    this.videoEl.currentTime = Math.max(0, startSec);
    if (this.videoEl.paused) {
      this.videoEl.play().catch(() => {});
    }
    this.syncPlaybackHighlight(true);
  }

  private async handleToggleOverlay(): Promise<void> {
    if (this.contextInvalidated) return;
    const next = !this.settings.overlayEnabled;
    this.settings = await saveSyncSettings({ overlayEnabled: next });
    if (this.contextInvalidated) return;
    this.panel.applySettings(this.settings);
    this.applyOverlaySettings();
    this.syncOverlaySentence();
  }

  private openVocabPage(): void {
    if (this.contextInvalidated) return;
    sendBgMessage({ type: 'OPEN_VOCAB_PAGE' }).catch(() => {});
  }

  private async handleModeChange(mode: DisplayMode): Promise<void> {
    if (this.contextInvalidated) return;
    if (this.settings.displayMode === mode) return;
    this.resetSentenceHover();
    this.settings = await saveSyncSettings({ displayMode: mode });
    if (this.contextInvalidated) return;
    this.panel.setDisplayMode(mode);
    this.applyOverlaySettings();

    if (mode === 'bilingual' && this.sentences.length > 0) {
      void this.startTranslation();
    } else if (mode === 'original') {
      this.cancelTranslation();
      this.panel.setProgress(null);
      this.panel.setBanner(null);
    }
  }

  private async handleTargetLangChange(targetLang: string): Promise<void> {
    if (this.contextInvalidated) return;
    if (this.settings.targetLang === targetLang) return;
    this.resetSentenceHover();
    this.translationsById = {};
    const isChrome =
      this.currentResolution?.effectiveSource === 'chrome' ||
      (this.currentTrack?.kind !== 'asr' && this.settings.translationSource === 'chrome');
    this.settings = { ...this.settings, targetLang };
    void saveSyncSettings({ targetLang });
    if (isChrome) {
      void this.chromeTranslator.destroy();
    }
    if (this.settings.displayMode === 'bilingual' && this.sentences.length > 0) {
      // Called inside <select> change user gesture -> allow downloading model for new language pair
      void this.startTranslation({ allowChromeDownload: isChrome });
    }
  }

  private async handleSourceChange(translationSource: TranslationSource): Promise<void> {
    if (this.contextInvalidated) return;
    if (this.currentTrack?.kind === 'asr') {
      if (translationSource !== 'chrome' && translationSource !== 'llm') return;
      if (
        this.settings.asrTranslationSource === translationSource &&
        this.currentResolution?.effectiveSource === translationSource
      ) {
        return;
      }
      this.resetSentenceHover();
      this.translationsById = {};
      const prevEffective = this.currentResolution?.effectiveSource;
      this.settings = { ...this.settings, asrTranslationSource: translationSource };
      // Persist ASR choice separately so the manual track's translationSource is never overwritten
      void saveSyncSettings({ asrTranslationSource: translationSource });

      if (prevEffective === 'chrome' && translationSource !== 'chrome') {
        void this.chromeTranslator.destroy();
      }

      const resolution = await this.resolveTranslationForTrack(this.currentTrack);
      this.currentResolution = resolution;
      this.panel.setEffectiveSourceOverride(toEffectiveSourceOverride(resolution));

      if (this.settings.displayMode === 'bilingual' && this.sentences.length > 0) {
        void this.startTranslation({ allowChromeDownload: translationSource === 'chrome' });
      }
      return;
    }

    if (this.settings.translationSource === translationSource) return;
    this.resetSentenceHover();
    this.translationsById = {};
    const prevSource = this.settings.translationSource;
    this.settings = { ...this.settings, translationSource };
    this.panel.applySettings(this.settings);

    // Persist asynchronously so we preserve user activation from the <select> change event
    void saveSyncSettings({ translationSource });

    if (prevSource === 'chrome' && translationSource !== 'chrome') {
      void this.chromeTranslator.destroy();
    }

    // Re-segment locally from cached json3 when switching between YouTube cue-boundary mode and LLM/Chrome sentence mode
    const segModeChanged = (prevSource === 'youtube') !== (translationSource === 'youtube');
    if (segModeChanged && this.currentRawJson3 && this.currentTrack) {
      this.resegmentAndRenderFromRaw();
    }

    if (this.settings.displayMode === 'bilingual' && this.sentences.length > 0) {
      void this.startTranslation({ allowChromeDownload: translationSource === 'chrome' });
    }
  }

  private async handleTrackChange(vssId: string): Promise<void> {
    if (this.contextInvalidated) return;
    const track = this.tracks.find((t) => t.vssId === vssId);
    if (!track || !this.currentVideoId) return;
    this.resetSentenceHover();
    if (
      this.settings.translationSource === 'chrome' ||
      this.currentResolution?.effectiveSource === 'chrome'
    ) {
      void this.chromeTranslator.destroy();
    }
    this.loadAbort?.abort();
    const abort = new AbortController();
    this.loadAbort = abort;
    try {
      await this.loadTrack(this.currentVideoId, track, abort.signal);
    } catch (err) {
      if (abort.signal.aborted) return;
      this.panel.showEmptyMessage(err instanceof Error ? err.message : '切换轨道失败');
    }
  }

  private async handleCollapseChange(panelCollapsed: boolean): Promise<void> {
    if (this.contextInvalidated) return;
    this.settings = await saveSyncSettings({ panelCollapsed });
  }

  private openOptionsPage(): void {
    if (this.contextInvalidated) return;
    sendBgMessage({ type: 'OPEN_OPTIONS' }).catch(() => {});
  }

  private cancelSingleSentenceTranslationAndHide(): void {
    this.glossRequestSeq++;
    this.panel.setHoveredWord(null);
    if (this.singleTranslateAbort) {
      this.singleTranslateAbort.abort();
      this.singleTranslateAbort = null;
    }
    this.sentenceTooltip.hide();
  }

  private resetSentenceHover(): void {
    this.sentenceHoverController.onModeOrContextReset();
    this.cancelSingleSentenceTranslationAndHide();
  }

  private async lookupOfflineShortGloss(
    term: string,
    sentence: Sentence,
  ): Promise<string | null> {
    const cacheKey = term.trim().toLowerCase();
    if (!cacheKey) return null;
    if (this.offlineGlossCache.has(cacheKey)) {
      return this.offlineGlossCache.get(cacheKey) ?? null;
    }
    if (this.contextInvalidated) return null;

    try {
      const requestId = `gl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const res = await sendBgMessage<LookupResult>(
        {
          type: 'LOOKUP_TERM',
          requestId,
          term,
          sentence: sentence.text,
          sourceLang: this.currentTrack?.languageCode || 'en',
          targetLang: this.settings.targetLang,
          targetLangName: getTargetLanguageName(this.settings.targetLang),
          // Force strictly offline ECDICT + lemmatizer lookup; never call LLM
          translationSource: 'youtube',
        },
        CONTENT_LOOKUP_TIMEOUT_MS,
      );
      if (!res || res.notFound) {
        this.offlineGlossCache.set(cacheKey, null);
        return null;
      }
      const shortGloss = formatShortOfflineGloss(res.commonMeaning);
      this.offlineGlossCache.set(cacheKey, shortGloss);
      return shortGloss;
    } catch {
      return null;
    }
  }

  private async handleHoverWordGlossUpdate(
    meta: RowHoverMeta,
    word: HoverWordInfo | null,
  ): Promise<void> {
    const seq = ++this.glossRequestSeq;
    this.panel.setHoveredWord(word?.key ?? null);

    if (
      !word ||
      this.contextInvalidated ||
      !this.settings.extensionEnabled ||
      this.settings.displayMode !== 'original' ||
      this.popover.isOpen()
    ) {
      this.sentenceTooltip.setWordGloss(null);
      return;
    }

    const cacheKey = word.term.trim().toLowerCase();
    if (this.offlineGlossCache.has(cacheKey)) {
      const cached = this.offlineGlossCache.get(cacheKey) ?? null;
      this.sentenceTooltip.setWordGloss(cached ? { word: word.term, meaning: cached } : null);
      return;
    }

    // Clear stale gloss from previous word immediately while fetching offline gloss
    this.sentenceTooltip.setWordGloss(null);
    const meaning = await this.lookupOfflineShortGloss(word.term, meta.sentence);
    if (
      seq !== this.glossRequestSeq ||
      this.contextInvalidated ||
      !this.settings.extensionEnabled ||
      this.settings.displayMode !== 'original' ||
      this.popover.isOpen() ||
      this.sentenceHoverController.getActiveSentenceId() !== meta.sentence.id
    ) {
      return;
    }
    this.sentenceTooltip.setWordGloss(meaning ? { word: word.term, meaning } : null);
  }

  private async handleSentenceHoverTranslate(
    meta: RowHoverMeta,
    word: HoverWordInfo | null,
  ): Promise<void> {
    this.cancelSingleSentenceTranslationAndHide();

    if (
      this.contextInvalidated ||
      !this.settings.extensionEnabled ||
      this.settings.displayMode !== 'original' ||
      this.popover.isOpen()
    ) {
      return;
    }

    const videoId = this.currentVideoId;
    const track = this.currentTrack;
    if (!videoId || !track) return;

    // Highlight hovered word (if any) and resolve its offline short gloss in parallel
    void this.handleHoverWordGlossUpdate(meta, word);

    const sentence = meta.sentence;
    const inMemory = this.translationsById[sentence.id]?.trim();
    if (inMemory) {
      this.sentenceTooltip.showTranslation(inMemory, meta.getRowRect(), meta.getPanelRect());
      return;
    }

    const abort = new AbortController();
    this.singleTranslateAbort = abort;

    const isStillValid = (): boolean =>
      !abort.signal.aborted &&
      this.singleTranslateAbort === abort &&
      this.settings.extensionEnabled &&
      this.settings.displayMode === 'original' &&
      !this.popover.isOpen() &&
      this.currentVideoId === videoId &&
      this.currentTrack === track;

    try {
      const resolution = await this.resolveTranslationForTrack(track);
      if (!isStillValid()) return;

      this.currentResolution = resolution;
      if (!resolution.effectiveSource) {
        this.sentenceTooltip.showError(
          resolution.notice || '当前不支持 Chrome 翻译且未配置大模型',
          meta.getRowRect(),
          meta.getPanelRect(),
        );
        return;
      }

      const res = await translateSingleSentence({
        source: resolution.effectiveSource,
        videoId,
        track,
        sentence,
        allSentences: this.sentences,
        targetLang: this.settings.targetLang,
        signal: abort.signal,
        chromeManager: this.chromeTranslator,
        onCacheMiss: () => {
          if (isStillValid()) {
            this.sentenceTooltip.showLoading(meta.getRowRect(), meta.getPanelRect());
          }
        },
      });
      if (!isStillValid()) return;

      if (res.allTranslations) {
        Object.assign(this.translationsById, res.allTranslations);
        this.panel.applyTranslations(res.allTranslations);
      } else if (res.translation) {
        this.translationsById[sentence.id] = res.translation;
        this.panel.applyTranslations({ [sentence.id]: res.translation });
      }

      this.sentenceTooltip.showTranslation(res.translation, meta.getRowRect(), meta.getPanelRect());
    } catch (err) {
      if (!isStillValid()) return;
      const errObj = err as Error & { code?: string };
      if (errObj.code === 'ABORTED') return;
      this.sentenceTooltip.showError(
        formatShortSentenceHoverError(err),
        meta.getRowRect(),
        meta.getPanelRect(),
      );
    } finally {
      if (this.singleTranslateAbort === abort) {
        this.singleTranslateAbort = null;
      }
    }
  }

  private cancelLookup(): void {
    if (this.activeLookupAbort) {
      this.activeLookupAbort.abort();
      this.activeLookupAbort = null;
    }
    if (this.activeLookupRequestId) {
      sendBgMessage({
        type: 'CANCEL_REQUESTS',
        requestIds: [this.activeLookupRequestId],
      }).catch(() => {});
      this.activeLookupRequestId = null;
    }
  }

  private async handleLookupTerm(
    term: string,
    sentence: Sentence,
    anchorRect: DOMRect,
    trigger: LookupTrigger,
  ): Promise<void> {
    if (this.contextInvalidated) return;
    this.sentenceHoverController.onLookupPopoverOpened();
    this.cancelSingleSentenceTranslationAndHide();
    this.cancelLookup();

    const requestId = `lk_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const lookupAbort = new AbortController();
    this.activeLookupRequestId = requestId;
    this.activeLookupAbort = lookupAbort;
    this.activeLookupSentence = sentence;

    const sourceLang = this.currentTrack?.languageCode || 'en';
    const currentSource: TranslationSource =
      this.currentResolution?.effectiveSource ??
      (this.currentTrack?.kind === 'asr' ? 'youtube' : this.settings.translationSource);
    this.popover.showLoading(term, sourceLang, anchorRect, trigger);

    // In 'chrome' mode, translate term in parallel using the same Translator instance (best-effort)
    const chromeTermPromise: Promise<string | null> | null =
      currentSource === 'chrome'
        ? this.chromeTranslator.translateTermIfReady(
            term,
            sourceLang,
            this.settings.targetLang,
            lookupAbort.signal,
          )
        : null;

    const isResultSaved = (res: LookupResult): boolean =>
      this.savedVocabKeys.has(buildVocabKey(res.word, sentence.text));

    try {
      const result = await sendBgMessage<LookupResult>(
        {
          type: 'LOOKUP_TERM',
          requestId,
          term,
          sentence: sentence.text,
          sourceLang,
          targetLang: this.settings.targetLang,
          targetLangName: getTargetLanguageName(this.settings.targetLang),
          translationSource: currentSource,
        },
        CONTENT_LOOKUP_TIMEOUT_MS,
      );

      if (
        this.contextInvalidated ||
        !result ||
        this.activeLookupRequestId !== requestId ||
        lookupAbort.signal.aborted
      ) {
        return;
      }

      if (chromeTermPromise) {
        if (!result.notFound) {
          // Offline hit: display immediately, then append "Chrome 翻译：xxx" once ready
          this.popover.showResult(result, anchorRect, isResultSaved(result));
          const chromeText = await chromeTermPromise;
          if (
        this.contextInvalidated ||
        !result ||
        this.activeLookupRequestId !== requestId ||
        lookupAbort.signal.aborted
      ) {
        return;
      }
          this.activeLookupRequestId = null;
          this.activeLookupAbort = null;
          if (chromeText) {
            const merged = mergeChromeLookupResult(result, chromeText);
            this.popover.showResult(merged, anchorRect, isResultSaved(merged));
          }
          return;
        }

        // Offline miss: wait for Chrome translation so we don't flash "词典未收录" unnecessarily
        const chromeText = await chromeTermPromise;
        if (
        this.contextInvalidated ||
        !result ||
        this.activeLookupRequestId !== requestId ||
        lookupAbort.signal.aborted
      ) {
        return;
      }
        this.activeLookupRequestId = null;
        this.activeLookupAbort = null;
        const merged = mergeChromeLookupResult(result, chromeText);
        this.popover.showResult(merged, anchorRect, isResultSaved(merged));
        return;
      }

      this.activeLookupRequestId = null;
      this.activeLookupAbort = null;
      this.popover.showResult(result, anchorRect, isResultSaved(result));
    } catch (err) {
      if (
        this.contextInvalidated ||
        this.activeLookupRequestId !== requestId ||
        lookupAbort.signal.aborted
      ) {
        return;
      }
      this.activeLookupRequestId = null;
      this.activeLookupAbort = null;
      const errObj = err as Error & { code?: string };
      if (errObj.code === 'ABORTED') return;
      if (errObj.code === 'TIMEOUT') {
        sendBgMessage({ type: 'CANCEL_REQUESTS', requestIds: [requestId] }).catch(() => {});
      }
      const showConfig =
        errObj.code === 'AUTH_ERROR' ||
        errObj.code === 'PERMISSION_DENIED' ||
        errObj.code === 'NOT_CONFIGURED';
      this.popover.showError(errObj.message || '查词失败', anchorRect, showConfig);
    }
  }

  private async refreshVocabIndex(): Promise<void> {
    if (this.contextInvalidated) return;
    try {
      const index = await sendBgMessage<VocabHighlightIndex>({ type: 'VOCAB_GET_INDEX' });
      if (!index || this.contextInvalidated) return;
      this.savedVocabKeys = new Set(index.keys);
      this.savedVocabWords = new Set(index.words);
      this.panel.refreshVocabHighlights();
      this.overlay.refreshVocabHighlights();
    } catch {
      // ignore
    }
  }

  private async handleToggleSaveVocab(result: LookupResult): Promise<boolean> {
    if (this.contextInvalidated) return false;
    const sentence = this.activeLookupSentence;
    const videoId = this.currentVideoId || '';
    if (!sentence) return false;

    const key = buildVocabKey(result.word, sentence.text);
    if (this.savedVocabKeys.has(key)) {
      await sendBgMessage({ type: 'VOCAB_DELETE', keys: [key] });
      await this.refreshVocabIndex();
      return false;
    }

    const item: VocabItem = {
      key,
      word: result.word.trim(),
      wordLower: result.word.trim().toLowerCase().replace(/\s+/g, ' '),
      lemma: result.lemma?.trim() || undefined,
      phonetic: result.phonetic || undefined,
      pos: result.pos || undefined,
      meaning: result.chromeTranslation
        ? `${result.commonMeaning}\nChrome 翻译：${result.chromeTranslation}`
        : result.commonMeaning,
      contextMeaning: result.contextMeaning || undefined,
      sentence: sentence.text,
      translation: this.translationsById[sentence.id] || '',
      videoId,
      videoTitle: this.currentVideoTitle || document.title.replace(/\s*-\s*YouTube$/i, '').trim(),
      startTime: sentence.start,
      createdAt: Date.now(),
      source: result.source,
    };

    await sendBgMessage({ type: 'VOCAB_SAVE', item });
    await this.refreshVocabIndex();
    return true;
  }

  private handlePopoverOpen(trigger: LookupTrigger): void {
    this.sentenceHoverController.onLookupPopoverOpened();
    this.cancelSingleSentenceTranslationAndHide();
    // Only click/phrase lookups pause video; hover popovers never pause playback
    if (trigger !== 'click') return;
    this.attachVideoElement();
    if (this.settings.pauseOnLookup && this.videoEl && !this.videoEl.paused) {
      this.videoEl.pause();
      this.pausedByPopover = true;
    }
  }

  private handlePopoverClose(resumeVideo: boolean): void {
    this.hoverController.onPopoverClosed();
    this.cancelLookup();
    this.panel.clearWordSelection();
    this.overlay.clearWordSelection();
    if (resumeVideo && this.pausedByPopover && this.videoEl && this.videoEl.paused) {
      this.videoEl.play().catch(() => {});
    }
    this.pausedByPopover = false;
  }
}

const controller = new YouTubeSubtitleController();
void controller.init();

function formatShortSentenceHoverError(err: unknown): string {
  if (err instanceof ChromeTranslatorError) {
    if (err.code === 'NEEDS_DOWNLOAD') {
      return 'Chrome 翻译模型未下载，请切至双语模式下载';
    }
    if (err.code === 'UNAVAILABLE') {
      return 'Chrome 翻译不支持当前语言对';
    }
    return err.message || 'Chrome 翻译失败';
  }
  const msg = err instanceof Error ? err.message.trim() : '';
  return msg || '翻译失败';
}
