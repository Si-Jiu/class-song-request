import '@fontsource/roboto/400.css';
import '@fontsource/roboto/500.css';
import '@fontsource/roboto/700.css';
import 'material-icons/iconfont/filled.css';
import 'material-icons/iconfont/outlined.css';
import 'mdui/mdui.css';
import 'mdui';
import './styles/main.css';

import { snackbar } from 'mdui/functions/snackbar.js';
import {
  connectEventStream,
  loadInitialData,
  rejectSongApi,
  updateAdminSongApi,
} from './api.js';
import {
  applyI18nToDom,
  getLocale,
  initI18n,
  localizeClassName,
  onLocaleChange,
  setLocale,
  t,
} from './i18n/index.js';
import { state, subscribe } from './state.js';
import { extractPaletteFromUrl } from './coverColor.js';
import {
  applyRuntimeColorScheme,
  applySeedColor,
  applyThemeMode,
  DEFAULT_SEED_COLOR,
  DYNAMIC_COLOR_VALUE,
  initTheme,
} from './theme.js';
import { FALLBACK_COVER, formatDuration, statusMeta } from './utils.js';
import { mountAdminView, renderAdminActiveSubTab, renderAdminSummary } from './views/adminView.js';
import { initAdminLyricsDialog } from './views/adminLyricsDialog.js';
import { mountLibraryView, renderLibraryList } from './views/libraryView.js';
import { mountQueueView, renderQueueList } from './views/queueView.js';
import { mountRequestView, renderRequestRecentList } from './views/requestView.js';

const viewContainer = document.getElementById('view-container');
const navRail = document.getElementById('nav-rail');
const navBar = document.getElementById('nav-bar');
const railQuickAdd = document.getElementById('rail-quick-add');
const brandHome = document.getElementById('brand-home');
const appTitle = document.getElementById('app-title');
const topAdminBtn = document.getElementById('top-admin-btn');
const liveDot = document.getElementById('live-dot');
const liveLabel = document.getElementById('live-label');
const railPendingBadge = document.getElementById('rail-pending-badge');
const barPendingBadge = document.getElementById('bar-pending-badge');
const colorSchemeMenu = document.getElementById('color-scheme-menu');
const mainDynamicSwatch = document.getElementById('main-dynamic-swatch');
const themeModeMenu = document.getElementById('theme-mode-menu');
const themeToggleBtn = document.getElementById('theme-toggle-btn');
const langMenu = document.getElementById('lang-menu');

// Mini Player elements
const miniPlayer = document.getElementById('mini-player');
const audioEl = document.getElementById('audio-element');
const playerCover = document.getElementById('player-cover');
const playerTitle = document.getElementById('player-title');
const playerSubtitle = document.getElementById('player-subtitle');
const playerPlayBtn = document.getElementById('player-play-btn');
const playerTime = document.getElementById('player-time');
const playerSeek = document.getElementById('player-seek');
const playerDlBtn = document.getElementById('player-dl-btn');
const playerCloseBtn = document.getElementById('player-close-btn');

// Dialog elements
const rejectDialog = document.getElementById('reject-dialog');
const rejectSongLabel = document.getElementById('reject-song-label');
const rejectReasonInput = document.getElementById('reject-reason-input');
const rejectQuickReasons = document.getElementById('reject-quick-reasons');
const rejectCancelBtn = document.getElementById('reject-cancel-btn');
const rejectConfirmBtn = document.getElementById('reject-confirm-btn');

const videoDialog = document.getElementById('video-dialog');
const videoEl = document.getElementById('video-element');
const videoCloseBtn = document.getElementById('video-close-btn');
const videoDlBtn = document.getElementById('video-dl-btn');

const errorDialog = document.getElementById('error-dialog');
const errorDialogContent = document.getElementById('error-dialog-content');
const errorCloseBtn = document.getElementById('error-close-btn');
const adminLyricsDialogEl = document.getElementById('admin-lyrics-dialog');
const adminLyricsController = initAdminLyricsDialog(adminLyricsDialogEl);

const editSongDialog = document.getElementById('edit-song-dialog');
const editSongForm = document.getElementById('edit-song-form');
const editSongTitleInput = document.getElementById('edit-song-title');
const editSongRequesterInput = document.getElementById('edit-song-requester');
const editSongMessageInput = document.getElementById('edit-song-message');
const editSongCancelBtn = document.getElementById('edit-song-cancel-btn');
const editSongSaveBtn = document.getElementById('edit-song-save-btn');

let rejectingSongId = null;
let editingSongId = null;
let seekingDrag = false;

// Locale & Theme Setup
const initialLocale = initI18n();
applyI18nToDom(document);
if (langMenu) {
  langMenu.value = initialLocale;
  langMenu.addEventListener('change', () => {
    if (!langMenu.value) return;
    setLocale(langMenu.value);
  });
}

const { activeColor, activeMode } = initTheme();
let activeColorMode = activeColor;
let activePreviewSong = null;
let colorExtractSeq = 0;

colorSchemeMenu.value = activeColor;
themeModeMenu.value = activeMode;
syncThemeButtonIcon(activeMode);

function updateMainDynamicSwatch(hex) {
  if (!mainDynamicSwatch) return;
  mainDynamicSwatch.style.background = hex || '';
}

async function syncMainDynamicColor(song) {
  const seq = ++colorExtractSeq;
  if (activeColorMode !== DYNAMIC_COLOR_VALUE) {
    applyRuntimeColorScheme(activeColorMode);
    updateMainDynamicSwatch('');
    return;
  }

  const coverUrl = song?.id && song?.thumbnail ? `/api/songs/${song.id}/cover` : '';
  if (!song || !coverUrl) {
    applyRuntimeColorScheme(DEFAULT_SEED_COLOR);
    updateMainDynamicSwatch('');
    return;
  }

  const palette = await extractPaletteFromUrl(coverUrl, { fallbackHex: DEFAULT_SEED_COLOR });
  if (
    seq !== colorExtractSeq ||
    activeColorMode !== DYNAMIC_COLOR_VALUE ||
    activePreviewSong?.id !== song.id
  ) {
    return;
  }
  applyRuntimeColorScheme(palette.seedHex, palette);
  updateMainDynamicSwatch(palette.isFallback ? '' : palette.seedHex);
}

function syncThemeButtonIcon(mode) {
  if (mode === 'light') {
    themeToggleBtn.icon = 'light_mode--outlined';
  } else if (mode === 'dark') {
    themeToggleBtn.icon = 'dark_mode--outlined';
  } else {
    themeToggleBtn.icon = 'brightness_auto--outlined';
  }
}

colorSchemeMenu.addEventListener('change', () => {
  if (!colorSchemeMenu.value) return;
  const chosen = applySeedColor(colorSchemeMenu.value);
  colorSchemeMenu.value = chosen;
  activeColorMode = chosen;
  syncMainDynamicColor(activePreviewSong);
});

themeModeMenu.addEventListener('change', () => {
  if (!themeModeMenu.value) return;
  const mode = applyThemeMode(themeModeMenu.value);
  themeModeMenu.value = mode;
  syncThemeButtonIcon(mode);
});

// Media Playback (Audio Mini Player & Video Dialog)
function openPlaySong(song) {
  if (!song || song.status !== 'completed') return;
  const src = `/api/songs/${song.id}/file`;
  const dlHref = `/api/songs/${song.id}/file?download=1`;

  if ((song.format || '').toLowerCase() === 'mp4') {
    audioEl.pause();
    miniPlayer.classList.add('hidden');
    state.playerSong = null;
    activePreviewSong = song;
    syncMainDynamicColor(song);
    videoDialog.headline = song.title || t('videoDialog.headline');
    videoEl.src = src;
    videoDlBtn.href = dlHref;
    videoDialog.open = true;
    videoEl.play().catch(() => {});
    return;
  }

function syncMiniPlayerMeta(song) {
  if (!song) return;
  playerTitle.textContent = song.title || t('common.unknownTrack');
  playerSubtitle.textContent = [
    song.artist,
    t('common.requestedBy', { requester: song.requester }),
  ]
    .filter(Boolean)
    .join(' · ');
}

  state.playerSong = song;
  activePreviewSong = song;
  syncMainDynamicColor(song);
  playerCover.src = song.thumbnail || FALLBACK_COVER;
  playerCover.onerror = () => {
    if (playerCover.src !== FALLBACK_COVER) playerCover.src = FALLBACK_COVER;
  };
  syncMiniPlayerMeta(song);
  playerDlBtn.href = dlHref;
  miniPlayer.classList.remove('hidden');

  if (!audioEl.src.endsWith(src)) {
    audioEl.src = src;
  }
  audioEl.play().catch(() => {
    snackbar({ message: t('miniPlayer.autoplayBlocked'), placement: 'top' });
  });
}

playerPlayBtn.addEventListener('click', () => {
  if (!audioEl.src) return;
  if (audioEl.paused) {
    audioEl.play().catch(() => {});
  } else {
    audioEl.pause();
  }
});

audioEl.addEventListener('play', () => {
  playerPlayBtn.icon = 'pause';
});

audioEl.addEventListener('pause', () => {
  playerPlayBtn.icon = 'play_arrow';
});

audioEl.addEventListener('ended', () => {
  playerPlayBtn.icon = 'play_arrow';
});

audioEl.addEventListener('timeupdate', () => {
  const cur = audioEl.currentTime || 0;
  const dur = Number.isFinite(audioEl.duration) ? audioEl.duration : 0;
  playerTime.textContent = `${formatDuration(cur) || '0:00'} / ${formatDuration(dur) || '0:00'}`;
  if (!seekingDrag && dur > 0) {
    playerSeek.value = Math.round((cur / dur) * 100);
  }
});

playerSeek.addEventListener('input', () => {
  seekingDrag = true;
});

playerSeek.addEventListener('change', () => {
  const dur = Number.isFinite(audioEl.duration) ? audioEl.duration : 0;
  if (dur > 0) {
    audioEl.currentTime = (Number(playerSeek.value || 0) / 100) * dur;
  }
  seekingDrag = false;
});

playerCloseBtn.addEventListener('click', () => {
  audioEl.pause();
  audioEl.removeAttribute('src');
  audioEl.load();
  miniPlayer.classList.add('hidden');
  state.playerSong = null;
  if (!videoDialog.open) {
    activePreviewSong = null;
    syncMainDynamicColor(null);
  }
});

videoCloseBtn.addEventListener('click', () => {
  videoDialog.open = false;
});

videoDialog.addEventListener('closed', () => {
  videoEl.pause();
  videoEl.removeAttribute('src');
  videoEl.load();
  if (!state.playerSong) {
    activePreviewSong = null;
    syncMainDynamicColor(null);
  }
});

// Reject Dialog Handlers
function openRejectDialog(song) {
  rejectingSongId = song.id;
  rejectSongLabel.textContent = t('rejectDialog.songLabel', {
    title: song.title,
    requester: song.requester,
  });
  rejectReasonInput.value = '';
  rejectDialog.open = true;
}

rejectQuickReasons.querySelectorAll('mdui-chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    rejectReasonInput.value = chip.dataset.reason || chip.textContent.trim();
  });
});

rejectCancelBtn.addEventListener('click', () => {
  rejectDialog.open = false;
});

rejectConfirmBtn.addEventListener('click', async () => {
  if (!rejectingSongId) return;
  const reason = (rejectReasonInput.value || '').trim();
  rejectConfirmBtn.loading = true;
  rejectConfirmBtn.disabled = true;
  try {
    await rejectSongApi(rejectingSongId, reason);
    rejectDialog.open = false;
    snackbar({ message: t('rejectDialog.rejectedToast'), placement: 'top' });
  } catch (err) {
    snackbar({ message: err.message || t('common.operationFailed'), placement: 'top' });
  } finally {
    rejectConfirmBtn.loading = false;
    rejectConfirmBtn.disabled = false;
  }
});

// Error Dialog Handlers
function openErrorDialog(song) {
  errorDialog.headline = t('errorDialog.songHeadline', { title: song.title });
  errorDialogContent.textContent = song.error_message || t('common.unknownError');
  errorDialog.open = true;
}

errorCloseBtn.addEventListener('click', () => {
  errorDialog.open = false;
});

// Edit Song Info Dialog Handlers
function openEditSongDialog(song) {
  editingSongId = song.id;
  editSongTitleInput.value = song.title || '';
  editSongRequesterInput.value = song.requester || '';
  editSongMessageInput.value = song.message || '';
  editSongDialog.open = true;
}

async function handleSaveSongEdit() {
  if (!editingSongId) return;
  const title = (editSongTitleInput.value || '').trim();
  const requester = (editSongRequesterInput.value || '').trim();
  const message = (editSongMessageInput.value || '').trim();

  if (!title) {
    snackbar({ message: t('editSongDialog.titleRequired'), placement: 'top' });
    editSongTitleInput.focus();
    return;
  }
  if (!requester) {
    snackbar({ message: t('editSongDialog.requesterRequired'), placement: 'top' });
    editSongRequesterInput.focus();
    return;
  }

  editSongSaveBtn.loading = true;
  editSongSaveBtn.disabled = true;
  try {
    const updated = await updateAdminSongApi(editingSongId, {
      title,
      requester,
      message,
    });
    if (updated && state.playerSong?.id === updated.id) {
      state.playerSong = updated;
      syncMiniPlayerMeta(updated);
    }
    editSongDialog.open = false;
    snackbar({ message: t('editSongDialog.savedToast'), placement: 'top' });
  } catch (err) {
    snackbar({ message: err.message || t('editSongDialog.saveFailed'), placement: 'top' });
  } finally {
    editSongSaveBtn.loading = false;
    editSongSaveBtn.disabled = false;
  }
}

editSongCancelBtn.addEventListener('click', () => {
  editSongDialog.open = false;
});

editSongSaveBtn.addEventListener('click', handleSaveSongEdit);

editSongForm.addEventListener('submit', (event) => {
  event.preventDefault();
  handleSaveSongEdit();
});

// Navigation & View Mounting
const viewCallbacks = {
  onNavigate: navigateTo,
  onPlaySong: openPlaySong,
  onOpenRejectDialog: openRejectDialog,
  onOpenEditDialog: openEditSongDialog,
  onOpenErrorDialog: openErrorDialog,
  onOpenLyricsDialog: (song) => adminLyricsController.open(song),
};

function renderActiveView() {
  if (state.activeTab === 'request') {
    mountRequestView(viewContainer, viewCallbacks);
  } else if (state.activeTab === 'queue') {
    mountQueueView(viewContainer, viewCallbacks);
  } else if (state.activeTab === 'library') {
    mountLibraryView(viewContainer, viewCallbacks);
  } else {
    mountAdminView(viewContainer, viewCallbacks);
  }
}

function navigateTo(tab) {
  const valid = ['request', 'queue', 'library', 'admin'].includes(tab) ? tab : 'request';
  state.activeTab = valid;
  navRail.value = valid;
  navBar.value = valid;
  if (window.location.hash !== `#${valid}`) {
    history.replaceState(null, '', `#${valid}`);
  }
  renderActiveView();
}

navRail.addEventListener('change', () => {
  if (navRail.value && navRail.value !== state.activeTab) {
    navigateTo(navRail.value);
  }
});

navBar.addEventListener('change', () => {
  if (navBar.value && navBar.value !== state.activeTab) {
    navigateTo(navBar.value);
  }
});

railQuickAdd.addEventListener('click', () => {
  navigateTo('request');
  setTimeout(() => {
    document.getElementById('req-url')?.focus();
  }, 50);
});

brandHome.addEventListener('click', () => navigateTo('request'));
brandHome.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    navigateTo('request');
  }
});

topAdminBtn.addEventListener('click', () => navigateTo('admin'));

// Header & Badge Sync
function syncChrome() {
  const className = localizeClassName(state.settings.class_name);
  appTitle.textContent = className;
  document.title = className;

  topAdminBtn.textContent = state.isAdmin ? t('app.adminLoggedIn') : t('app.adminPanel');
  topAdminBtn.variant = state.isAdmin ? 'filled' : 'tonal';

  const pendingCount = Number(state.counts.pending || 0);
  [railPendingBadge, barPendingBadge].forEach((badge) => {
    if (pendingCount > 0) {
      badge.textContent = pendingCount > 99 ? '99+' : String(pendingCount);
      badge.classList.remove('hidden');
    } else {
      badge.textContent = '';
      badge.classList.add('hidden');
    }
  });

  liveDot.classList.remove('connected', 'reconnecting');
  if (state.sseStatus === 'connected') {
    liveDot.classList.add('connected');
    liveLabel.textContent = t('sse.connected');
  } else if (state.sseStatus === 'reconnecting') {
    liveDot.classList.add('reconnecting');
    liveLabel.textContent = t('sse.reconnecting');
  } else {
    liveLabel.textContent = t('sse.connecting');
  }
}

function patchProgressInPlace(payload) {
  const song = state.songs.find((s) => s.id === payload.id);
  const meta = statusMeta(song || payload);

  document.querySelectorAll(`[data-song-progress="${payload.id}"]`).forEach((el) => {
    el.setAttribute('max', '100');
    el.value = Number(payload.progress || 0);
  });
  document.querySelectorAll(`[data-song-progress-text="${payload.id}"]`).forEach((el) => {
    el.textContent = payload.progress_text || t('queue.downloadingFallback');
  });
  document.querySelectorAll(`[data-song-status-pill="${payload.id}"]`).forEach((pill) => {
    pill.className = `status-pill ${meta.cssClass}`;
    const icon = pill.querySelector('mdui-icon');
    const span = pill.querySelector('span');
    if (icon) icon.name = meta.icon;
    if (span) span.textContent = meta.label;
  });
}

subscribe((eventReason) => {
  syncChrome();

  if (typeof eventReason === 'object' && eventReason?.type === 'progress') {
    patchProgressInPlace(eventReason.payload);
    return;
  }

  if (eventReason === 'sse') {
    return;
  }

  if (eventReason === 'init' || eventReason === 'auth') {
    renderActiveView();
    return;
  }

  if (eventReason === 'songs') {
    if (state.playerSong) {
      const updatedPlaying = state.songs.find((s) => s.id === state.playerSong.id);
      if (updatedPlaying) {
        state.playerSong = updatedPlaying;
        syncMiniPlayerMeta(updatedPlaying);
      }
    }
    if (state.activeTab === 'request') {
      renderRequestRecentList(viewContainer);
    } else if (state.activeTab === 'queue') {
      renderQueueList(viewContainer, viewCallbacks);
    } else if (state.activeTab === 'library') {
      renderLibraryList(viewContainer, viewCallbacks);
    } else if (state.activeTab === 'admin') {
      if (state.adminTab === 'settings' || state.adminTab === 'upload') {
        renderAdminSummary(viewContainer);
      } else {
        renderAdminActiveSubTab(viewContainer, viewCallbacks);
      }
    }
    return;
  }

  if (eventReason === 'settings') {
    if (state.activeTab === 'request') {
      // Only refresh banners/hints if submissions paused toggled
      const currentlyPaused = Boolean(viewContainer.querySelector('#submissions-paused-banner'));
      if (currentlyPaused !== !state.settings.allow_submissions) {
        mountRequestView(viewContainer, viewCallbacks);
      } else {
        renderRequestRecentList(viewContainer);
      }
    } else if (state.activeTab === 'queue') {
      renderQueueList(viewContainer, viewCallbacks);
    } else if (state.activeTab === 'library') {
      renderLibraryList(viewContainer, viewCallbacks);
    } else if (state.activeTab === 'admin' && state.adminTab === 'settings') {
      renderAdminActiveSubTab(viewContainer, viewCallbacks);
    }
  }
});

onLocaleChange(() => {
  applyI18nToDom(document);
  if (langMenu) {
    langMenu.value = getLocale();
  }
  syncChrome();
  if (state.playerSong) {
    playerTitle.textContent = state.playerSong.title || t('common.unknownTrack');
    playerSubtitle.textContent = [
      state.playerSong.artist,
      t('common.requestedBy', { requester: state.playerSong.requester }),
    ]
      .filter(Boolean)
      .join(' · ');
  }
  adminLyricsController.refreshLocale();
  renderActiveView();
});

// Boot App
const initialHash = (window.location.hash || '').replace('#', '').trim();
if (['request', 'queue', 'library', 'admin'].includes(initialHash)) {
  state.activeTab = initialHash;
  navRail.value = initialHash;
  navBar.value = initialHash;
}

syncChrome();
renderActiveView();

loadInitialData()
  .catch((err) => {
    snackbar({ message: t('app.initFailed', { message: err.message }), placement: 'top' });
  })
  .finally(() => {
    connectEventStream();
  });
