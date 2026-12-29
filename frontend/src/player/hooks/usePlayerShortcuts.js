import { useEffect } from 'react';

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

/**
 * Global keyboard shortcuts for the standalone player.
 */
export function usePlayerShortcuts({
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
}) {
  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;

      if (shortcutsOpen) {
        if (event.key === 'Escape') {
          setShortcutsOpen(false);
        }
        return;
      }

      if (event.key === 'Escape') {
        if (settingsOpen) {
          setSettingsOpen(false);
          return;
        }
        if (playlistOpen) {
          setPlaylistOpen(false);
          return;
        }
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
        applyVolumeAndMute(rtRef.current.volume + 5, false);
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        const nextVol = rtRef.current.volume - 5;
        applyVolumeAndMute(nextVol, nextVol <= 0);
      } else if (key === 'm') {
        event.preventDefault();
        toggleMute();
      } else if (key === 'l') {
        event.preventDefault();
        cyclePlayMode();
      } else if (key === 'f') {
        event.preventDefault();
        togglePageFullscreen();
      } else if (key === 'g') {
        event.preventDefault();
        if (rtRef.current.currentSong) {
          setHideLyricView((v) => !v);
        }
      } else if (key === 'q') {
        event.preventDefault();
        setPlaylistOpen((v) => !v);
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [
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
  ]);
}
