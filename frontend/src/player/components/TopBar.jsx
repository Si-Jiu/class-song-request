import { useEffect, useRef, useState } from 'react';
import { LOCALE_OPTIONS } from '../../i18n/index.js';
import { buildLyricsAttributionText } from '../../lyrics/amllAdapter.js';

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 2];

/**
 * Translucent top bar preserving all player status, language, speed, mute, download, and view toggles.
 */
export default function TopBar({
  brandTitle,
  sseStatus,
  trackIndexText,
  currentSong,
  currentLyrics,
  showTranslation,
  showRomaji,
  onToggleTranslation,
  onToggleRomaji,
  playbackRate,
  onChangeSpeed,
  volume,
  muted,
  onToggleMute,
  canAccessMedia,
  hasSongs,
  locale,
  onChangeLocale,
  settingsOpen,
  onToggleSettings,
  onOpenShortcuts,
  isFullscreen,
  onToggleFullscreen,
  lyricsVisible,
  onToggleLyrics,
  playlistOpen,
  onTogglePlaylist,
  isBuffering,
  t,
}) {
  const [openMenu, setOpenMenu] = useState(null); // 'speed' | 'lang' | null
  const barRef = useRef(null);

  useEffect(() => {
    if (!openMenu) return undefined;
    const handlePointerDown = (e) => {
      if (barRef.current && !barRef.current.contains(e.target)) {
        setOpenMenu(null);
      }
    };
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [openMenu]);

  const { sourceModeText, offsetText } = buildLyricsAttributionText(currentLyrics, t);
  const sseLabel =
    sseStatus === 'connected'
      ? t('sse.connected')
      : sseStatus === 'reconnecting'
        ? t('sse.reconnecting')
        : t('sse.connecting');

  const muteIcon =
    muted || volume === 0
      ? 'volume_off'
      : volume < 35
        ? 'volume_mute'
        : volume < 70
          ? 'volume_down'
          : 'volume_up';

  const speedLabel = Number.isInteger(playbackRate) ? `${playbackRate}.0x` : `${playbackRate}x`;
  const downloadHref =
    currentSong && canAccessMedia ? `/api/songs/${currentSong.id}/file?download=1` : '';

  return (
    <>
      <header className="amll-topbar" ref={barRef}>
        <div className="amll-topbar-left">
          <div className="amll-brand" aria-label={t('player.brandSuffix')}>
            <span className="amll-brand-badge" aria-hidden="true">
              <span className="material-icons">headphones</span>
            </span>
            <span className="amll-brand-title">{brandTitle}</span>
          </div>

          <div
            className="amll-sse-pill"
            title={t('sse.playerStatusTitle')}
          >
            <span
              className={`amll-sse-dot ${sseStatus === 'connected' ? 'is-connected' : sseStatus === 'reconnecting' ? 'is-reconnecting' : ''}`}
            />
            <span className="amll-sse-label">{sseLabel}</span>
          </div>

          <span className="amll-track-index" aria-live="polite">
            {trackIndexText}
          </span>
        </div>

        <div className="amll-topbar-right">
          {sourceModeText && (
            <span className="amll-meta-chip amll-hide-sm" title={sourceModeText}>
              {sourceModeText}
            </span>
          )}
          {offsetText && (
            <span className="amll-meta-chip amll-hide-md" title={offsetText}>
              {offsetText}
            </span>
          )}

          {currentLyrics?.has_translation && (
            <button
              type="button"
              className={`amll-pill-toggle ${showTranslation ? 'is-active' : ''}`}
              onClick={onToggleTranslation}
              title={t('lyrics.transTitle')}
              aria-label={t('lyrics.transAria')}
              aria-pressed={showTranslation}
            >
              {t('lyrics.transPill')}
            </button>
          )}

          {currentLyrics?.has_romaji && (
            <button
              type="button"
              className={`amll-pill-toggle ${showRomaji ? 'is-active' : ''}`}
              onClick={onToggleRomaji}
              title={t('lyrics.romajiTitle')}
              aria-label={t('lyrics.romajiAria')}
              aria-pressed={showRomaji}
            >
              {t('lyrics.romajiPill')}
            </button>
          )}

          {/* Speed Menu */}
          <div className="amll-menu-anchor">
            <button
              type="button"
              className={`amll-text-btn ${openMenu === 'speed' ? 'is-active' : ''}`}
              onClick={() => setOpenMenu((cur) => (cur === 'speed' ? null : 'speed'))}
              title={t('player.speedAria')}
              aria-label={t('player.speedAria')}
              aria-expanded={openMenu === 'speed'}
            >
              {speedLabel}
            </button>
            {openMenu === 'speed' && (
              <div className="amll-dropdown-menu" role="menu">
                {SPEED_OPTIONS.map((rate) => (
                  <button
                    key={rate}
                    type="button"
                    role="menuitemradio"
                    aria-checked={playbackRate === rate}
                    className={`amll-dropdown-item ${playbackRate === rate ? 'is-selected' : ''}`}
                    onClick={() => {
                      onChangeSpeed(rate);
                      setOpenMenu(null);
                    }}
                  >
                    <span>{rate === 1 ? t('player.speedNormal') : `${rate}x`}</span>
                    {playbackRate === rate && (
                      <span className="material-icons amll-check-icon" aria-hidden="true">
                        check
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Mute Toggle */}
          <button
            type="button"
            className={`amll-icon-btn ${muted || volume === 0 ? 'is-active' : ''}`}
            onClick={onToggleMute}
            title={muted || volume === 0 ? t('player.unmuteTooltip') : t('player.muteTooltip')}
            aria-label={t('player.muteAria')}
            aria-pressed={muted || volume === 0}
          >
            <span className="material-icons" aria-hidden="true">{muteIcon}</span>
          </button>

          {/* Save Current File */}
          {downloadHref ? (
            <a
              className="amll-icon-btn"
              href={downloadHref}
              download
              title={t('player.saveFileTooltip')}
              aria-label={t('player.saveFileTooltip')}
            >
              <span className="material-icons" aria-hidden="true">download</span>
            </a>
          ) : (
            <button
              type="button"
              className="amll-icon-btn"
              disabled
              title={t('player.saveFileTooltip')}
              aria-label={t('player.saveFileTooltip')}
            >
              <span className="material-icons" aria-hidden="true">download</span>
            </button>
          )}

          {/* Language Menu */}
          <div className="amll-menu-anchor">
            <button
              type="button"
              className={`amll-icon-btn ${openMenu === 'lang' ? 'is-active' : ''}`}
              onClick={() => setOpenMenu((cur) => (cur === 'lang' ? null : 'lang'))}
              title={t('lang.switchTitle')}
              aria-label={t('lang.switchAria')}
              aria-expanded={openMenu === 'lang'}
            >
              <span className="material-icons" aria-hidden="true">translate</span>
            </button>
            {openMenu === 'lang' && (
              <div className="amll-dropdown-menu" role="menu">
                {LOCALE_OPTIONS.map((opt) => (
                  <button
                    key={opt.code}
                    type="button"
                    role="menuitemradio"
                    aria-checked={locale === opt.code}
                    className={`amll-dropdown-item ${locale === opt.code ? 'is-selected' : ''}`}
                    onClick={() => {
                      onChangeLocale(opt.code);
                      setOpenMenu(null);
                    }}
                  >
                    <span>{opt.label}</span>
                    {locale === opt.code && (
                      <span className="material-icons amll-check-icon" aria-hidden="true">
                        check
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Source Code (AGPL-3.0 Section 13) */}
          <a
            className="amll-icon-btn"
            href="https://github.com/Si-Jiu/class-song-request"
            target="_blank"
            rel="noopener noreferrer"
            title={t('footer.source')}
            aria-label={t('footer.source')}
          >
            <span className="material-icons-outlined" aria-hidden="true">code</span>
          </a>

          {/* Display & Effects Settings */}
          <button
            type="button"
            className={`amll-icon-btn ${settingsOpen ? 'is-active' : ''}`}
            onClick={onToggleSettings}
            title={t('player.settingsTitle')}
            aria-label={t('player.settingsAria')}
            aria-expanded={settingsOpen}
          >
            <span className="material-icons-outlined" aria-hidden="true">tune</span>
          </button>

          {/* Shortcuts */}
          <button
            type="button"
            className="amll-icon-btn amll-hide-sm"
            onClick={onOpenShortcuts}
            title={t('player.shortcutsTooltip')}
            aria-label={t('player.shortcutsTooltip')}
          >
            <span className="material-icons-outlined" aria-hidden="true">keyboard</span>
          </button>

          {/* Fullscreen */}
          <button
            type="button"
            className="amll-icon-btn"
            onClick={onToggleFullscreen}
            title={isFullscreen ? t('player.fullscreenExit') : t('player.fullscreenEnter')}
            aria-label={t('player.fullscreenAria')}
            aria-pressed={isFullscreen}
          >
            <span className="material-icons" aria-hidden="true">
              {isFullscreen ? 'fullscreen_exit' : 'fullscreen'}
            </span>
          </button>

          {/* Lyrics Toggle */}
          <button
            type="button"
            className={`amll-icon-btn ${lyricsVisible ? 'is-active' : ''}`}
            onClick={onToggleLyrics}
            disabled={!currentSong}
            title={lyricsVisible ? t('player.lyricsCollapse') : t('player.lyricsExpand')}
            aria-label={t('player.lyricsAria')}
            aria-pressed={lyricsVisible}
          >
            <span
              className={lyricsVisible ? 'material-icons' : 'material-icons-outlined'}
              aria-hidden="true"
            >
              lyrics
            </span>
          </button>

          {/* Playlist Toggle */}
          <button
            type="button"
            className={`amll-icon-btn ${playlistOpen ? 'is-active' : ''}`}
            onClick={onTogglePlaylist}
            title={t('player.playlistTooltip')}
            aria-label={t('player.playlistAria')}
            aria-expanded={playlistOpen}
          >
            <span className="material-icons" aria-hidden="true">queue_music</span>
          </button>
        </div>

        {isBuffering && (
          <div className="amll-buffering-bar" aria-hidden="true">
            <div className="amll-buffering-indicator" />
          </div>
        )}
      </header>

      {!canAccessMedia && hasSongs && (
        <div className="amll-restricted-banner" role="status">
          <span className="material-icons-outlined" aria-hidden="true">lock_outline</span>
          <span>{t('player.restrictedBanner')}</span>
        </div>
      )}
    </>
  );
}
