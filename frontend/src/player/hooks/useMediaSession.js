import { useCallback, useEffect } from 'react';
import { localizeClassName } from '../../i18n/index.js';

/**
 * Browser Media Session metadata and playback state syncing.
 */
export function useMediaSession({ rtRef, tRef, store, setIsPlaying, musicPlayingAtom }) {
  const updateMediaSessionMetadata = useCallback(
    (song) => {
      if (!('mediaSession' in navigator) || !song) return;
      try {
        const artwork = song.thumbnail ? [{ src: song.thumbnail }] : [];
        navigator.mediaSession.metadata = new MediaMetadata({
          title: song.title || tRef.current('common.unknownTrack'),
          artist: song.artist || song.requester || tRef.current('player.classLibraryArtist'),
          album: localizeClassName(rtRef.current.settings.class_name),
          artwork,
        });
      } catch {
        // ignore unsupported metadata errors
      }
    },
    [rtRef, tRef],
  );

  const updatePlaybackUIState = useCallback(
    (playing) => {
      const next = Boolean(playing);
      rtRef.current.isPlaying = next;
      setIsPlaying(next);
      store.set(musicPlayingAtom, next);
      if ('mediaSession' in navigator) {
        try {
          navigator.mediaSession.playbackState = next ? 'playing' : 'paused';
        } catch {
          // ignore
        }
      }
    },
    [rtRef, setIsPlaying, store, musicPlayingAtom],
  );

  return { updateMediaSessionMetadata, updatePlaybackUIState };
}

/**
 * Bind Media Session hardware action handlers (play/pause/skip/seek).
 */
export function useMediaSessionHandlers({
  getActiveMedia,
  togglePlayPause,
  playPrev,
  playNext,
  seekBy,
  seekToSeconds,
}) {
  useEffect(() => {
    if (!('mediaSession' in navigator)) return undefined;
    const safeSetAction = (action, handler) => {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch {
        // ignore unsupported actions
      }
    };
    safeSetAction('play', () => {
      const media = getActiveMedia();
      if (media?.paused) togglePlayPause();
    });
    safeSetAction('pause', () => {
      const media = getActiveMedia();
      if (media && !media.paused) togglePlayPause();
    });
    safeSetAction('previoustrack', playPrev);
    safeSetAction('nexttrack', () => playNext({ autoEnded: false }));
    safeSetAction('seekbackward', (details) => seekBy(-(details?.seekOffset || 5)));
    safeSetAction('seekforward', (details) => seekBy(details?.seekOffset || 5));
    safeSetAction('seekto', (details) => {
      if (typeof details?.seekTime === 'number') {
        seekToSeconds(details.seekTime);
      }
    });
    return undefined;
  }, [getActiveMedia, playNext, playPrev, seekBy, seekToSeconds, togglePlayPause]);
}
