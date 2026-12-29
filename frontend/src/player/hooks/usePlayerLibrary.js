import { useCallback, useEffect } from 'react';
import {
  connectPlayerEvents,
  fetchCompletedSongs,
  fetchPlayerInitialData,
} from '../../playerApi.js';
import {
  filterAndSortSongs,
  removeSongFromList,
  resolvePlaybackList,
  upsertCompletedSong,
} from '../../playerLogic.js';
import { STORAGE_KEYS, stopMediaElement } from '../playerStorage.js';

/**
 * Song library bootstrap, SSE synchronization and manual refresh.
 */
export function usePlayerLibrary({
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
}) {
  const applyInitialLibrary = useCallback(
    (songs, { preserveActive = false } = {}) => {
      const sorted = filterAndSortSongs(songs, { sortOrder: 'newest' });
      rtRef.current.allSongs = sorted;
      setAllSongs(sorted);

      if (sorted.length === 0) {
        enterEmptyStage();
        return;
      }

      if (preserveActive && rtRef.current.currentSong) {
        const stillHere = sorted.find((s) => s.id === rtRef.current.currentSong.id);
        if (stillHere) {
          rtRef.current.currentSong = stillHere;
          setCurrentSong(stillHere);
          updateMediaSessionMetadata(stillHere);
          return;
        }
      }

      const savedId = Number(localStorage.getItem(STORAGE_KEYS.lastSongId));
      const initialSong = sorted.find((s) => s.id === savedId) || sorted[0];
      loadSong(initialSong, { autoplay: false, pushHistory: false });
    },
    [
      rtRef,
      setAllSongs,
      enterEmptyStage,
      setCurrentSong,
      updateMediaSessionMetadata,
      loadSong,
    ],
  );

  // Boot & SSE connection
  useEffect(() => {
    let cancelled = false;
    let disconnectEvents = null;

    const handleSongEvent = (incomingSong) => {
      const { songs, isNewlyAdded, removed } = upsertCompletedSong(
        rtRef.current.allSongs,
        incomingSong,
      );
      rtRef.current.allSongs = songs;
      setAllSongs(songs);

      if (isNewlyAdded && rtRef.current.initialLoaded) {
        showToast(tRef.current('player.newSongToast', { title: incomingSong.title }));
      }

      if (songs.length === 0) {
        enterEmptyStage();
        return;
      }

      if (!rtRef.current.currentSong) {
        loadSong(songs[0], { autoplay: false, pushHistory: false });
        return;
      }

      if (removed && rtRef.current.currentSong.id === incomingSong.id) {
        const wasPlaying = rtRef.current.isPlaying;
        const nextVisible = filterAndSortSongs(songs, {
          query: rtRef.current.searchQuery,
          mediaFilter: rtRef.current.mediaFilter,
          sortOrder: rtRef.current.sortOrder,
        });
        const queue = resolvePlaybackList(nextVisible, songs, null);
        const nextSong = queue[0] || songs[0];
        loadSong(nextSong, { autoplay: wasPlaying, pushHistory: false });
        return;
      }

      if (
        incomingSong.status === 'completed' &&
        rtRef.current.currentSong.id === incomingSong.id
      ) {
        rtRef.current.currentSong = incomingSong;
        setCurrentSong(incomingSong);
        updateMediaSessionMetadata(incomingSong);
      }
    };

    const handleSongDeleted = (songId) => {
      const id = Number(songId);
      const wasCurrent = rtRef.current.currentSong?.id === id;
      const wasPlaying = rtRef.current.isPlaying;

      const nextAll = removeSongFromList(rtRef.current.allSongs, id);
      rtRef.current.allSongs = nextAll;
      rtRef.current.shuffleHistory = rtRef.current.shuffleHistory.filter((itemId) => itemId !== id);
      setAllSongs(nextAll);

      if (nextAll.length === 0) {
        enterEmptyStage();
        return;
      }

      if (wasCurrent) {
        const queue = resolvePlaybackList(rtRef.current.visibleSongs, nextAll, null);
        const nextSong = queue[0] || nextAll[0];
        loadSong(nextSong, { autoplay: wasPlaying, pushHistory: false });
      }
    };

    const handleSettingsUpdated = (nextSettings) => {
      const prevAccessible = canAccessMediaFn();
      const merged = { ...rtRef.current.settings, ...nextSettings };
      rtRef.current.settings = merged;
      setSettings(merged);
      const nowAccessible = Boolean(merged.public_preview || rtRef.current.isAdmin);

      if (!prevAccessible && nowAccessible && rtRef.current.currentSong) {
        loadSong(rtRef.current.currentSong, { autoplay: false, pushHistory: false });
      } else if (prevAccessible && !nowAccessible && rtRef.current.currentSong) {
        rtRef.current.trackSwitchSeq += 1;
        rtRef.current.trackSwitchPendingPlay = false;
        stopMediaElement(audioRef.current);
        stopMediaElement(videoRef.current);
        setIsBuffering(false);
        updatePlaybackUIState(false);
      }
    };

    fetchPlayerInitialData()
      .then(({ settings: initSettings, isAdmin: initAdmin, songs }) => {
        if (cancelled) return;
        const merged = { ...rtRef.current.settings, ...initSettings };
        rtRef.current.settings = merged;
        rtRef.current.isAdmin = initAdmin;
        rtRef.current.initialLoaded = true;
        setSettings(merged);
        setIsAdmin(initAdmin);
        setInitialLoaded(true);
        applyInitialLibrary(songs);
      })
      .catch((err) => {
        if (cancelled) return;
        setInitialLoaded(true);
        showToast(tRef.current('player.loadLibraryFailed', { message: err.message }));
        enterEmptyStage();
      })
      .finally(() => {
        if (cancelled) return;
        disconnectEvents = connectPlayerEvents({
          onStatus: setSseStatus,
          onSongEvent: handleSongEvent,
          onSongDeleted: handleSongDeleted,
          onSettingsUpdated: handleSettingsUpdated,
          onLyricsUpdated: (payload) => {
            if (
              rtRef.current.currentSong &&
              Number(payload?.song_id) === rtRef.current.currentSong.id
            ) {
              loadLyricsForSong(rtRef.current.currentSong, { preservePlayback: true });
            }
          },
          onReconnect: () => {
            fetchPlayerInitialData()
              .then(({ settings: nextSettings, isAdmin: nextAdmin, songs }) => {
                if (cancelled) return;
                const merged = { ...rtRef.current.settings, ...nextSettings };
                rtRef.current.settings = merged;
                rtRef.current.isAdmin = nextAdmin;
                setSettings(merged);
                setIsAdmin(nextAdmin);
                applyInitialLibrary(songs, { preserveActive: true });
              })
              .catch(() => {});
          },
        });
      });

    return () => {
      cancelled = true;
      disconnectEvents?.();
    };
  }, [
    rtRef,
    tRef,
    audioRef,
    videoRef,
    applyInitialLibrary,
    canAccessMediaFn,
    enterEmptyStage,
    loadLyricsForSong,
    loadSong,
    showToast,
    updateMediaSessionMetadata,
    updatePlaybackUIState,
    setAllSongs,
    setCurrentSong,
    setSettings,
    setIsAdmin,
    setInitialLoaded,
    setSseStatus,
    setIsBuffering,
  ]);

  const handleRefreshLibrary = useCallback(async () => {
    setIsRefreshing(true);
    try {
      const songs = await fetchCompletedSongs();
      applyInitialLibrary(songs, { preserveActive: true });
    } catch (err) {
      showToast(err.message || t('player.refreshFailed'));
    } finally {
      setIsRefreshing(false);
    }
  }, [applyInitialLibrary, showToast, t, setIsRefreshing]);

  return { handleRefreshLibrary };
}
