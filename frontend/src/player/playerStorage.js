export const STORAGE_KEYS = {
  volume: 'class_jukebox_player_volume',
  muted: 'class_jukebox_player_muted',
  mode: 'class_jukebox_player_mode',
  speed: 'class_jukebox_player_speed',
  sort: 'class_jukebox_player_sort',
  lastSongId: 'class_jukebox_player_last_song_id',
  lyricsMode: 'class_jukebox_player_lyrics_mode',
  showTranslation: 'class_jukebox_lyrics_show_translation',
  showRomaji: 'class_jukebox_lyrics_show_romaji',
};

export function loadSavedVolume() {
  const raw = Number(localStorage.getItem(STORAGE_KEYS.volume));
  if (Number.isFinite(raw) && raw >= 0 && raw <= 100) {
    return Math.round(raw);
  }
  return 85;
}

export function loadSavedMode() {
  const saved = localStorage.getItem(STORAGE_KEYS.mode);
  return ['list', 'single', 'shuffle'].includes(saved) ? saved : 'list';
}

export function loadSavedSpeed() {
  const raw = Number(localStorage.getItem(STORAGE_KEYS.speed));
  return [0.75, 1, 1.25, 1.5, 2].includes(raw) ? raw : 1;
}

export function loadSavedSort() {
  const saved = localStorage.getItem(STORAGE_KEYS.sort);
  return ['newest', 'oldest', 'title'].includes(saved) ? saved : 'newest';
}

export function loadSavedBool(key, fallback) {
  const raw = localStorage.getItem(key);
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return fallback;
}

export function stopMediaElement(el) {
  if (!el) return;
  el.pause();
  el.removeAttribute('src');
  el.load();
}
