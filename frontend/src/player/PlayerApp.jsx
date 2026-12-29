import {
  PrebuiltLyricPlayer,
  RepeatMode,
  enableLyricRomanLineAtom,
  enableLyricTranslationLineAtom,
  hideLyricViewAtom,
  isLyricPageOpenedAtom,
  isShuffleActiveAtom,
  lyricFontFamilyAtom,
  musicAlbumNameAtom,
  musicArtistsAtom,
  musicCoverAtom,
  musicCoverIsVideoAtom,
  musicDurationAtom,
  musicIdAtom,
  musicLyricLinesAtom,
  musicNameAtom,
  musicPlayingAtom,
  musicPlayingPositionAtom,
  musicQualityTagAtom,
  musicVolumeAtom,
  onChangeVolumeAtom,
  onClickAudioQualityTagAtom,
  onCycleRepeatModeAtom,
  onLyricLineClickAtom,
  onPlayOrResumeAtom,
  onRequestNextSongAtom,
  onRequestOpenMenuAtom,
  onRequestPrevSongAtom,
  onSeekPositionAtom,
  onToggleShuffleAtom,
  repeatModeAtom,
  showBottomControlAtom,
  showMusicAlbumAtom,
  showRemainingTimeAtom,
  showVolumeControlAtom,
} from '@applemusic-like-lyrics/react-full';
import { useAtom, useStore } from 'jotai';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { localizeClassName } from '../i18n/index.js';
import {
  buildLyricsAttributionText,
  buildSongDedicationText,
  convertBackendLyricsToAmllLines,
  getLyricsViewKind,
  mapPlayModeToAmllControls,
  resolveNextModeFromAmllRepeat,
  resolveNextModeFromAmllShuffle,
} from '../lyrics/amllAdapter.js';
import { fetchSongLyrics } from '../playerApi.js';
import {
  filterAndSortSongs,
  isVideoSong,
  nextPlayMode,
  pickNextSong,
  pickPrevSong,
  resolvePlaybackList,
} from '../playerLogic.js';
import { formatLabel } from '../utils.js';
import EmptyStage from './components/EmptyStage.jsx';
import LyricsStatusOverlay from './components/LyricsStatusOverlay.jsx';
import PlaylistDrawer from './components/PlaylistDrawer.jsx';
import SettingsPopover from './components/SettingsPopover.jsx';
import ShortcutsDialog from './components/ShortcutsDialog.jsx';
import ToastHost from './components/ToastHost.jsx';
import TopBar from './components/TopBar.jsx';
import VideoStageOverlay from './components/VideoStageOverlay.jsx';
import { getSafeFallbackCoverUrl, resolveSafeCoverUrl } from './coverLoader.js';
import { useLocale } from './hooks/useLocale.js';
import { useMediaSession, useMediaSessionHandlers } from './hooks/useMediaSession.js';
import { usePlayerLibrary } from './hooks/usePlayerLibrary.js';
import { usePlayerShortcuts } from './hooks/usePlayerShortcuts.js';
import { useToasts } from './hooks/useToasts.js';
import {
  loadSavedBool,
  loadSavedMode,
  loadSavedSort,
  loadSavedSpeed,
  loadSavedVolume,
  STORAGE_KEYS,
  stopMediaElement,
} from './playerStorage.js';

const PLAYER_FONT_FAMILY =
  "'Roboto', 'PingFang TC', 'Noto Sans TC', 'Microsoft JhengHei', 'PingFang SC', 'Noto Sans SC', 'Microsoft YaHei', system-ui, -apple-system, sans-serif";

export default function PlayerApp() {
  const store = useStore();
  const { locale, setLocale, t } = useLocale();

  const audioRef = useRef(null);
  const videoRef = useRef(null);
  const coverFrameRef = useRef(null);

  const [allSongs, setAllSongs] = useState([]);
  const [currentSong, setCurrentSong] = useState(null);
  const [settings, setSettings] = useState(() => ({
    class_name: t('app.defaultClassName'),
    public_preview: true,
  }));
  const [isAdmin, setIsAdmin] = useState(false);
  const [sseStatus, setSseStatus] = useState('connecting');
  const [searchQuery, setSearchQuery] = useState('');
  const [mediaFilter, setMediaFilter] = useState('all');
  const [sortOrder, setSortOrder] = useState(loadSavedSort);
  const [playMode, setPlayMode] = useState(loadSavedMode);
  const [volume, setVolume] = useState(loadSavedVolume);
  const [muted, setMuted] = useState(() => localStorage.getItem(STORAGE_KEYS.muted) === 'true');
  const [playbackRate, setPlaybackRate] = useState(loadSavedSpeed);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [initialLoaded, setInitialLoaded] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const [currentLyrics, setCurrentLyrics] = useState(null);
  const [lyricsLoading, setLyricsLoading] = useState(false);

  const [playlistOpen, setPlaylistOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(() => Boolean(document.fullscreenElement));
  const { toasts, showToast, dismissToast } = useToasts();

  const [hideLyricView, setHideLyricView] = useAtom(hideLyricViewAtom);
  const [showTranslation, setShowTranslation] = useAtom(enableLyricTranslationLineAtom);
  const [showRomaji, setShowRomaji] = useAtom(enableLyricRomanLineAtom);

  const visibleSongs = useMemo(
    () =>
      filterAndSortSongs(allSongs, {
        query: searchQuery,
        mediaFilter,
        sortOrder,
      }),
    [allSongs, searchQuery, mediaFilter, sortOrder],
  );

  const canAccessMedia = Boolean(settings.public_preview || isAdmin);
  const isVideo = isVideoSong(currentSong);

  // Mutable runtime ref for zero-staleness imperative media & SSE handlers
  const rtRef = useRef({
    allSongs: [],
    visibleSongs: [],
    currentSong: null,
    settings: { class_name: '', public_preview: true },
    isAdmin: false,
    playMode: 'list',
    volume: 85,
    muted: false,
    playbackRate: 1,
    shuffleHistory: [],
    isPlaying: false,
    trackSwitchPendingPlay: false,
    trackSwitchSeq: 0,
    initialLoaded: false,
    lyricsRequestSeq: 0,
    coverRequestSeq: 0,
    lyricsLoadingTimer: null,
    searchQuery: '',
    mediaFilter: 'all',
    sortOrder: 'newest',
  });

  rtRef.current.allSongs = allSongs;
  rtRef.current.visibleSongs = visibleSongs;
  rtRef.current.currentSong = currentSong;
  rtRef.current.settings = settings;
  rtRef.current.isAdmin = isAdmin;
  rtRef.current.playMode = playMode;
  rtRef.current.volume = volume;
  rtRef.current.muted = muted;
  rtRef.current.playbackRate = playbackRate;
  rtRef.current.isPlaying = isPlaying;
  rtRef.current.initialLoaded = initialLoaded;
  rtRef.current.searchQuery = searchQuery;
  rtRef.current.mediaFilter = mediaFilter;
  rtRef.current.sortOrder = sortOrder;

  const tRef = useRef(t);
  tRef.current = t;

  const { updateMediaSessionMetadata, updatePlaybackUIState } = useMediaSession({
    rtRef,
    tRef,
    store,
    setIsPlaying,
    musicPlayingAtom,
  });

  const getActiveMedia = useCallback((songOverride = rtRef.current.currentSong) => {
    return isVideoSong(songOverride) ? videoRef.current : audioRef.current;
  }, []);

  const getActiveDurationSec = useCallback(
    (songOverride = rtRef.current.currentSong) => {
      const media = getActiveMedia(songOverride);
      if (media && Number.isFinite(media.duration) && media.duration > 0) {
        return media.duration;
      }
      const metaDur = Number(songOverride?.duration || 0);
      return metaDur > 0 ? metaDur : 0;
    },
    [getActiveMedia],
  );

  const canAccessMediaFn = useCallback(() => {
    return Boolean(rtRef.current.settings.public_preview || rtRef.current.isAdmin);
  }, []);

  // Seed AMLL persistent configuration & initial UI state once on mount
  useEffect(() => {
    const savedVol = loadSavedVolume();
    const savedMuted = localStorage.getItem(STORAGE_KEYS.muted) === 'true';
    const savedHideLyrics = localStorage.getItem(STORAGE_KEYS.lyricsMode) === 'off';
    const savedTrans = loadSavedBool(STORAGE_KEYS.showTranslation, true);
    const savedRomaji = loadSavedBool(STORAGE_KEYS.showRomaji, false);

    store.set(musicVolumeAtom, savedMuted ? 0 : savedVol / 100);
    store.set(hideLyricViewAtom, savedHideLyrics);
    store.set(enableLyricTranslationLineAtom, savedTrans);
    store.set(enableLyricRomanLineAtom, savedRomaji);
    store.set(showMusicAlbumAtom, true);
    store.set(showRemainingTimeAtom, false);
    store.set(showBottomControlAtom, true);
    store.set(showVolumeControlAtom, true);
    store.set(lyricFontFamilyAtom, PLAYER_FONT_FAMILY);
    store.set(musicCoverAtom, getSafeFallbackCoverUrl());
  }, [store]);

  // Persist AMLL preference toggles back to legacy class_jukebox_* keys
  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.lyricsMode, hideLyricView ? 'off' : 'on');
  }, [hideLyricView]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.showTranslation, String(showTranslation));
  }, [showTranslation]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.showRomaji, String(showRomaji));
  }, [showRomaji]);

  // Keep AMLL Repeat & Shuffle control atoms synced with playMode
  useEffect(() => {
    const mapped = mapPlayModeToAmllControls(playMode);
    store.set(
      repeatModeAtom,
      mapped.repeatMode === 'one'
        ? RepeatMode.One
        : mapped.repeatMode === 'all'
          ? RepeatMode.All
          : RepeatMode.Off,
    );
    store.set(isShuffleActiveAtom, mapped.isShuffleActive);
  }, [playMode, store]);

  // Keep AMLL isLyricPageOpenedAtom active whenever a song is loaded & tab is visible
  useEffect(() => {
    const syncOpenedState = () => {
      const visible = Boolean(rtRef.current.currentSong) && !document.hidden;
      store.set(isLyricPageOpenedAtom, visible);
      if (visible) {
        const media = getActiveMedia();
        if (media) {
          store.set(musicPlayingPositionAtom, Math.round((media.currentTime || 0) * 1000));
        }
      }
    };
    syncOpenedState();
    document.addEventListener('visibilitychange', syncOpenedState);
    return () => document.removeEventListener('visibilitychange', syncOpenedState);
  }, [currentSong, store, getActiveMedia]);

  // Sync song metadata & cover to AMLL atoms (also re-runs on locale change for fallback/dedication)
  useEffect(() => {
    if (!currentSong) {
      store.set(musicIdAtom, '');
      store.set(musicNameAtom, t('player.loadingLibrary'));
      store.set(musicArtistsAtom, []);
      store.set(musicAlbumNameAtom, '');
      store.set(musicQualityTagAtom, null);
      store.set(musicDurationAtom, 0);
      store.set(musicCoverIsVideoAtom, false);
      return;
    }

    store.set(musicIdAtom, String(currentSong.id));
    store.set(musicNameAtom, currentSong.title || t('common.unknownTrack'));
    store.set(musicArtistsAtom, [
      {
        name: currentSong.artist || currentSong.requester || t('player.classLibraryArtist'),
        id: String(currentSong.id),
      },
    ]);
    store.set(musicAlbumNameAtom, buildSongDedicationText(currentSong, t));
    store.set(musicQualityTagAtom, {
      tagIcon: false,
      tagText: formatLabel(currentSong.format),
      isDolbyAtmos: false,
    });
    store.set(musicCoverIsVideoAtom, false);

    const durSec = getActiveDurationSec(currentSong);
    store.set(musicDurationAtom, Math.max(0, Math.round(durSec * 1000)));
  }, [currentSong, locale, store, t, getActiveDurationSec]);

  // Resolve CORS-safe cover art asynchronously
  useEffect(() => {
    const seq = ++rtRef.current.coverRequestSeq;
    const song = rtRef.current.currentSong;
    if (!song) {
      store.set(musicCoverAtom, getSafeFallbackCoverUrl());
      return;
    }
    resolveSafeCoverUrl(song).then((safeUrl) => {
      if (seq === rtRef.current.coverRequestSeq && rtRef.current.currentSong?.id === song.id) {
        store.set(musicCoverAtom, safeUrl);
      }
    });
  }, [currentSong?.id, currentSong?.thumbnail, store]);

  // Sync converted lyrics lines to AMLL atom
  useEffect(() => {
    const amllLines = convertBackendLyricsToAmllLines(currentLyrics);
    store.set(musicLyricLinesAtom, amllLines);
  }, [currentLyrics, store]);

  // Sync document.title
  const brandTitle = useMemo(() => {
    const baseName = localizeClassName(settings.class_name, locale);
    return t('player.brandTitle', { name: baseName });
  }, [settings.class_name, locale, t]);

  useEffect(() => {
    document.title = currentSong ? `${currentSong.title} - ${brandTitle}` : brandTitle;
  }, [currentSong, brandTitle]);

  // 60fps position push into Jotai atom while playing
  useEffect(() => {
    if (!isPlaying || !currentSong) return undefined;
    let rafId = null;

    const tick = () => {
      const media = getActiveMedia();
      if (media && !document.hidden) {
        store.set(musicPlayingPositionAtom, Math.round((media.currentTime || 0) * 1000));
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [isPlaying, currentSong, getActiveMedia, store]);

  // Fetch local cached lyrics for song
  const loadLyricsForSong = useCallback(async (song, { preservePlayback = false } = {}) => {
    const seq = ++rtRef.current.lyricsRequestSeq;
    if (rtRef.current.lyricsLoadingTimer !== null) {
      clearTimeout(rtRef.current.lyricsLoadingTimer);
      rtRef.current.lyricsLoadingTimer = null;
    }

    if (!song) {
      setLyricsLoading(false);
      setCurrentLyrics(null);
      return;
    }

    if (!preservePlayback) {
      rtRef.current.lyricsLoadingTimer = setTimeout(() => {
        rtRef.current.lyricsLoadingTimer = null;
        if (seq === rtRef.current.lyricsRequestSeq && rtRef.current.currentSong?.id === song.id) {
          setLyricsLoading(true);
        }
      }, 150);
    }

    try {
      const doc = await fetchSongLyrics(song.id);
      if (seq !== rtRef.current.lyricsRequestSeq || rtRef.current.currentSong?.id !== song.id) {
        return;
      }
      if (rtRef.current.lyricsLoadingTimer !== null) {
        clearTimeout(rtRef.current.lyricsLoadingTimer);
        rtRef.current.lyricsLoadingTimer = null;
      }
      setLyricsLoading(false);
      setCurrentLyrics(doc);
    } catch {
      if (seq !== rtRef.current.lyricsRequestSeq || rtRef.current.currentSong?.id !== song.id) {
        return;
      }
      if (rtRef.current.lyricsLoadingTimer !== null) {
        clearTimeout(rtRef.current.lyricsLoadingTimer);
        rtRef.current.lyricsLoadingTimer = null;
      }
      setLyricsLoading(false);
      if (!preservePlayback) {
        setCurrentLyrics(null);
      }
    }
  }, []);

  const enterEmptyStage = useCallback(() => {
    rtRef.current.trackSwitchSeq += 1;
    rtRef.current.trackSwitchPendingPlay = false;
    rtRef.current.lyricsRequestSeq += 1;
    if (rtRef.current.lyricsLoadingTimer !== null) {
      clearTimeout(rtRef.current.lyricsLoadingTimer);
      rtRef.current.lyricsLoadingTimer = null;
    }
    stopMediaElement(audioRef.current);
    stopMediaElement(videoRef.current);
    rtRef.current.currentSong = null;
    setCurrentSong(null);
    setLyricsLoading(false);
    setCurrentLyrics(null);
    setIsBuffering(false);
    updatePlaybackUIState(false);
    store.set(musicPlayingPositionAtom, 0);
  }, [store, updatePlaybackUIState]);

  const loadSong = useCallback(
    (song, { autoplay = false, pushHistory = true } = {}) => {
      if (!song) {
        enterEmptyStage();
        return;
      }

      const prevSong = rtRef.current.currentSong;
      if (
        pushHistory &&
        rtRef.current.playMode === 'shuffle' &&
        prevSong &&
        prevSong.id !== song.id
      ) {
        rtRef.current.shuffleHistory.push(prevSong.id);
        if (rtRef.current.shuffleHistory.length > 100) {
          rtRef.current.shuffleHistory.shift();
        }
      }

      rtRef.current.currentSong = song;
      localStorage.setItem(STORAGE_KEYS.lastSongId, String(song.id));

      setCurrentSong(song);
      loadLyricsForSong(song);

      const nextIsVideo = isVideoSong(song);
      const activeMedia = nextIsVideo ? videoRef.current : audioRef.current;
      const inactiveMedia = nextIsVideo ? audioRef.current : videoRef.current;
      const accessible = canAccessMediaFn();
      const expectingPlay = Boolean(autoplay && accessible);
      const switchSeq = ++rtRef.current.trackSwitchSeq;

      rtRef.current.trackSwitchPendingPlay = expectingPlay;
      stopMediaElement(inactiveMedia);

      if (activeMedia) {
        activeMedia.volume = rtRef.current.volume / 100;
        activeMedia.muted = rtRef.current.muted;
        activeMedia.playbackRate = rtRef.current.playbackRate;
      }

      const src = `/api/songs/${song.id}/file`;
      setIsBuffering(false);
      store.set(musicPlayingPositionAtom, 0);

      if (activeMedia) {
        if (accessible) {
          if (activeMedia.getAttribute('src') !== src) {
            activeMedia.src = src;
          }
        } else {
          stopMediaElement(activeMedia);
        }
      }

      updatePlaybackUIState(expectingPlay);
      updateMediaSessionMetadata(song);

      if (expectingPlay && activeMedia) {
        activeMedia.play().catch(() => {
          if (switchSeq === rtRef.current.trackSwitchSeq) {
            rtRef.current.trackSwitchPendingPlay = false;
            updatePlaybackUIState(false);
          }
          showToast(tRef.current('miniPlayer.autoplayBlocked'));
        });
      }
    },
    [
      enterEmptyStage,
      loadLyricsForSong,
      canAccessMediaFn,
      store,
      updatePlaybackUIState,
      updateMediaSessionMetadata,
      showToast,
    ],
  );

  // Transport controls
  const togglePlayPause = useCallback(() => {
    const song = rtRef.current.currentSong;
    if (!song) return;
    if (!canAccessMediaFn()) {
      showToast(tRef.current('player.publicPreviewClosedToast'));
      return;
    }

    const media = getActiveMedia(song);
    if (!media) return;

    if (!media.getAttribute('src')) {
      loadSong(song, { autoplay: true, pushHistory: false });
      return;
    }

    if (media.paused) {
      media.play().catch(() => {
        rtRef.current.trackSwitchPendingPlay = false;
        updatePlaybackUIState(false);
        showToast(tRef.current('player.playbackDeniedToast'));
      });
    } else {
      rtRef.current.trackSwitchPendingPlay = false;
      media.pause();
    }
  }, [canAccessMediaFn, getActiveMedia, loadSong, showToast, updatePlaybackUIState]);

  const playNext = useCallback(
    ({ autoEnded = false } = {}) => {
      const queue = resolvePlaybackList(
        rtRef.current.visibleSongs,
        rtRef.current.allSongs,
        rtRef.current.currentSong?.id,
      );
      const next = pickNextSong(queue, rtRef.current.currentSong?.id, rtRef.current.playMode, {
        autoEnded,
      });
      if (!next) return;

      if (autoEnded && rtRef.current.playMode === 'single') {
        const media = getActiveMedia();
        if (canAccessMediaFn() && media) {
          media.currentTime = 0;
          store.set(musicPlayingPositionAtom, 0);
          media.play().catch(() => {});
        }
        return;
      }

      loadSong(next, { autoplay: true, pushHistory: true });
    },
    [canAccessMediaFn, getActiveMedia, loadSong, store],
  );

  const playPrev = useCallback(() => {
    const queue = resolvePlaybackList(
      rtRef.current.visibleSongs,
      rtRef.current.allSongs,
      rtRef.current.currentSong?.id,
    );
    if (queue.length === 0) return;

    const media = getActiveMedia();
    if (media && media.currentTime > 3 && queue.length > 1) {
      media.currentTime = 0;
      store.set(musicPlayingPositionAtom, 0);
      return;
    }

    const { song, history } = pickPrevSong(
      queue,
      rtRef.current.currentSong?.id,
      rtRef.current.playMode,
      rtRef.current.shuffleHistory,
    );
    rtRef.current.shuffleHistory = history;
    if (song) {
      loadSong(song, { autoplay: true, pushHistory: false });
    }
  }, [getActiveMedia, loadSong, store]);

  const seekToSeconds = useCallback(
    (targetSeconds, { playIfPaused = false } = {}) => {
      const song = rtRef.current.currentSong;
      if (!song || !canAccessMediaFn()) return;
      const media = getActiveMedia(song);
      if (!media || !media.getAttribute('src')) return;
      const dur = getActiveDurationSec(song);
      const clamped =
        dur > 0 ? Math.max(0, Math.min(dur, targetSeconds)) : Math.max(0, targetSeconds);
      media.currentTime = clamped;
      store.set(musicPlayingPositionAtom, Math.round(clamped * 1000));
      if (playIfPaused && media.paused) {
        media.play().catch(() => {});
      }
    },
    [canAccessMediaFn, getActiveDurationSec, getActiveMedia, store],
  );

  const seekBy = useCallback(
    (deltaSeconds) => {
      const media = getActiveMedia();
      if (!media || !getActiveDurationSec()) return;
      seekToSeconds((media.currentTime || 0) + deltaSeconds);
    },
    [getActiveDurationSec, getActiveMedia, seekToSeconds],
  );

  const applyVolumeAndMute = useCallback(
    (volPercent, isMuted) => {
      const clamped = Math.max(0, Math.min(100, Math.round(Number(volPercent))));
      const nextMuted = Boolean(isMuted);
      rtRef.current.volume = clamped;
      rtRef.current.muted = nextMuted;
      setVolume(clamped);
      setMuted(nextMuted);

      const normalized = clamped / 100;
      if (audioRef.current) {
        audioRef.current.volume = normalized;
        audioRef.current.muted = nextMuted;
      }
      if (videoRef.current) {
        videoRef.current.volume = normalized;
        videoRef.current.muted = nextMuted;
      }

      localStorage.setItem(STORAGE_KEYS.volume, String(clamped));
      localStorage.setItem(STORAGE_KEYS.muted, String(nextMuted));
      store.set(musicVolumeAtom, nextMuted ? 0 : normalized);
    },
    [store],
  );

  const toggleMute = useCallback(() => {
    if (rtRef.current.muted || rtRef.current.volume === 0) {
      const restoreVol = rtRef.current.volume === 0 ? 50 : rtRef.current.volume;
      applyVolumeAndMute(restoreVol, false);
    } else {
      applyVolumeAndMute(rtRef.current.volume, true);
    }
  }, [applyVolumeAndMute]);

  const applySpeed = useCallback((rate) => {
    rtRef.current.playbackRate = rate;
    setPlaybackRate(rate);
    if (audioRef.current) audioRef.current.playbackRate = rate;
    if (videoRef.current) videoRef.current.playbackRate = rate;
    localStorage.setItem(STORAGE_KEYS.speed, String(rate));
  }, []);

  const getModeLabelText = useCallback((mode) => {
    if (mode === 'single') return tRef.current('player.modeSingle');
    if (mode === 'shuffle') return tRef.current('player.modeShuffle');
    return tRef.current('player.modeList');
  }, []);

  const applyPlayMode = useCallback(
    (nextMode, { showNotification = true } = {}) => {
      rtRef.current.playMode = nextMode;
      setPlayMode(nextMode);
      localStorage.setItem(STORAGE_KEYS.mode, nextMode);
      if (showNotification) {
        const label = getModeLabelText(nextMode).replace(/\s*\(L\)$/, '') || nextMode;
        showToast(tRef.current('player.playModeToast', { label }));
      }
    },
    [getModeLabelText, showToast],
  );

  const cyclePlayMode = useCallback(() => {
    applyPlayMode(nextPlayMode(rtRef.current.playMode));
  }, [applyPlayMode]);

  const togglePageFullscreen = useCallback(() => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  }, []);

  const requestVideoFullscreen = useCallback(() => {
    const vid = videoRef.current;
    if (!vid) return;
    if (vid.requestFullscreen) {
      vid.requestFullscreen().catch(() => {});
    } else if (typeof vid.webkitEnterFullscreen === 'function') {
      vid.webkitEnterFullscreen();
    }
  }, []);

  const requestVideoPip = useCallback(async () => {
    const vid = videoRef.current;
    if (!vid || !document.pictureInPictureEnabled) return;
    try {
      if (document.pictureInPictureElement === vid) {
        await document.exitPictureInPicture();
      } else {
        await vid.requestPictureInPicture();
      }
    } catch {
      showToast(tRef.current('player.pipUnavailable'));
    }
  }, [showToast]);

  // Ref-backed AMLL callback atom bindings
  const handlersRef = useRef({});
  handlersRef.current = {
    togglePlayPause,
    playPrev,
    playNext,
    seekToSeconds,
    applyVolumeAndMute,
    applyPlayMode,
    setSettingsOpen,
  };

  useEffect(() => {
    store.set(onPlayOrResumeAtom, {
      onEmit: () => handlersRef.current.togglePlayPause(),
    });
    store.set(onRequestPrevSongAtom, {
      onEmit: () => handlersRef.current.playPrev(),
    });
    store.set(onRequestNextSongAtom, {
      onEmit: () => handlersRef.current.playNext({ autoEnded: false }),
    });
    store.set(onSeekPositionAtom, {
      onEmit: (positionMs) => {
        if (Number.isFinite(positionMs)) {
          handlersRef.current.seekToSeconds(positionMs / 1000);
        }
      },
    });
    store.set(onLyricLineClickAtom, {
      onEmit: (evt) => {
        const startMs = evt?.line?.getLine?.()?.startTime;
        if (Number.isFinite(startMs)) {
          handlersRef.current.seekToSeconds(startMs / 1000, { playIfPaused: true });
        }
      },
    });
    store.set(onChangeVolumeAtom, {
      onEmit: (normalizedVol) => {
        if (Number.isFinite(normalizedVol)) {
          const pct = Math.round(Math.max(0, Math.min(1, normalizedVol)) * 100);
          handlersRef.current.applyVolumeAndMute(pct, pct === 0);
        }
      },
    });
    store.set(onCycleRepeatModeAtom, {
      onEmit: () => {
        const next = resolveNextModeFromAmllRepeat(rtRef.current.playMode);
        handlersRef.current.applyPlayMode(next, { showNotification: true });
      },
    });
    store.set(onToggleShuffleAtom, {
      onEmit: () => {
        const next = resolveNextModeFromAmllShuffle(rtRef.current.playMode);
        handlersRef.current.applyPlayMode(next, { showNotification: true });
      },
    });
    store.set(onRequestOpenMenuAtom, {
      onEmit: () => handlersRef.current.setSettingsOpen((v) => !v),
    });
    store.set(onClickAudioQualityTagAtom, {
      onEmit: () => handlersRef.current.setSettingsOpen(true),
    });
  }, [store]);

  // Bind native <audio> & <video> media events
  useEffect(() => {
    const audioEl = audioRef.current;
    const videoEl = videoRef.current;
    if (!audioEl || !videoEl) return undefined;

    const bindElement = (el) => {
      const onPlay = () => {
        if (el !== getActiveMedia()) return;
        rtRef.current.trackSwitchPendingPlay = false;
        updatePlaybackUIState(true);
      };
      const onPlaying = () => {
        if (el !== getActiveMedia()) return;
        rtRef.current.trackSwitchPendingPlay = false;
        setIsBuffering(false);
        updatePlaybackUIState(true);
      };
      const onPause = () => {
        if (el !== getActiveMedia()) return;
        if (rtRef.current.trackSwitchPendingPlay) return;
        updatePlaybackUIState(false);
      };
      const onWaiting = () => {
        if (el !== getActiveMedia()) return;
        setIsBuffering(true);
      };
      const onCanPlay = () => {
        if (el !== getActiveMedia()) return;
        setIsBuffering(false);
      };
      const onLoadedMetadata = () => {
        if (el !== getActiveMedia()) return;
        const dur = getActiveDurationSec();
        if (dur > 0) {
          store.set(musicDurationAtom, Math.round(dur * 1000));
        }
      };
      const onTimeUpdate = () => {
        if (el !== getActiveMedia()) return;
        if (!rtRef.current.isPlaying) {
          store.set(musicPlayingPositionAtom, Math.round((el.currentTime || 0) * 1000));
        }
        if (Number.isFinite(el.duration) && el.duration > 0) {
          store.set(musicDurationAtom, Math.round(el.duration * 1000));
        }
      };
      const onSeeked = () => {
        if (el !== getActiveMedia()) return;
        store.set(musicPlayingPositionAtom, Math.round((el.currentTime || 0) * 1000));
      };
      const onEnded = () => {
        if (el !== getActiveMedia()) return;
        setIsBuffering(false);
        playNext({ autoEnded: true });
      };
      const onError = () => {
        if (el !== getActiveMedia()) return;
        if (!el.getAttribute('src')) return;
        rtRef.current.trackSwitchPendingPlay = false;
        setIsBuffering(false);
        updatePlaybackUIState(false);
        const title =
          rtRef.current.currentSong?.title || tRef.current('player.currentTrackFallback');
        showToast(tRef.current('player.mediaLoadFailed', { title }));
      };

      el.addEventListener('play', onPlay);
      el.addEventListener('playing', onPlaying);
      el.addEventListener('pause', onPause);
      el.addEventListener('waiting', onWaiting);
      el.addEventListener('canplay', onCanPlay);
      el.addEventListener('loadedmetadata', onLoadedMetadata);
      el.addEventListener('timeupdate', onTimeUpdate);
      el.addEventListener('seeked', onSeeked);
      el.addEventListener('ended', onEnded);
      el.addEventListener('error', onError);

      return () => {
        el.removeEventListener('play', onPlay);
        el.removeEventListener('playing', onPlaying);
        el.removeEventListener('pause', onPause);
        el.removeEventListener('waiting', onWaiting);
        el.removeEventListener('canplay', onCanPlay);
        el.removeEventListener('loadedmetadata', onLoadedMetadata);
        el.removeEventListener('timeupdate', onTimeUpdate);
        el.removeEventListener('seeked', onSeeked);
        el.removeEventListener('ended', onEnded);
        el.removeEventListener('error', onError);
      };
    };

    const unbindAudio = bindElement(audioEl);
    const unbindVideo = bindElement(videoEl);
    return () => {
      unbindAudio();
      unbindVideo();
    };
  }, [getActiveDurationSec, getActiveMedia, playNext, showToast, store, updatePlaybackUIState]);

  // Apply initial volume & speed to media elements once mounted
  useEffect(() => {
    applyVolumeAndMute(rtRef.current.volume, rtRef.current.muted);
    applySpeed(rtRef.current.playbackRate);
  }, [applySpeed, applyVolumeAndMute]);

  // Fullscreen listener
  useEffect(() => {
    const syncFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', syncFs);
    return () => document.removeEventListener('fullscreenchange', syncFs);
  }, []);

  useMediaSessionHandlers({
    getActiveMedia,
    togglePlayPause,
    playPrev,
    playNext,
    seekBy,
    seekToSeconds,
  });

  usePlayerShortcuts({
    rtRef,
    shortcutsOpen,
    setShortcutsOpen,
    settingsOpen,
    setSettingsOpen,
    playlistOpen,
    setPlaylistOpen,
    togglePlayPause,
    seekBy,
    playPrev,
    playNext,
    applyVolumeAndMute,
    toggleMute,
    cyclePlayMode,
    togglePageFullscreen,
    setHideLyricView,
  });

  const { handleRefreshLibrary } = usePlayerLibrary({
    rtRef,
    tRef,
    audioRef,
    videoRef,
    enterEmptyStage,
    loadSong,
    loadLyricsForSong,
    showToast,
    updatePlaybackUIState,
    updateMediaSessionMetadata,
    canAccessMediaFn,
    t,
    setAllSongs,
    setCurrentSong,
    setSettings,
    setIsAdmin,
    setInitialLoaded,
    setSseStatus,
    setIsBuffering,
    setIsRefreshing,
  });

  // Track index readout
  const trackIndexText = useMemo(() => {
    if (!currentSong) {
      return `0 / ${allSongs.length}`;
    }
    const queue = resolvePlaybackList(visibleSongs, allSongs, currentSong.id);
    const idx = queue.findIndex((s) => s.id === currentSong.id);
    return idx >= 0 ? `${idx + 1} / ${queue.length}` : `- / ${allSongs.length}`;
  }, [currentSong, visibleSongs, allSongs]);

  // Subtle bottom attribution slot inside AMLL lyrics column
  const lyricsBottomSlot = useMemo(() => {
    const { sourceModeText, offsetText } = buildLyricsAttributionText(currentLyrics, t);
    if (!sourceModeText && !offsetText) return null;
    return (
      <div className="amll-bottom-attribution">
        {sourceModeText && <span>{sourceModeText}</span>}
        {sourceModeText && offsetText && <span aria-hidden="true">·</span>}
        {offsetText && <span>{offsetText}</span>}
      </div>
    );
  }, [currentLyrics, t]);

  const lyricsKind = getLyricsViewKind(currentLyrics, lyricsLoading);
  const coverProps = useMemo(
    () => ({
      className: isVideo ? 'amll-cover-hidden-for-video' : 'amll-cover-interactive',
      onClick: !isVideo ? togglePlayPause : undefined,
      title: !isVideo ? t('player.playPauseHint') : undefined,
    }),
    [isVideo, togglePlayPause, t],
  );

  const controlThumbProps = useMemo(() => ({ style: { display: 'none' } }), []);

  return (
    <div
      className={`amll-player-shell ${isVideo ? 'amll-has-video' : ''} ${hideLyricView ? 'is-lyrics-collapsed' : 'is-lyrics-open'}`}
    >
      <audio id="audio-engine" ref={audioRef} preload="metadata" />

      <TopBar
        brandTitle={brandTitle}
        sseStatus={sseStatus}
        trackIndexText={trackIndexText}
        currentSong={currentSong}
        currentLyrics={currentLyrics}
        showTranslation={showTranslation}
        showRomaji={showRomaji}
        onToggleTranslation={() => setShowTranslation((v) => !v)}
        onToggleRomaji={() => setShowRomaji((v) => !v)}
        playbackRate={playbackRate}
        onChangeSpeed={applySpeed}
        volume={volume}
        muted={muted}
        onToggleMute={toggleMute}
        canAccessMedia={canAccessMedia}
        hasSongs={allSongs.length > 0}
        locale={locale}
        onChangeLocale={setLocale}
        settingsOpen={settingsOpen}
        onToggleSettings={() => setSettingsOpen((v) => !v)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        isFullscreen={isFullscreen}
        onToggleFullscreen={togglePageFullscreen}
        lyricsVisible={Boolean(currentSong && !hideLyricView)}
        onToggleLyrics={() => {
          if (currentSong) setHideLyricView((v) => !v);
        }}
        playlistOpen={playlistOpen}
        onTogglePlaylist={() => setPlaylistOpen((v) => !v)}
        isBuffering={isBuffering}
        t={t}
      />

      {currentSong ? (
        <main className="amll-stage-main">
          <PrebuiltLyricPlayer
            className={`amll-prebuilt-stage ${lyricsKind !== 'synced' ? 'is-non-synced-lyrics' : ''}`}
            coverFrameRef={coverFrameRef}
            coverProps={coverProps}
            controlThumbProps={controlThumbProps}
            bottomLineSlot={lyricsBottomSlot}
            playlistOpened={playlistOpen}
            onPlaylistOpenedChange={setPlaylistOpen}
            playlistControls="player-playlist-drawer"
            playlistButtonLabel={t('player.playlistAria')}
          />

          <LyricsStatusOverlay
            doc={currentLyrics}
            isLoading={lyricsLoading}
            hideLyricView={hideLyricView}
            showTranslation={showTranslation}
            showRomaji={showRomaji}
            t={t}
          />
        </main>
      ) : initialLoaded ? (
        <EmptyStage
          isLoading={isRefreshing}
          onRefresh={handleRefreshLibrary}
          t={t}
        />
      ) : (
        <div className="amll-boot-stage" aria-live="polite">
          <div className="amll-boot-spinner" />
        </div>
      )}

      {/* Persistent MP4 Video Engine */}
      <VideoStageOverlay
        videoRef={videoRef}
        coverFrameRef={coverFrameRef}
        isVideo={isVideo}
        hideLyricView={hideLyricView}
        songId={currentSong?.id}
        onTogglePlay={togglePlayPause}
        onRequestPip={requestVideoPip}
        onRequestVideoFullscreen={requestVideoFullscreen}
        t={t}
      />

      <SettingsPopover
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        playbackRate={playbackRate}
        onChangeSpeed={applySpeed}
        currentSong={currentSong}
        canAccessMedia={canAccessMedia}
        currentLyrics={currentLyrics}
        showTranslation={showTranslation}
        showRomaji={showRomaji}
        onToggleTranslation={() => setShowTranslation((v) => !v)}
        onToggleRomaji={() => setShowRomaji((v) => !v)}
        t={t}
      />

      <PlaylistDrawer
        open={playlistOpen}
        onClose={() => setPlaylistOpen(false)}
        allSongs={allSongs}
        visibleSongs={visibleSongs}
        currentSongId={currentSong?.id}
        isPlaying={isPlaying}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        mediaFilter={mediaFilter}
        onMediaFilterChange={setMediaFilter}
        sortOrder={sortOrder}
        onSortOrderChange={(nextSort) => {
          setSortOrder(nextSort);
          localStorage.setItem(STORAGE_KEYS.sort, nextSort);
        }}
        onClearFilters={() => {
          setSearchQuery('');
          setMediaFilter('all');
        }}
        onSelectSong={(song) => {
          if (rtRef.current.currentSong?.id === song.id) {
            togglePlayPause();
          } else {
            loadSong(song, { autoplay: true, pushHistory: true });
          }
          if (window.innerWidth < 840) {
            setPlaylistOpen(false);
          }
        }}
        t={t}
      />

      <ShortcutsDialog
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
        t={t}
      />

      <ToastHost toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
