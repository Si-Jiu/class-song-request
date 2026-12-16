import { useCallback, useEffect, useState } from 'react';

/**
 * Persistent MP4 <video> engine aligned over AMLL's cover slot or expanded into theater view.
 */
export default function VideoStageOverlay({
  videoRef,
  coverFrameRef,
  isVideo,
  hideLyricView,
  songId,
  onTogglePlay,
  onRequestPip,
  onRequestVideoFullscreen,
  t,
}) {
  const [expanded, setExpanded] = useState(false);
  const [frameRect, setFrameRect] = useState(null);
  const pipSupported = typeof document !== 'undefined' && Boolean(document.pictureInPictureEnabled);

  useEffect(() => {
    setExpanded(false);
  }, [songId]);

  const measureFrame = useCallback(() => {
    const el = coverFrameRef?.current;
    if (!el) {
      setFrameRect(null);
      return;
    }
    const r = el.getBoundingClientRect();
    if (r.width < 24 || r.height < 24) {
      return;
    }
    setFrameRect((prev) => {
      if (
        prev &&
        Math.abs(prev.left - r.left) < 0.5 &&
        Math.abs(prev.top - r.top) < 0.5 &&
        Math.abs(prev.width - r.width) < 0.5 &&
        Math.abs(prev.height - r.height) < 0.5
      ) {
        return prev;
      }
      return {
        left: r.left,
        top: r.top,
        width: r.width,
        height: r.height,
      };
    });
  }, [coverFrameRef]);

  useEffect(() => {
    if (!isVideo || expanded) return undefined;

    measureFrame();

    const el = coverFrameRef?.current;
    const ro = el && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measureFrame) : null;
    if (ro && el) {
      ro.observe(el);
    }

    // Track CSS grid & spring layout transitions briefly after lyrics/song state changes
    let rafId = null;
    const start = performance.now();
    const trackTransition = () => {
      measureFrame();
      if (performance.now() - start < 650) {
        rafId = requestAnimationFrame(trackTransition);
      } else {
        rafId = null;
      }
    };
    rafId = requestAnimationFrame(trackTransition);

    window.addEventListener('resize', measureFrame);
    return () => {
      if (ro) ro.disconnect();
      if (rafId !== null) cancelAnimationFrame(rafId);
      window.removeEventListener('resize', measureFrame);
    };
  }, [isVideo, expanded, hideLyricView, songId, coverFrameRef, measureFrame]);

  const boxStyle = !isVideo
    ? undefined
    : expanded
      ? undefined
      : frameRect
        ? {
            left: `${frameRect.left.toFixed(1)}px`,
            top: `${frameRect.top.toFixed(1)}px`,
            width: `${frameRect.width.toFixed(1)}px`,
            height: `${frameRect.height.toFixed(1)}px`,
          }
        : undefined;

  const isVisible = Boolean(isVideo && (expanded || frameRect));

  return (
    <div
      className={`amll-video-overlay ${isVisible ? 'is-visible' : 'is-hidden'} ${expanded ? 'is-expanded' : ''}`}
      style={boxStyle}
      aria-hidden={!isVideo}
    >
      <video
        id="video-engine"
        ref={videoRef}
        className="amll-video-element"
        preload="metadata"
        playsInline
        onClick={onTogglePlay}
        onDoubleClick={onRequestVideoFullscreen}
      />

      {isVideo && (
        <div className="amll-video-actions">
          <button
            type="button"
            className="amll-video-action-btn"
            onClick={() => setExpanded((v) => !v)}
            title={expanded ? t('player.videoCollapseTooltip') : t('player.videoExpandTooltip')}
            aria-label={
              expanded ? t('player.videoCollapseTooltip') : t('player.videoExpandTooltip')
            }
          >
            <span className="material-icons" aria-hidden="true">
              {expanded ? 'close_fullscreen' : 'open_in_full'}
            </span>
          </button>

          {pipSupported && (
            <button
              type="button"
              className="amll-video-action-btn"
              onClick={onRequestPip}
              title={t('player.pipTooltip')}
              aria-label={t('player.pipTooltip')}
            >
              <span className="material-icons" aria-hidden="true">
                picture_in_picture_alt
              </span>
            </button>
          )}

          <button
            type="button"
            className="amll-video-action-btn"
            onClick={onRequestVideoFullscreen}
            title={t('player.videoFullscreenTooltip')}
            aria-label={t('player.videoFullscreenTooltip')}
          >
            <span className="material-icons" aria-hidden="true">fullscreen</span>
          </button>
        </div>
      )}
    </div>
  );
}
