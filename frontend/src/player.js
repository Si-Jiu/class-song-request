import '@fontsource/roboto/400.css';
import '@fontsource/roboto/500.css';
import '@fontsource/roboto/700.css';
import 'material-icons/iconfont/filled.css';
import 'material-icons/iconfont/outlined.css';
import 'mdui/mdui.css';
import 'mdui';
import './styles/player.css';
import './styles/lyrics.css';

import { snackbar } from 'mdui/functions/snackbar.js';
import {
  applyI18nToDom,
  getLocale,
  initI18n,
  localizeClassName,
  onLocaleChange,
  setLocale,
  t,
} from './i18n/index.js';
import { createLyricsBackdrop } from './lyrics/lyricsBackdrop.js';
import { createLyricsStage } from './lyrics/lyricsStage.js';
import {
  connectPlayerEvents,
  fetchCompletedSongs,
  fetchPlayerInitialData,
  fetchSongLyrics,
} from './playerApi.js';
import {
  filterAndSortSongs,
  isVideoSong,
  nextPlayMode,
  pickNextSong,
  pickPrevSong,
  removeSongFromList,
  resolvePlaybackList,
  upsertCompletedSong,
} from './playerLogic.js';
import { extractPaletteFromUrl } from './coverColor.js';
import {
  applyRuntimeColorScheme,
  applySeedColor,
  applyThemeMode,
  DEFAULT_SEED_COLOR,
  DYNAMIC_COLOR_VALUE,
  initTheme,
  PLAYER_COLOR_KEY,
} from './theme.js';
import {
  bindCoverFallbacks,
  escapeHtml,
  FALLBACK_COVER,
  formatDuration,
  formatLabel,
} from './utils.js';

const STORAGE_KEYS = {
  volume: 'class_jukebox_player_volume',
  muted: 'class_jukebox_player_muted',
  mode: 'class_jukebox_player_mode',
  speed: 'class_jukebox_player_speed',
  sort: 'class_jukebox_player_sort',
  lastSongId: 'class_jukebox_player_last_song_id',
  lyricsMode: 'class_jukebox_player_lyrics_mode',
};

// Top App Bar & Theme Controls
const appTitleEl = document.getElementById('player-app-title');
const liveDotEl = document.getElementById('player-live-dot');
const liveLabelEl = document.getElementById('player-live-label');
const colorMenuEl = document.getElementById('player-color-menu');
const dynamicSwatchEl = document.getElementById('player-dynamic-swatch');
const themeMenuEl = document.getElementById('player-theme-menu');
const themeBtnEl = document.getElementById('player-theme-btn');
const langMenuEl = document.getElementById('player-lang-menu');
const shortcutsBtnEl = document.getElementById('shortcuts-btn');
const fullscreenBtnEl = document.getElementById('fullscreen-btn');
const fullscreenTooltipEl = document.getElementById('fullscreen-tooltip');
const lyricsToggleBtnEl = document.getElementById('lyrics-toggle-btn');
const lyricsToggleTooltipEl = document.getElementById('lyrics-toggle-tooltip');
const playlistToggleBtnEl = document.getElementById('playlist-toggle-btn');
const lyricsBackdropEl = document.getElementById('lyrics-backdrop');
const lyricsStagePaneEl = document.getElementById('lyrics-stage-pane');

// Playlist Drawer Elements
const playlistDrawerEl = document.getElementById('playlist-drawer');
const playlistCountPillEl = document.getElementById('playlist-count-pill');
const playlistSortMenuEl = document.getElementById('playlist-sort-menu');
const playlistCloseBtnEl = document.getElementById('playlist-close-btn');
const playlistSearchEl = document.getElementById('playlist-search');
const playlistFilterEl = document.getElementById('playlist-filter');
const playlistScrollEl = document.querySelector('.playlist-scroll');
const playlistListEl = document.getElementById('playlist-list');
const playlistEmptyEl = document.getElementById('playlist-empty');
const playlistEmptyTextEl = document.getElementById('playlist-empty-text');
const playlistClearFilterBtnEl = document.getElementById('playlist-clear-filter-btn');

// Stage & Media Elements
const audioEl = document.getElementById('audio-engine');
const videoEl = document.getElementById('video-engine');
const restrictedBannerEl = document.getElementById('preview-restricted-banner');
const stageEmptyEl = document.getElementById('stage-empty');
const stageRefreshBtnEl = document.getElementById('stage-refresh-btn');
const stagePlayerEl = document.getElementById('stage-player');
const stagePlayerPaneEl = stagePlayerEl.querySelector('.stage-player-pane');
const audioArtWrapEl = document.getElementById('audio-art-wrap');
const stageCoverEl = document.getElementById('stage-cover');
const stageFormatBadgeEl = document.getElementById('stage-format-badge');
const videoStageWrapEl = document.getElementById('video-stage-wrap');
const videoPipBtnEl = document.getElementById('video-pip-btn');
const videoFullscreenBtnEl = document.getElementById('video-fullscreen-btn');

const stageTitleEl = document.getElementById('stage-title');
const stageTitleSlotEl = stageTitleEl?.parentElement || null;
const stageMetaRowEl = document.getElementById('stage-meta-row');
const stageDedicationEl = document.getElementById('stage-dedication');
const bufferingWrapEl = document.getElementById('buffering-wrap');

const seekSliderEl = document.getElementById('seek-slider');
const timeCurrentEl = document.getElementById('time-current');
const timeTotalEl = document.getElementById('time-total');

const modeTooltipEl = document.getElementById('mode-tooltip');
const modeBtnEl = document.getElementById('mode-btn');
const prevBtnEl = document.getElementById('prev-btn');
const playTooltipEl = document.getElementById('play-tooltip');
const playFabEl = document.getElementById('play-fab');
const nextBtnEl = document.getElementById('next-btn');
const speedBtnEl = document.getElementById('speed-btn');
const speedMenuEl = document.getElementById('speed-menu');

const muteTooltipEl = document.getElementById('mute-tooltip');
const muteBtnEl = document.getElementById('mute-btn');
const volumeSliderEl = document.getElementById('volume-slider');
const trackIndexLabelEl = document.getElementById('track-index-label');
const downloadBtnEl = document.getElementById('download-btn');

const shortcutsDialogEl = document.getElementById('shortcuts-dialog');
const shortcutsCloseBtnEl = document.getElementById('shortcuts-close-btn');

// Player State
const playerState = {
  allSongs: [],
  visibleSongs: [],
  currentSong: null,
  settings: {
    class_name: t('app.defaultClassName'),
    public_preview: true,
  },
  isAdmin: false,
  sseStatus: 'connecting',
  searchQuery: '',
  mediaFilter: 'all',
  sortOrder: loadSavedSort(),
  playMode: loadSavedMode(),
  volume: loadSavedVolume(),
  muted: localStorage.getItem(STORAGE_KEYS.muted) === 'true',
  playbackRate: loadSavedSpeed(),
  shuffleHistory: [],
  isSeeking: false,
  isPlaying: false,
  trackSwitchPendingPlay: false,
  trackSwitchSeq: 0,
  consecutiveErrors: 0,
  initialLoaded: false,
  lyricsEnabled: loadSavedLyricsMode(),
  lyricsRequestSeq: 0,
  currentLyrics: null,
  colorMode: DYNAMIC_COLOR_VALUE,
  colorExtractSeq: 0,
};

function loadSavedLyricsMode() {
  const saved = localStorage.getItem(STORAGE_KEYS.lyricsMode);
  return saved === 'off' ? false : true;
}

function loadSavedVolume() {
  const raw = Number(localStorage.getItem(STORAGE_KEYS.volume));
  if (Number.isFinite(raw) && raw >= 0 && raw <= 100) {
    return Math.round(raw);
  }
  return 85;
}

function loadSavedMode() {
  const saved = localStorage.getItem(STORAGE_KEYS.mode);
  return ['list', 'single', 'shuffle'].includes(saved) ? saved : 'list';
}

function loadSavedSpeed() {
  const raw = Number(localStorage.getItem(STORAGE_KEYS.speed));
  return [0.75, 1, 1.25, 1.5, 2].includes(raw) ? raw : 1;
}

function loadSavedSort() {
  const saved = localStorage.getItem(STORAGE_KEYS.sort);
  return ['newest', 'oldest', 'title'].includes(saved) ? saved : 'newest';
}

function canAccessMedia() {
  return Boolean(playerState.settings.public_preview || playerState.isAdmin);
}

function getActiveMedia() {
  return isVideoSong(playerState.currentSong) ? videoEl : audioEl;
}

function getActiveDuration() {
  const media = getActiveMedia();
  if (Number.isFinite(media.duration) && media.duration > 0) {
    return media.duration;
  }
  const metaDur = Number(playerState.currentSong?.duration || 0);
  return metaDur > 0 ? metaDur : 0;
}

function stopMediaElement(el) {
  el.pause();
  el.removeAttribute('src');
  el.load();
}

// Locale, Theme & Chrome Initialization
const initialLocale = initI18n();
applyI18nToDom(document);
if (langMenuEl) {
  langMenuEl.value = initialLocale;
  langMenuEl.addEventListener('change', () => {
    if (!langMenuEl.value) return;
    setLocale(langMenuEl.value);
  });
}

const { activeColor, activeMode } = initTheme({
  colorStorageKey: PLAYER_COLOR_KEY,
  defaultColor: DYNAMIC_COLOR_VALUE,
});
playerState.colorMode = activeColor;
colorMenuEl.value = activeColor;
themeMenuEl.value = activeMode;
syncThemeButtonIcon(activeMode);

function getSongCoverUrl(song) {
  return song?.id && song?.thumbnail ? `/api/songs/${song.id}/cover` : '';
}

function updateDynamicSwatch(hex) {
  if (!dynamicSwatchEl) return;
  dynamicSwatchEl.style.background = hex || '';
}

async function syncDynamicCoverColor(song) {
  const seq = ++playerState.colorExtractSeq;
  if (playerState.colorMode !== DYNAMIC_COLOR_VALUE) {
    applyRuntimeColorScheme(playerState.colorMode);
    updateDynamicSwatch('');
    return;
  }

  const coverUrl = getSongCoverUrl(song);
  if (!song || !coverUrl) {
    applyRuntimeColorScheme(DEFAULT_SEED_COLOR);
    updateDynamicSwatch('');
    return;
  }

  const palette = await extractPaletteFromUrl(coverUrl, { fallbackHex: DEFAULT_SEED_COLOR });
  if (
    seq !== playerState.colorExtractSeq ||
    playerState.colorMode !== DYNAMIC_COLOR_VALUE ||
    playerState.currentSong?.id !== song.id
  ) {
    return;
  }
  applyRuntimeColorScheme(palette.seedHex, palette);
  updateDynamicSwatch(palette.isFallback ? '' : palette.seedHex);
}

function syncThemeButtonIcon(mode) {
  if (mode === 'light') {
    themeBtnEl.icon = 'light_mode--outlined';
  } else if (mode === 'dark') {
    themeBtnEl.icon = 'dark_mode--outlined';
  } else {
    themeBtnEl.icon = 'brightness_auto--outlined';
  }
}

colorMenuEl.addEventListener('change', () => {
  if (!colorMenuEl.value) return;
  const chosen = applySeedColor(colorMenuEl.value, { storageKey: PLAYER_COLOR_KEY });
  colorMenuEl.value = chosen;
  playerState.colorMode = chosen;
  syncDynamicCoverColor(playerState.currentSong);
});

themeMenuEl.addEventListener('change', () => {
  if (!themeMenuEl.value) return;
  const mode = applyThemeMode(themeMenuEl.value);
  themeMenuEl.value = mode;
  syncThemeButtonIcon(mode);
});

function syncAppTitleAndBanner() {
  const baseName = localizeClassName(playerState.settings.class_name);
  const headerText = t('player.brandTitle', { name: baseName });
  appTitleEl.textContent = headerText;

  if (playerState.currentSong) {
    document.title = `${playerState.currentSong.title} - ${headerText}`;
  } else {
    document.title = headerText;
  }

  if (!canAccessMedia() && playerState.allSongs.length > 0) {
    restrictedBannerEl.classList.remove('hidden');
  } else {
    restrictedBannerEl.classList.add('hidden');
  }
}

function syncSseBadge(status) {
  playerState.sseStatus = status;
  liveDotEl.classList.remove('connected', 'reconnecting');
  if (status === 'connected') {
    liveDotEl.classList.add('connected');
    liveLabelEl.textContent = t('sse.connected');
  } else if (status === 'reconnecting') {
    liveDotEl.classList.add('reconnecting');
    liveLabelEl.textContent = t('sse.reconnecting');
  } else {
    liveLabelEl.textContent = t('sse.connecting');
  }
}

// Lyrics Backdrop & Stage Initialization
const lyricsBackdrop = createLyricsBackdrop(lyricsBackdropEl);
const lyricsStage = createLyricsStage(lyricsStagePaneEl, {
  onSeek: (targetSeconds) => {
    if (!playerState.currentSong || !canAccessMedia()) return;
    const media = getActiveMedia();
    const dur = getActiveDuration();
    if (!media.getAttribute('src')) return;
    const clamped = dur > 0 ? Math.max(0, Math.min(dur, targetSeconds)) : Math.max(0, targetSeconds);
    media.currentTime = clamped;
    timeCurrentEl.textContent = formatDuration(clamped) || '0:00';
    if (dur > 0) {
      seekSliderEl.value = Math.round((clamped / dur) * 1000);
    }
    lyricsStage.syncNow(clamped);
    if (media.paused) {
      media.play().catch(() => {});
    }
  },
});
lyricsStage.setMediaProvider(() => getActiveMedia());

let drawerModeSeq = 0;

function waitForDrawerClosed(el, timeoutMs = 420) {
  return new Promise((resolve) => {
    let finished = false;
    let timerId = null;
    const done = () => {
      if (finished) return;
      finished = true;
      if (timerId !== null) clearTimeout(timerId);
      el.removeEventListener('closed', done);
      resolve();
    };
    el.addEventListener('closed', done, { once: true });
    timerId = setTimeout(done, timeoutMs);
  });
}

async function setPlaylistDrawerMode({ modal, open }) {
  const seq = ++drawerModeSeq;
  const targetModal = Boolean(modal);
  const targetOpen = Boolean(open);

  if (Boolean(playlistDrawerEl.modal) === targetModal) {
    playlistDrawerEl.open = targetOpen;
    syncDrawerToggleBtn();
    return;
  }

  if (playlistDrawerEl.open) {
    const closedPromise = waitForDrawerClosed(playlistDrawerEl);
    playlistDrawerEl.open = false;
    syncDrawerToggleBtn();
    await closedPromise;
    if (seq !== drawerModeSeq) return;
  }

  playlistDrawerEl.modal = targetModal;
  await playlistDrawerEl.updateComplete;
  if (seq !== drawerModeSeq) return;

  playlistDrawerEl.open = targetOpen;
  syncDrawerToggleBtn();
}

let activePlayerGlideAnim = null;
let activeLyricsFadeAnim = null;
let lyricsTransitionSeq = 0;

function clearLyricsExitingPin() {
  lyricsStagePaneEl.classList.remove('is-lyrics-exiting');
  lyricsStagePaneEl.style.left = '';
  lyricsStagePaneEl.style.top = '';
  lyricsStagePaneEl.style.width = '';
  lyricsStagePaneEl.style.height = '';
}

function applyLyricsLayoutMode(enabled, { syncDrawer = true, animate = false } = {}) {
  const hasSong = Boolean(playerState.currentSong);
  const immersive = hasSong;
  const lyricsOpen = Boolean(enabled && hasSong);
  const isVideo = isVideoSong(playerState.currentSong);
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const prevImmersive = document.body.classList.contains('is-immersive-lyrics');
  const prevLyricsOpen = document.body.classList.contains('is-lyrics-open');
  const shouldAnimate =
    animate && !reducedMotion && hasSong && prevImmersive && lyricsOpen !== prevLyricsOpen;

  let firstPlayerRect = null;
  let firstLyricsRect = null;
  let firstCardRect = null;
  if (shouldAnimate && stagePlayerPaneEl) {
    firstPlayerRect = stagePlayerPaneEl.getBoundingClientRect();
    if (!lyricsOpen) {
      firstLyricsRect = lyricsStagePaneEl.getBoundingClientRect();
      firstCardRect = stagePlayerEl.getBoundingClientRect();
    }
  }

  if (activePlayerGlideAnim) {
    activePlayerGlideAnim.cancel();
    activePlayerGlideAnim = null;
  }
  if (activeLyricsFadeAnim) {
    activeLyricsFadeAnim.cancel();
    activeLyricsFadeAnim = null;
  }
  clearLyricsExitingPin();
  const seq = ++lyricsTransitionSeq;

  document.body.classList.toggle('is-immersive-lyrics', immersive);
  document.body.classList.toggle('is-lyrics-open', lyricsOpen);
  document.body.classList.toggle('is-lyrics-collapsed', immersive && !lyricsOpen);
  document.body.classList.toggle('is-video-mode', Boolean(immersive && isVideo));

  lyricsBackdrop.setActive(immersive);
  lyricsStage.setVisible(lyricsOpen);

  lyricsToggleBtnEl.variant = playerState.lyricsEnabled ? 'tonal' : 'standard';
  lyricsToggleBtnEl.icon = playerState.lyricsEnabled ? 'lyrics' : 'lyrics--outlined';
  lyricsToggleTooltipEl.content = playerState.lyricsEnabled
    ? t('player.lyricsCollapse')
    : t('player.lyricsExpand');

  if (shouldAnimate && firstPlayerRect && stagePlayerPaneEl) {
    const lastPlayerRect = stagePlayerPaneEl.getBoundingClientRect();
    const dx =
      firstPlayerRect.left +
      firstPlayerRect.width / 2 -
      (lastPlayerRect.left + lastPlayerRect.width / 2);
    const dy =
      firstPlayerRect.top +
      firstPlayerRect.height / 2 -
      (lastPlayerRect.top + lastPlayerRect.height / 2);

    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
      activePlayerGlideAnim = stagePlayerPaneEl.animate(
        [
          { transform: `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0)` },
          { transform: 'translate3d(0, 0, 0)' },
        ],
        {
          duration: 520,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        },
      );
      activePlayerGlideAnim.addEventListener(
        'finish',
        () => {
          if (seq === lyricsTransitionSeq) activePlayerGlideAnim = null;
        },
        { once: true },
      );
    }

    const slideOffset = window.innerWidth < 960 ? '0, 24px, 0' : '32px, 0, 0';
    if (!lyricsOpen && firstLyricsRect && firstCardRect && firstLyricsRect.width > 0) {
      lyricsStagePaneEl.style.left = `${(firstLyricsRect.left - firstCardRect.left).toFixed(2)}px`;
      lyricsStagePaneEl.style.top = `${(firstLyricsRect.top - firstCardRect.top).toFixed(2)}px`;
      lyricsStagePaneEl.style.width = `${firstLyricsRect.width.toFixed(2)}px`;
      lyricsStagePaneEl.style.height = `${firstLyricsRect.height.toFixed(2)}px`;
      lyricsStagePaneEl.classList.add('is-lyrics-exiting');

      const exitAnim = lyricsStagePaneEl.animate(
        [
          { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
          { opacity: 0, transform: `translate3d(${slideOffset}) scale(0.97)` },
        ],
        {
          duration: 340,
          easing: 'cubic-bezier(0.4, 0, 1, 1)',
          fill: 'forwards',
        },
      );
      activeLyricsFadeAnim = exitAnim;
      exitAnim.addEventListener(
        'finish',
        () => {
          if (seq !== lyricsTransitionSeq) return;
          clearLyricsExitingPin();
          exitAnim.cancel();
          if (activeLyricsFadeAnim === exitAnim) activeLyricsFadeAnim = null;
        },
        { once: true },
      );
    } else if (lyricsOpen) {
      const enterAnim = lyricsStagePaneEl.animate(
        [
          { opacity: 0, transform: `translate3d(${slideOffset}) scale(0.98)` },
          { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
        ],
        {
          duration: 460,
          delay: 60,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          fill: 'backwards',
        },
      );
      activeLyricsFadeAnim = enterAnim;
      enterAnim.addEventListener(
        'finish',
        () => {
          if (seq === lyricsTransitionSeq && activeLyricsFadeAnim === enterAnim) {
            activeLyricsFadeAnim = null;
          }
        },
        { once: true },
      );
    }
  }

  if (syncDrawer) {
    if (hasSong) {
      setPlaylistDrawerMode({ modal: true, open: false });
    } else {
      setPlaylistDrawerMode({ modal: false, open: window.innerWidth >= 840 });
    }
  }
  fitStageTitleSize();
}

function toggleLyricsMode() {
  playerState.lyricsEnabled = !playerState.lyricsEnabled;
  localStorage.setItem(STORAGE_KEYS.lyricsMode, playerState.lyricsEnabled ? 'on' : 'off');
  applyLyricsLayoutMode(playerState.lyricsEnabled, { syncDrawer: false, animate: true });
}

lyricsToggleBtnEl.addEventListener('click', toggleLyricsMode);

let lyricsLoadingTimer = null;

async function loadLyricsForSong(song, { preservePlayback = false } = {}) {
  const seq = ++playerState.lyricsRequestSeq;
  if (lyricsLoadingTimer !== null) {
    clearTimeout(lyricsLoadingTimer);
    lyricsLoadingTimer = null;
  }

  if (!song) {
    playerState.currentLyrics = null;
    lyricsStage.setLyrics(null);
    return;
  }

  if (!preservePlayback) {
    lyricsStage.setPlaying(false);
    lyricsLoadingTimer = setTimeout(() => {
      lyricsLoadingTimer = null;
      if (seq === playerState.lyricsRequestSeq && playerState.currentSong?.id === song.id) {
        lyricsStage.setLoading(true);
      }
    }, 150);
  }

  try {
    const doc = await fetchSongLyrics(song.id);
    if (seq !== playerState.lyricsRequestSeq || playerState.currentSong?.id !== song.id) {
      return;
    }
    if (lyricsLoadingTimer !== null) {
      clearTimeout(lyricsLoadingTimer);
      lyricsLoadingTimer = null;
    }
    playerState.currentLyrics = doc;
    lyricsStage.setLyrics(doc);
    const activeMedia = getActiveMedia();
    const isActivelyPlaying = Boolean(
      playerState.isPlaying || (activeMedia && !activeMedia.paused && !activeMedia.ended),
    );
    lyricsStage.setPlaying(isActivelyPlaying);
  } catch {
    if (seq !== playerState.lyricsRequestSeq || playerState.currentSong?.id !== song.id) {
      return;
    }
    if (lyricsLoadingTimer !== null) {
      clearTimeout(lyricsLoadingTimer);
      lyricsLoadingTimer = null;
    }
    if (!preservePlayback) {
      playerState.currentLyrics = null;
      lyricsStage.setLyrics(null);
    }
  }
}

// Drawer Setup
function syncDrawerToggleBtn() {
  playlistToggleBtnEl.variant = playlistDrawerEl.open ? 'tonal' : 'standard';
}

applyLyricsLayoutMode(false, { syncDrawer: false });
playlistDrawerEl.modal = true;
playlistDrawerEl.open = false;
syncDrawerToggleBtn();

playlistToggleBtnEl.addEventListener('click', () => {
  playlistDrawerEl.open = !playlistDrawerEl.open;
  syncDrawerToggleBtn();
});

playlistCloseBtnEl.addEventListener('click', () => {
  playlistDrawerEl.open = false;
  syncDrawerToggleBtn();
});

playlistDrawerEl.addEventListener('open', syncDrawerToggleBtn);
playlistDrawerEl.addEventListener('opened', () => {
  syncDrawerToggleBtn();
  scrollActiveTrackIntoView();
});
playlistDrawerEl.addEventListener('close', syncDrawerToggleBtn);
playlistDrawerEl.addEventListener('closed', syncDrawerToggleBtn);

// Mode, Speed, Volume Sync
function getModeMeta(mode) {
  if (mode === 'single') {
    return { icon: 'repeat_one', label: t('player.modeSingle') };
  }
  if (mode === 'shuffle') {
    return { icon: 'shuffle', label: t('player.modeShuffle') };
  }
  return { icon: 'repeat', label: t('player.modeList') };
}

function syncPlayModeUI() {
  const meta = getModeMeta(playerState.playMode);
  modeBtnEl.icon = meta.icon;
  modeTooltipEl.content = meta.label;
}

function setPlayMode(nextMode) {
  playerState.playMode = nextMode;
  localStorage.setItem(STORAGE_KEYS.mode, nextMode);
  syncPlayModeUI();
}

function applySpeed(rate) {
  playerState.playbackRate = rate;
  audioEl.playbackRate = rate;
  videoEl.playbackRate = rate;
  speedBtnEl.textContent = Number.isInteger(rate) ? `${rate}.0x` : `${rate}x`;
  speedMenuEl.value = String(rate);
  localStorage.setItem(STORAGE_KEYS.speed, String(rate));
}

function applyVolumeAndMute(volPercent, isMuted) {
  const clamped = Math.max(0, Math.min(100, Math.round(Number(volPercent))));
  playerState.volume = clamped;
  playerState.muted = Boolean(isMuted);

  const normalized = clamped / 100;
  audioEl.volume = normalized;
  videoEl.volume = normalized;
  audioEl.muted = playerState.muted;
  videoEl.muted = playerState.muted;

  volumeSliderEl.value = clamped;
  localStorage.setItem(STORAGE_KEYS.volume, String(clamped));
  localStorage.setItem(STORAGE_KEYS.muted, String(playerState.muted));

  if (playerState.muted || clamped === 0) {
    muteBtnEl.icon = 'volume_off';
    muteTooltipEl.content = t('player.unmuteTooltip');
  } else if (clamped < 35) {
    muteBtnEl.icon = 'volume_mute';
    muteTooltipEl.content = t('player.muteTooltip');
  } else if (clamped < 70) {
    muteBtnEl.icon = 'volume_down';
    muteTooltipEl.content = t('player.muteTooltip');
  } else {
    muteBtnEl.icon = 'volume_up';
    muteTooltipEl.content = t('player.muteTooltip');
  }
}

// Playlist Rendering
function syncPlaylistActiveHighlight() {
  const activeId = playerState.currentSong?.id;
  playlistListEl.querySelectorAll('mdui-list-item[data-song-id]').forEach((item) => {
    const id = Number(item.dataset.songId);
    const isActive = id === activeId;
    item.active = isActive;
    const overlay = item.querySelector('.track-playing-overlay');
    const eq = item.querySelector('.eq-bars');
    if (overlay) {
      overlay.classList.toggle('hidden', !isActive);
    }
    if (eq) {
      eq.classList.toggle('is-paused', !isActive || !playerState.isPlaying);
    }
  });
}

function scrollActiveTrackIntoView() {
  if (!playlistDrawerEl.open || !playlistScrollEl) return;
  const activeId = playerState.currentSong?.id;
  if (!activeId) return;
  const activeEl = playlistListEl.querySelector(`mdui-list-item[data-song-id="${activeId}"]`);
  if (!activeEl) return;

  const containerRect = playlistScrollEl.getBoundingClientRect();
  const itemRect = activeEl.getBoundingClientRect();
  if (itemRect.top >= containerRect.top && itemRect.bottom <= containerRect.bottom) {
    return;
  }
  const offsetTop = itemRect.top - containerRect.top + playlistScrollEl.scrollTop;
  const targetTop = Math.max(0, offsetTop - (playlistScrollEl.clientHeight - itemRect.height) / 2);
  playlistScrollEl.scrollTo({ top: targetTop, behavior: 'smooth' });
}

function updateTrackIndexLabel() {
  if (!playerState.currentSong) {
    trackIndexLabelEl.textContent = `0 / ${playerState.allSongs.length}`;
    return;
  }
  const queue = resolvePlaybackList(
    playerState.visibleSongs,
    playerState.allSongs,
    playerState.currentSong.id,
  );
  const idx = queue.findIndex((s) => s.id === playerState.currentSong.id);
  if (idx >= 0) {
    trackIndexLabelEl.textContent = `${idx + 1} / ${queue.length}`;
  } else {
    trackIndexLabelEl.textContent = `- / ${playerState.allSongs.length}`;
  }
}

function renderPlaylist() {
  playerState.visibleSongs = filterAndSortSongs(playerState.allSongs, {
    query: playerState.searchQuery,
    mediaFilter: playerState.mediaFilter,
    sortOrder: playerState.sortOrder,
  });

  const totalCount = playerState.allSongs.length;
  const visibleCount = playerState.visibleSongs.length;
  playlistCountPillEl.textContent =
    visibleCount === totalCount
      ? t('player.playlistCountSingle', { total: totalCount })
      : t('player.playlistCountFiltered', { visible: visibleCount, total: totalCount });

  if (visibleCount === 0) {
    playlistListEl.innerHTML = '';
    playlistEmptyEl.classList.remove('hidden');
    const hasFilters = Boolean(playerState.searchQuery.trim() || playerState.mediaFilter !== 'all');
    playlistEmptyTextEl.textContent = hasFilters
      ? t('player.playlistEmptyFiltered')
      : t('player.playlistEmptyLibrary');
    playlistClearFilterBtnEl.classList.toggle('hidden', !hasFilters);
    updateTrackIndexLabel();
    return;
  }

  playlistEmptyEl.classList.add('hidden');
  const activeId = playerState.currentSong?.id;

  playlistListEl.innerHTML = playerState.visibleSongs
    .map((song) => {
      const isActive = song.id === activeId;
      const thumb = escapeHtml(song.thumbnail || FALLBACK_COVER);
      const dur = formatDuration(song.duration) || '--:--';
      const subParts = [song.artist, t('common.requestedBy', { requester: song.requester })].filter(Boolean);
      const fmt = formatLabel(song.format);

      return `
        <mdui-list-item rounded ${isActive ? 'active' : ''} data-song-id="${song.id}">
          <div slot="custom" class="track-row">
            <div class="track-thumb-wrap">
              <img
                class="track-thumb"
                src="${thumb}"
                alt="${escapeHtml(t('common.coverAlt'))}"
                loading="lazy"
                referrerpolicy="no-referrer"
                data-cover-img
              />
              <div class="track-playing-overlay ${isActive ? '' : 'hidden'}">
                <div class="eq-bars ${isActive && playerState.isPlaying ? '' : 'is-paused'}">
                  <span></span><span></span><span></span>
                </div>
              </div>
            </div>

            <div class="track-info">
              <div class="track-title">${escapeHtml(song.title)}</div>
              <div class="track-sub">${escapeHtml(subParts.join(' · '))}</div>
            </div>

            <div class="track-trailing">
              <span class="track-format-chip">${escapeHtml(fmt)}</span>
              <span class="track-duration">${escapeHtml(dur)}</span>
            </div>
          </div>
        </mdui-list-item>
      `;
    })
    .join('');

  bindCoverFallbacks(playlistListEl);
  updateTrackIndexLabel();
}

playlistListEl.addEventListener('click', (event) => {
  const item = event.target.closest('mdui-list-item[data-song-id]');
  if (!item) return;
  const songId = Number(item.dataset.songId);
  const song = playerState.allSongs.find((s) => s.id === songId);
  if (!song) return;

  if (playerState.currentSong?.id === song.id) {
    togglePlayPause();
  } else {
    loadSong(song, { autoplay: true, pushHistory: true });
  }

  if (window.innerWidth < 840) {
    playlistDrawerEl.open = false;
    syncDrawerToggleBtn();
  }
});

let titleFitRaf = null;

function fitStageTitleSize() {
  if (!stageTitleEl || stageTitleEl.clientWidth <= 0) return;
  stageTitleEl.classList.add('is-single-line');
  const lineHeight = parseFloat(getComputedStyle(stageTitleEl).lineHeight) || 36;
  const rect = stageTitleEl.getBoundingClientRect();
  const fitsSingleLine =
    rect.height <= lineHeight * 1.35 &&
    stageTitleEl.scrollWidth <= stageTitleEl.clientWidth + 1;
  if (!fitsSingleLine) {
    stageTitleEl.classList.remove('is-single-line');
  }
}

function scheduleTitleFit() {
  if (titleFitRaf !== null) return;
  titleFitRaf = requestAnimationFrame(() => {
    titleFitRaf = null;
    fitStageTitleSize();
  });
}

if (stageTitleSlotEl && typeof ResizeObserver !== 'undefined') {
  const titleResizeObserver = new ResizeObserver(() => {
    scheduleTitleFit();
  });
  titleResizeObserver.observe(stageTitleSlotEl);
}

document.fonts?.ready?.then(() => {
  scheduleTitleFit();
});

// Stage Rendering & Song Loading
function renderStageMetadata(song) {
  const titleText = song.title || t('common.unknownTrack');
  stageTitleEl.textContent = titleText;
  stageTitleEl.title = titleText;

  stageMetaRowEl.innerHTML = song.artist
    ? `<span class="stage-artist-text" title="${escapeHtml(song.artist)}">${escapeHtml(song.artist)}</span>`
    : '';

  const escapedRequester = `<strong>${escapeHtml(song.requester)}</strong>`;
  const dedicationParts = [t('common.requestedBy', { requester: escapedRequester })];
  const dedicationTitleParts = [t('common.requestedBy', { requester: song.requester })];
  if (song.message) {
    dedicationParts.push(`<span>“${escapeHtml(song.message)}”</span>`);
    dedicationTitleParts.push(`“${song.message}”`);
  }
  stageDedicationEl.innerHTML = `
    <mdui-icon name="volunteer_activism--outlined"></mdui-icon>
    <span class="stage-dedication-text">${dedicationParts.join(' · ')}</span>
  `;
  stageDedicationEl.title = dedicationTitleParts.join(' · ');
  stageDedicationEl.classList.remove('hidden');

  stageFormatBadgeEl.textContent = formatLabel(song.format);
  const proxyCover = getSongCoverUrl(song);
  const rawThumb = (song.thumbnail || '').trim();
  let triedRawThumb = false;
  stageCoverEl.onerror = () => {
    if (!triedRawThumb && rawThumb && stageCoverEl.src !== rawThumb) {
      triedRawThumb = true;
      stageCoverEl.src = rawThumb;
      return;
    }
    if (stageCoverEl.src !== FALLBACK_COVER) {
      stageCoverEl.src = FALLBACK_COVER;
    }
  };
  stageCoverEl.src = proxyCover || rawThumb || FALLBACK_COVER;
  fitStageTitleSize();
}

function updatePlaybackUIState(playing) {
  playerState.isPlaying = Boolean(playing);
  playFabEl.icon = playing ? 'pause' : 'play_arrow';
  playTooltipEl.content = playing ? t('player.pauseTooltip') : t('player.playTooltip');
  audioArtWrapEl.classList.toggle('is-playing', playing);
  lyricsBackdrop.setPlaying(playing);
  lyricsStage.setPlaying(playing);
  syncPlaylistActiveHighlight();
  updateMediaSessionPlaybackState(playing);
}

function setBuffering(isBuffering) {
  const active = Boolean(isBuffering);
  bufferingWrapEl.classList.toggle('is-buffering', active);
  bufferingWrapEl.setAttribute('aria-hidden', String(!active));
}

function enterEmptyStage() {
  playerState.trackSwitchSeq += 1;
  playerState.trackSwitchPendingPlay = false;
  stopMediaElement(audioEl);
  stopMediaElement(videoEl);
  playerState.currentSong = null;
  setBuffering(false);
  updatePlaybackUIState(false);
  stagePlayerEl.classList.add('hidden');
  stageEmptyEl.classList.remove('hidden');
  playerState.lyricsRequestSeq += 1;
  playerState.currentLyrics = null;
  lyricsStage.setLyrics(null);
  lyricsBackdrop.setCover('');
  syncDynamicCoverColor(null);
  applyLyricsLayoutMode(false, { syncDrawer: true });
  seekSliderEl.value = 0;
  seekSliderEl.disabled = true;
  timeCurrentEl.textContent = '0:00';
  timeTotalEl.textContent = '0:00';
  downloadBtnEl.disabled = true;
  downloadBtnEl.removeAttribute('href');
  syncAppTitleAndBanner();
  updateTrackIndexLabel();
}

function loadSong(song, { autoplay = false, pushHistory = true } = {}) {
  if (!song) {
    enterEmptyStage();
    return;
  }

  if (
    pushHistory &&
    playerState.playMode === 'shuffle' &&
    playerState.currentSong &&
    playerState.currentSong.id !== song.id
  ) {
    playerState.shuffleHistory.push(playerState.currentSong.id);
    if (playerState.shuffleHistory.length > 100) {
      playerState.shuffleHistory.shift();
    }
  }

  const hadSong = Boolean(playerState.currentSong);
  playerState.currentSong = song;
  playerState.consecutiveErrors = 0;
  localStorage.setItem(STORAGE_KEYS.lastSongId, String(song.id));

  stageEmptyEl.classList.add('hidden');
  stagePlayerEl.classList.remove('hidden');
  renderStageMetadata(song);
  lyricsBackdrop.setCover(getSongCoverUrl(song), song.thumbnail || FALLBACK_COVER);
  syncDynamicCoverColor(song);
  applyLyricsLayoutMode(playerState.lyricsEnabled, { syncDrawer: !hadSong });
  loadLyricsForSong(song);

  const isVideo = isVideoSong(song);
  audioArtWrapEl.classList.toggle('hidden', isVideo);
  videoStageWrapEl.classList.toggle('hidden', !isVideo);

  const activeMedia = isVideo ? videoEl : audioEl;
  const inactiveMedia = isVideo ? audioEl : videoEl;
  const accessible = canAccessMedia();
  const expectingPlay = Boolean(autoplay && accessible);
  const switchSeq = ++playerState.trackSwitchSeq;

  playerState.trackSwitchPendingPlay = expectingPlay;
  stopMediaElement(inactiveMedia);

  activeMedia.volume = playerState.volume / 100;
  activeMedia.muted = playerState.muted;
  activeMedia.playbackRate = playerState.playbackRate;

  const src = `/api/songs/${song.id}/file`;

  setBuffering(false);
  seekSliderEl.value = 0;
  timeCurrentEl.textContent = '0:00';
  timeTotalEl.textContent = formatDuration(song.duration) || '0:00';

  if (accessible) {
    seekSliderEl.disabled = false;
    downloadBtnEl.disabled = false;
    downloadBtnEl.href = `${src}?download=1`;
    if (activeMedia.getAttribute('src') !== src) {
      activeMedia.src = src;
    }
  } else {
    stopMediaElement(activeMedia);
    seekSliderEl.disabled = true;
    downloadBtnEl.disabled = true;
    downloadBtnEl.removeAttribute('href');
  }

  updatePlaybackUIState(expectingPlay);
  syncAppTitleAndBanner();
  updateTrackIndexLabel();
  scrollActiveTrackIntoView();
  updateMediaSessionMetadata(song);

  if (expectingPlay) {
    activeMedia.play().catch(() => {
      if (switchSeq === playerState.trackSwitchSeq) {
        playerState.trackSwitchPendingPlay = false;
        updatePlaybackUIState(false);
      }
      snackbar({ message: t('miniPlayer.autoplayBlocked'), placement: 'top' });
    });
  }
}

// Transport Controls
function togglePlayPause() {
  if (!playerState.currentSong) return;
  if (!canAccessMedia()) {
    snackbar({ message: t('player.publicPreviewClosedToast'), placement: 'top' });
    return;
  }

  const media = getActiveMedia();
  if (!media.getAttribute('src')) {
    loadSong(playerState.currentSong, { autoplay: true, pushHistory: false });
    return;
  }

  if (media.paused) {
    media.play().catch(() => {
      playerState.trackSwitchPendingPlay = false;
      updatePlaybackUIState(false);
      snackbar({ message: t('player.playbackDeniedToast'), placement: 'top' });
    });
  } else {
    playerState.trackSwitchPendingPlay = false;
    media.pause();
  }
}

function playNext({ autoEnded = false } = {}) {
  const queue = resolvePlaybackList(
    playerState.visibleSongs,
    playerState.allSongs,
    playerState.currentSong?.id,
  );
  const nextSong = pickNextSong(queue, playerState.currentSong?.id, playerState.playMode, {
    autoEnded,
  });
  if (!nextSong) return;

  if (autoEnded && playerState.playMode === 'single') {
    const media = getActiveMedia();
    if (canAccessMedia()) {
      media.currentTime = 0;
      media.play().catch(() => {});
    }
    return;
  }

  loadSong(nextSong, { autoplay: true, pushHistory: true });
}

function playPrev() {
  const queue = resolvePlaybackList(
    playerState.visibleSongs,
    playerState.allSongs,
    playerState.currentSong?.id,
  );
  if (queue.length === 0) return;

  const media = getActiveMedia();
  if (media.currentTime > 3 && queue.length > 1) {
    media.currentTime = 0;
    return;
  }

  const { song, history } = pickPrevSong(
    queue,
    playerState.currentSong?.id,
    playerState.playMode,
    playerState.shuffleHistory,
  );
  playerState.shuffleHistory = history;
  if (song) {
    loadSong(song, { autoplay: true, pushHistory: false });
  }
}

function seekBy(deltaSeconds) {
  if (!playerState.currentSong || !canAccessMedia()) return;
  const media = getActiveMedia();
  const dur = getActiveDuration();
  if (!dur) return;
  const target = Math.max(0, Math.min(dur, (media.currentTime || 0) + deltaSeconds));
  media.currentTime = target;
  timeCurrentEl.textContent = formatDuration(target) || '0:00';
  seekSliderEl.value = Math.round((target / dur) * 1000);
  lyricsStage.syncNow(target);
}

// Bind Media Engine Events (Audio & Video)
function bindMediaEvents(el) {
  el.addEventListener('play', (event) => {
    if (event.currentTarget !== getActiveMedia()) return;
    playerState.trackSwitchPendingPlay = false;
    updatePlaybackUIState(true);
  });

  el.addEventListener('playing', (event) => {
    if (event.currentTarget !== getActiveMedia()) return;
    playerState.trackSwitchPendingPlay = false;
    playerState.consecutiveErrors = 0;
    setBuffering(false);
    updatePlaybackUIState(true);
  });

  el.addEventListener('pause', (event) => {
    if (event.currentTarget !== getActiveMedia()) return;
    if (playerState.trackSwitchPendingPlay) return;
    updatePlaybackUIState(false);
  });

  el.addEventListener('waiting', (event) => {
    if (event.currentTarget !== getActiveMedia()) return;
    setBuffering(true);
  });

  el.addEventListener('canplay', (event) => {
    if (event.currentTarget !== getActiveMedia()) return;
    setBuffering(false);
  });

  el.addEventListener('loadedmetadata', (event) => {
    if (event.currentTarget !== getActiveMedia()) return;
    const dur = getActiveDuration();
    if (dur > 0) {
      timeTotalEl.textContent = formatDuration(dur) || '0:00';
    }
  });

  el.addEventListener('timeupdate', (event) => {
    if (event.currentTarget !== getActiveMedia()) return;
    const cur = el.currentTime || 0;
    const dur = getActiveDuration();
    if (!playerState.isSeeking) {
      timeCurrentEl.textContent = formatDuration(cur) || '0:00';
      if (dur > 0) {
        seekSliderEl.value = Math.round((cur / dur) * 1000);
      }
    }
    if (dur > 0) {
      timeTotalEl.textContent = formatDuration(dur) || '0:00';
    }
  });

  el.addEventListener('seeked', (event) => {
    if (event.currentTarget !== getActiveMedia()) return;
    lyricsStage.syncNow(el.currentTime || 0);
  });

  el.addEventListener('ended', (event) => {
    if (event.currentTarget !== getActiveMedia()) return;
    setBuffering(false);
    playNext({ autoEnded: true });
  });

  el.addEventListener('error', (event) => {
    if (event.currentTarget !== getActiveMedia()) return;
    if (!el.getAttribute('src')) return;
    playerState.trackSwitchPendingPlay = false;
    setBuffering(false);
    updatePlaybackUIState(false);
    playerState.consecutiveErrors += 1;
    const title = playerState.currentSong?.title || t('player.currentTrackFallback');
    snackbar({
      message: t('player.mediaLoadFailed', { title }),
      placement: 'top',
    });
  });
}

bindMediaEvents(audioEl);
bindMediaEvents(videoEl);

// Seek Slider Interactions
seekSliderEl.labelFormatter = (value) => {
  const dur = getActiveDuration();
  if (!dur) return '0:00';
  return formatDuration((Number(value || 0) / 1000) * dur) || '0:00';
};

seekSliderEl.addEventListener('pointerdown', () => {
  playerState.isSeeking = true;
});

seekSliderEl.addEventListener('touchstart', () => {
  playerState.isSeeking = true;
});

seekSliderEl.addEventListener('input', () => {
  playerState.isSeeking = true;
  const dur = getActiveDuration();
  if (dur > 0) {
    const previewSec = (Number(seekSliderEl.value || 0) / 1000) * dur;
    timeCurrentEl.textContent = formatDuration(previewSec) || '0:00';
  }
});

seekSliderEl.addEventListener('change', () => {
  const media = getActiveMedia();
  const dur = getActiveDuration();
  if (dur > 0 && media.getAttribute('src')) {
    const targetSec = (Number(seekSliderEl.value || 0) / 1000) * dur;
    media.currentTime = targetSec;
    timeCurrentEl.textContent = formatDuration(targetSec) || '0:00';
    lyricsStage.syncNow(targetSec);
  }
  playerState.isSeeking = false;
});

window.addEventListener('pointerup', () => {
  if (playerState.isSeeking) {
    playerState.isSeeking = false;
  }
});

window.addEventListener('pointercancel', () => {
  if (playerState.isSeeking) {
    playerState.isSeeking = false;
  }
});

// Volume Slider Interactions
volumeSliderEl.labelFormatter = (value) => `${Math.round(Number(value || 0))}%`;

volumeSliderEl.addEventListener('input', () => {
  const vol = Number(volumeSliderEl.value ?? 85);
  applyVolumeAndMute(vol, vol === 0 ? true : false);
});

volumeSliderEl.addEventListener('change', () => {
  const vol = Number(volumeSliderEl.value ?? 85);
  applyVolumeAndMute(vol, vol === 0 ? true : false);
});

muteBtnEl.addEventListener('click', () => {
  if (playerState.muted || playerState.volume === 0) {
    const restoreVol = playerState.volume === 0 ? 50 : playerState.volume;
    applyVolumeAndMute(restoreVol, false);
  } else {
    applyVolumeAndMute(playerState.volume, true);
  }
});

// Transport & Utility Button Listeners
playFabEl.addEventListener('click', togglePlayPause);
prevBtnEl.addEventListener('click', playPrev);
nextBtnEl.addEventListener('click', () => playNext({ autoEnded: false }));

modeBtnEl.addEventListener('click', () => {
  const next = nextPlayMode(playerState.playMode);
  setPlayMode(next);
  const label = getModeMeta(next).label.replace(/\s*\(L\)$/, '') || next;
  snackbar({ message: t('player.playModeToast', { label }), placement: 'top' });
});

speedMenuEl.addEventListener('change', () => {
  const rate = Number(speedMenuEl.value);
  if (Number.isFinite(rate) && rate > 0) {
    applySpeed(rate);
  }
});

// Playlist Search / Filter / Sort Listeners
playlistSortMenuEl.value = playerState.sortOrder;

playlistSearchEl.addEventListener('input', () => {
  playerState.searchQuery = playlistSearchEl.value || '';
  renderPlaylist();
});

playlistFilterEl.addEventListener('change', () => {
  if (!playlistFilterEl.value) {
    playlistFilterEl.value = playerState.mediaFilter;
    return;
  }
  playerState.mediaFilter = playlistFilterEl.value;
  renderPlaylist();
});

playlistSortMenuEl.addEventListener('change', () => {
  if (!playlistSortMenuEl.value) return;
  playerState.sortOrder = playlistSortMenuEl.value;
  localStorage.setItem(STORAGE_KEYS.sort, playerState.sortOrder);
  renderPlaylist();
});

playlistClearFilterBtnEl.addEventListener('click', () => {
  playerState.searchQuery = '';
  playerState.mediaFilter = 'all';
  playlistSearchEl.value = '';
  playlistFilterEl.value = 'all';
  renderPlaylist();
});

// Fullscreen, Video PiP, Shortcuts Dialog
function togglePageFullscreen() {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen?.().catch(() => {});
  } else {
    document.exitFullscreen?.().catch(() => {});
  }
}

function syncFullscreenTooltip() {
  const isFs = Boolean(document.fullscreenElement);
  fullscreenBtnEl.icon = isFs ? 'fullscreen_exit' : 'fullscreen';
  fullscreenTooltipEl.content = isFs ? t('player.fullscreenExit') : t('player.fullscreenEnter');
}

fullscreenBtnEl.addEventListener('click', togglePageFullscreen);
document.addEventListener('fullscreenchange', syncFullscreenTooltip);
syncFullscreenTooltip();

videoFullscreenBtnEl.addEventListener('click', () => {
  if (videoEl.requestFullscreen) {
    videoEl.requestFullscreen().catch(() => {});
  } else if (typeof videoEl.webkitEnterFullscreen === 'function') {
    videoEl.webkitEnterFullscreen();
  }
});

if (!document.pictureInPictureEnabled) {
  videoPipBtnEl.classList.add('hidden');
} else {
  videoPipBtnEl.addEventListener('click', async () => {
    try {
      if (document.pictureInPictureElement === videoEl) {
        await document.exitPictureInPicture();
      } else {
        await videoEl.requestPictureInPicture();
      }
    } catch {
      snackbar({ message: t('player.pipUnavailable'), placement: 'top' });
    }
  });
}

shortcutsBtnEl.addEventListener('click', () => {
  shortcutsDialogEl.open = true;
});

shortcutsCloseBtnEl.addEventListener('click', () => {
  shortcutsDialogEl.open = false;
});

// Media Session API
function updateMediaSessionMetadata(song) {
  if (!('mediaSession' in navigator) || !song) return;
  try {
    const artwork = song.thumbnail ? [{ src: song.thumbnail }] : [];
    navigator.mediaSession.metadata = new MediaMetadata({
      title: song.title || t('common.unknownTrack'),
      artist: song.artist || song.requester || t('player.classLibraryArtist'),
      album: localizeClassName(playerState.settings.class_name),
      artwork,
    });
  } catch {
    // ignore unsupported artwork/metadata errors
  }
}

function updateMediaSessionPlaybackState(playing) {
  if (!('mediaSession' in navigator)) return;
  try {
    navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
  } catch {
    // ignore
  }
}

if ('mediaSession' in navigator) {
  const safeSetAction = (action, handler) => {
    try {
      navigator.mediaSession.setActionHandler(action, handler);
    } catch {
      // ignore unsupported actions
    }
  };
  safeSetAction('play', () => {
    if (getActiveMedia().paused) togglePlayPause();
  });
  safeSetAction('pause', () => {
    if (!getActiveMedia().paused) togglePlayPause();
  });
  safeSetAction('previoustrack', playPrev);
  safeSetAction('nexttrack', () => playNext({ autoEnded: false }));
  safeSetAction('seekbackward', (details) => seekBy(-(details?.seekOffset || 5)));
  safeSetAction('seekforward', (details) => seekBy(details?.seekOffset || 5));
  safeSetAction('seekto', (details) => {
    if (typeof details?.seekTime === 'number' && canAccessMedia()) {
      getActiveMedia().currentTime = details.seekTime;
    }
  });
}

// Keyboard Shortcuts
function isEditableEvent(event) {
  const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target];
  return path.some((node) => {
    if (!node || !(node instanceof HTMLElement)) return false;
    const tag = node.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'MDUI-TEXT-FIELD') {
      return true;
    }
    return node.isContentEditable;
  });
}

document.addEventListener('keydown', (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey) return;

  if (shortcutsDialogEl.open) {
    if (event.key === 'Escape') {
      shortcutsDialogEl.open = false;
    }
    return;
  }

  if (isEditableEvent(event)) return;

  const key = event.key.toLowerCase();
  if (event.code === 'Space' || key === 'k') {
    event.preventDefault();
    togglePlayPause();
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault();
    seekBy(-5);
  } else if (event.key === 'ArrowRight') {
    event.preventDefault();
    seekBy(5);
  } else if (key === 'p') {
    event.preventDefault();
    playPrev();
  } else if (key === 'n') {
    event.preventDefault();
    playNext({ autoEnded: false });
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    applyVolumeAndMute(playerState.volume + 5, false);
  } else if (event.key === 'ArrowDown') {
    event.preventDefault();
    applyVolumeAndMute(playerState.volume - 5, playerState.volume - 5 <= 0);
  } else if (key === 'm') {
    event.preventDefault();
    muteBtnEl.click();
  } else if (key === 'l') {
    event.preventDefault();
    modeBtnEl.click();
  } else if (key === 'f') {
    event.preventDefault();
    togglePageFullscreen();
  } else if (key === 'g') {
    event.preventDefault();
    toggleLyricsMode();
  } else if (key === 'q') {
    event.preventDefault();
    playlistDrawerEl.open = !playlistDrawerEl.open;
    syncDrawerToggleBtn();
  }
});

// Data Sync & SSE Handlers
function applyInitialLibrary(songs, { preserveActive = false } = {}) {
  playerState.allSongs = filterAndSortSongs(songs, { sortOrder: 'newest' });
  renderPlaylist();

  if (playerState.allSongs.length === 0) {
    enterEmptyStage();
    return;
  }

  if (preserveActive && playerState.currentSong) {
    const stillHere = playerState.allSongs.find((s) => s.id === playerState.currentSong.id);
    if (stillHere) {
      playerState.currentSong = stillHere;
      renderStageMetadata(stillHere);
      syncAppTitleAndBanner();
      updateTrackIndexLabel();
      return;
    }
  }

  const savedId = Number(localStorage.getItem(STORAGE_KEYS.lastSongId));
  const initialSong =
    playerState.allSongs.find((s) => s.id === savedId) || playerState.allSongs[0];
  loadSong(initialSong, { autoplay: false, pushHistory: false });
}

function handleSongEvent(incomingSong) {
  const { songs, isNewlyAdded, removed } = upsertCompletedSong(
    playerState.allSongs,
    incomingSong,
  );
  playerState.allSongs = songs;
  renderPlaylist();

  if (isNewlyAdded && playerState.initialLoaded) {
    snackbar({ message: t('player.newSongToast', { title: incomingSong.title }), placement: 'top' });
  }

  if (playerState.allSongs.length === 0) {
    enterEmptyStage();
    return;
  }

  if (!playerState.currentSong) {
    loadSong(playerState.allSongs[0], { autoplay: false, pushHistory: false });
    return;
  }

  if (removed && playerState.currentSong.id === incomingSong.id) {
    const wasPlaying = playerState.isPlaying;
    const queue = resolvePlaybackList(playerState.visibleSongs, playerState.allSongs, null);
    const nextSong = queue[0] || playerState.allSongs[0];
    loadSong(nextSong, { autoplay: wasPlaying, pushHistory: false });
    return;
  }

  if (
    incomingSong.status === 'completed' &&
    playerState.currentSong.id === incomingSong.id
  ) {
    const thumbChanged = playerState.currentSong.thumbnail !== incomingSong.thumbnail;
    playerState.currentSong = incomingSong;
    renderStageMetadata(incomingSong);
    if (thumbChanged) {
      lyricsBackdrop.setCover(getSongCoverUrl(incomingSong), incomingSong.thumbnail || FALLBACK_COVER);
      syncDynamicCoverColor(incomingSong);
    }
    syncAppTitleAndBanner();
    updateTrackIndexLabel();
    updateMediaSessionMetadata(incomingSong);
  }
}

function handleSongDeleted(songId) {
  const id = Number(songId);
  const wasCurrent = playerState.currentSong?.id === id;
  const wasPlaying = playerState.isPlaying;

  playerState.allSongs = removeSongFromList(playerState.allSongs, id);
  playerState.shuffleHistory = playerState.shuffleHistory.filter((itemId) => itemId !== id);
  renderPlaylist();

  if (playerState.allSongs.length === 0) {
    enterEmptyStage();
    return;
  }

  if (wasCurrent) {
    const queue = resolvePlaybackList(playerState.visibleSongs, playerState.allSongs, null);
    const nextSong = queue[0] || playerState.allSongs[0];
    loadSong(nextSong, { autoplay: wasPlaying, pushHistory: false });
  }
}

function handleSettingsUpdated(nextSettings) {
  const prevAccessible = canAccessMedia();
  playerState.settings = { ...playerState.settings, ...nextSettings };
  const nowAccessible = canAccessMedia();

  syncAppTitleAndBanner();

  if (!prevAccessible && nowAccessible && playerState.currentSong) {
    loadSong(playerState.currentSong, { autoplay: false, pushHistory: false });
  } else if (prevAccessible && !nowAccessible && playerState.currentSong) {
    playerState.trackSwitchSeq += 1;
    playerState.trackSwitchPendingPlay = false;
    stopMediaElement(audioEl);
    stopMediaElement(videoEl);
    setBuffering(false);
    updatePlaybackUIState(false);
    seekSliderEl.disabled = true;
    downloadBtnEl.disabled = true;
    downloadBtnEl.removeAttribute('href');
  }
}

stageRefreshBtnEl.addEventListener('click', async () => {
  stageRefreshBtnEl.loading = true;
  stageRefreshBtnEl.disabled = true;
  try {
    const songs = await fetchCompletedSongs();
    applyInitialLibrary(songs, { preserveActive: true });
  } catch (err) {
    snackbar({ message: err.message || t('player.refreshFailed'), placement: 'top' });
  } finally {
    stageRefreshBtnEl.loading = false;
    stageRefreshBtnEl.disabled = false;
  }
});

onLocaleChange(() => {
  applyI18nToDom(document);
  if (langMenuEl) {
    langMenuEl.value = getLocale();
  }
  const savedSpeed = String(playerState.playbackRate);
  speedMenuEl.value = '';
  speedMenuEl.value = savedSpeed;

  syncAppTitleAndBanner();
  syncSseBadge(playerState.sseStatus);
  syncPlayModeUI();
  applyVolumeAndMute(playerState.volume, playerState.muted);
  updatePlaybackUIState(playerState.isPlaying);
  applyLyricsLayoutMode(playerState.lyricsEnabled, { syncDrawer: false, animate: false });
  syncFullscreenTooltip();
  renderPlaylist();
  if (playerState.currentSong) {
    renderStageMetadata(playerState.currentSong);
    updateMediaSessionMetadata(playerState.currentSong);
  }
  lyricsStage.refreshLocale();
});

// Boot Pure Player
syncAppTitleAndBanner();
syncSseBadge(playerState.sseStatus);
syncPlayModeUI();
applySpeed(playerState.playbackRate);
applyVolumeAndMute(playerState.volume, playerState.muted);

fetchPlayerInitialData()
  .then(({ settings, isAdmin, songs }) => {
    playerState.settings = { ...playerState.settings, ...settings };
    playerState.isAdmin = isAdmin;
    playerState.initialLoaded = true;
    syncAppTitleAndBanner();
    applyInitialLibrary(songs);
  })
  .catch((err) => {
    snackbar({ message: t('player.loadLibraryFailed', { message: err.message }), placement: 'top' });
    enterEmptyStage();
  })
  .finally(() => {
    connectPlayerEvents({
      onStatus: syncSseBadge,
      onSongEvent: handleSongEvent,
      onSongDeleted: handleSongDeleted,
      onSettingsUpdated: handleSettingsUpdated,
      onLyricsUpdated: (payload) => {
        if (playerState.currentSong && Number(payload?.song_id) === playerState.currentSong.id) {
          loadLyricsForSong(playerState.currentSong, { preservePlayback: true });
        }
      },
      onReconnect: () => {
        fetchPlayerInitialData()
          .then(({ settings, isAdmin, songs }) => {
            playerState.settings = { ...playerState.settings, ...settings };
            playerState.isAdmin = isAdmin;
            applyInitialLibrary(songs, { preserveActive: true });
          })
          .catch(() => {});
      },
    });
  });
