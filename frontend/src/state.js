import { t } from './i18n/index.js';

const listeners = new Set();

export const state = {
  activeTab: 'request',
  adminTab: 'pending',
  queueFilter: 'all',
  queueQuery: '',
  libraryQuery: '',
  adminTaskQuery: '',
  adminTaskFilter: 'all',
  adminSettingsDirty: false,
  isAdmin: false,
  usingDefaultPassword: false,
  sseStatus: 'connecting',
  settings: {
    class_name: t('app.defaultClassName'),
    announcement: t('app.defaultAnnouncement'),
    default_format: 'mp3',
    audio_quality: '192',
    max_duration_sec: 600,
    public_preview: true,
    allow_submissions: true,
  },
  maxFilesizeMb: 150,
  diagnostics: null,
  songs: [],
  counts: {
    all: 0,
    pending: 0,
    queued: 0,
    downloading: 0,
    completed: 0,
    rejected: 0,
    failed: 0,
  },
  probeResult: null,
  playerSong: null,
};

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function notify(reason = 'all') {
  for (const fn of listeners) {
    fn(reason);
  }
}

export function recomputeCounts() {
  const counts = {
    all: state.songs.length,
    pending: 0,
    queued: 0,
    downloading: 0,
    completed: 0,
    rejected: 0,
    failed: 0,
  };
  for (const song of state.songs) {
    if (Object.hasOwn(counts, song.status)) {
      counts[song.status] += 1;
    }
  }
  state.counts = counts;
}

export function upsertSong(song) {
  if (!song || !song.id) return;
  const idx = state.songs.findIndex((item) => item.id === song.id);
  if (idx >= 0) {
    state.songs[idx] = song;
  } else {
    state.songs.unshift(song);
  }
  state.songs.sort((a, b) => b.id - a.id);
  recomputeCounts();
}

export function removeSongById(songId) {
  state.songs = state.songs.filter((item) => item.id !== songId);
  recomputeCounts();
}

export function patchSongProgress(payload) {
  const target = state.songs.find((item) => item.id === payload.id);
  if (target) {
    target.status = payload.status || target.status;
    target.progress = payload.progress ?? target.progress;
    target.progress_text = payload.progress_text ?? target.progress_text;
  }
}
