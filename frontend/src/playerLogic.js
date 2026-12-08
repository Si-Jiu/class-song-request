export const PLAY_MODES = ['list', 'single', 'shuffle'];

/**
 * Determine whether a song entry is an MP4 video.
 */
export function isVideoSong(song) {
  return (song?.format || '').toLowerCase() === 'mp4';
}

/**
 * Filter completed songs by media type and search query, then sort them.
 */
export function filterAndSortSongs(
  songs,
  { query = '', mediaFilter = 'all', sortOrder = 'newest' } = {},
) {
  const q = String(query || '').trim().toLowerCase();

  const filtered = (Array.isArray(songs) ? songs : []).filter((song) => {
    if (!song || song.status !== 'completed') return false;

    if (mediaFilter === 'video' && !isVideoSong(song)) return false;
    if (mediaFilter === 'audio' && isVideoSong(song)) return false;

    if (!q) return true;
    return [song.title, song.artist, song.requester, song.message, song.platform]
      .filter(Boolean)
      .some((field) => String(field).toLowerCase().includes(q));
  });

  filtered.sort((a, b) => {
    if (sortOrder === 'oldest') {
      return a.id - b.id;
    }
    if (sortOrder === 'title') {
      const cmp = (a.title || '').localeCompare(b.title || '', 'zh-CN');
      return cmp !== 0 ? cmp : b.id - a.id;
    }
    return b.id - a.id;
  });

  return filtered;
}

/**
 * Insert, update, or remove an incoming song based on whether it is completed.
 */
export function upsertCompletedSong(songs, incomingSong) {
  const list = Array.isArray(songs) ? [...songs] : [];
  if (!incomingSong?.id) {
    return { songs: list, isNewlyAdded: false, removed: false };
  }

  const existingIdx = list.findIndex((item) => item.id === incomingSong.id);

  if (incomingSong.status === 'completed') {
    let isNewlyAdded = false;
    if (existingIdx >= 0) {
      list[existingIdx] = incomingSong;
    } else {
      list.unshift(incomingSong);
      isNewlyAdded = true;
    }
    list.sort((a, b) => b.id - a.id);
    return { songs: list, isNewlyAdded, removed: false };
  }

  if (existingIdx >= 0) {
    list.splice(existingIdx, 1);
    return { songs: list, isNewlyAdded: false, removed: true };
  }

  return { songs: list, isNewlyAdded: false, removed: false };
}

/**
 * Return a copy of songs without the specified ID.
 */
export function removeSongFromList(songs, songId) {
  return (Array.isArray(songs) ? songs : []).filter((item) => item.id !== songId);
}

/**
 * Use the visible filtered playlist when valid for the active track, otherwise fall back to all completed songs.
 */
export function resolvePlaybackList(visibleSongs, allSongs, currentSongId) {
  const visible = Array.isArray(visibleSongs) ? visibleSongs : [];
  const all = Array.isArray(allSongs) ? allSongs : [];
  if (
    visible.length > 0 &&
    (currentSongId == null || visible.some((s) => s.id === currentSongId))
  ) {
    return visible;
  }
  return all;
}

/**
 * Pick the next song to play given the active queue and play mode.
 */
export function pickNextSong(
  list,
  currentSongId,
  mode = 'list',
  { autoEnded = false, randomFn = Math.random } = {},
) {
  if (!Array.isArray(list) || list.length === 0) return null;

  if (autoEnded && mode === 'single') {
    return list.find((s) => s.id === currentSongId) || list[0];
  }

  if (mode === 'shuffle') {
    if (list.length === 1) return list[0];
    const candidates = list.filter((s) => s.id !== currentSongId);
    if (candidates.length === 0) return list[0];
    const rawIdx = Math.floor(randomFn() * candidates.length);
    const safeIdx = Math.max(0, Math.min(candidates.length - 1, rawIdx));
    return candidates[safeIdx];
  }

  const idx = list.findIndex((s) => s.id === currentSongId);
  if (idx < 0) return list[0];
  return list[(idx + 1) % list.length];
}

/**
 * Pick the previous song to play, honoring shuffle history when available.
 */
export function pickPrevSong(list, currentSongId, mode = 'list', shuffleHistory = []) {
  if (!Array.isArray(list) || list.length === 0) {
    return { song: null, history: [] };
  }

  if (mode === 'shuffle' && Array.isArray(shuffleHistory) && shuffleHistory.length > 0) {
    const nextHistory = [...shuffleHistory];
    while (nextHistory.length > 0) {
      const prevId = nextHistory.pop();
      if (prevId === currentSongId) continue;
      const found = list.find((s) => s.id === prevId);
      if (found) {
        return { song: found, history: nextHistory };
      }
    }
  }

  const idx = list.findIndex((s) => s.id === currentSongId);
  if (idx < 0) {
    return { song: list[0], history: [] };
  }
  return {
    song: list[(idx - 1 + list.length) % list.length],
    history: [],
  };
}

/**
 * Cycle to the next playback mode: list -> single -> shuffle -> list.
 */
export function nextPlayMode(currentMode) {
  const idx = PLAY_MODES.indexOf(currentMode);
  if (idx < 0) return PLAY_MODES[0];
  return PLAY_MODES[(idx + 1) % PLAY_MODES.length];
}
