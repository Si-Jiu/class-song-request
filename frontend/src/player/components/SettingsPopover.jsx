import {
  BACKGROUND_RENDERERS,
  CSS_BACKGROUND_RENDERER_ID,
  LYRIC_BACKGROUND_RENDERER_STORAGE_KEY,
  LyricSizePreset,
  enableLyricLineBlurEffectAtom,
  enableLyricLineSpringAnimationAtom,
  lyricBackgroundRendererAtom,
  lyricBackgroundStaticModeAtom,
  lyricSizePresetAtom,
  resolveBackgroundRenderer,
} from '@applemusic-like-lyrics/react-full';
import { useAtom } from 'jotai';
import { useEffect, useMemo, useRef } from 'react';

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 2];

const SIZE_OPTIONS = [
  { value: LyricSizePreset.Small, labelKey: 'player.lyricSizeSmall' },
  { value: LyricSizePreset.Medium, labelKey: 'player.lyricSizeMedium' },
  { value: LyricSizePreset.Large, labelKey: 'player.lyricSizeLarge' },
];

const RENDERER_META = [
  { id: 'mesh', labelKey: 'player.bgMesh' },
  { id: 'isolation', labelKey: 'player.bgIsolation' },
  { id: 'titanium', labelKey: 'player.bgTitanium' },
  { id: CSS_BACKGROUND_RENDERER_ID, labelKey: 'player.bgCss' },
];

/**
 * Display, playback, and AMLL visual effect settings popover.
 */
export default function SettingsPopover({
  open,
  onClose,
  playbackRate,
  onChangeSpeed,
  currentSong,
  canAccessMedia,
  currentLyrics,
  showTranslation,
  showRomaji,
  onToggleTranslation,
  onToggleRomaji,
  t,
}) {
  const panelRef = useRef(null);
  const [bgRenderer, setBgRenderer] = useAtom(lyricBackgroundRendererAtom);
  const [staticBg, setStaticBg] = useAtom(lyricBackgroundStaticModeAtom);
  const [lyricBlur, setLyricBlur] = useAtom(enableLyricLineBlurEffectAtom);
  const [lyricSpring, setLyricSpring] = useAtom(enableLyricLineSpringAnimationAtom);
  const [lyricSize, setLyricSize] = useAtom(lyricSizePresetAtom);

  const availableRenderers = useMemo(() => {
    return RENDERER_META.filter((item) => {
      if (item.id === CSS_BACKGROUND_RENDERER_ID) return true;
      const entry = BACKGROUND_RENDERERS?.[item.id];
      try {
        return Boolean(entry && entry.isSupported());
      } catch {
        return false;
      }
    });
  }, []);

  const currentRendererId = useMemo(() => {
    const raw = bgRenderer?.renderer;
    if (typeof raw === 'string') return raw;
    if (raw === CSS_BACKGROUND_RENDERER_ID) return CSS_BACKGROUND_RENDERER_ID;
    for (const item of availableRenderers) {
      if (item.id !== CSS_BACKGROUND_RENDERER_ID && BACKGROUND_RENDERERS[item.id]?.renderer === raw) {
        return item.id;
      }
    }
    return 'mesh';
  }, [bgRenderer, availableRenderers]);

  useEffect(() => {
    if (!open) return undefined;
    const handlePointerDown = (e) => {
      if (panelRef.current && !panelRef.current.contains(e.target)) {
        onClose?.();
      }
    };
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  const selectRenderer = (id) => {
    try {
      localStorage.setItem(LYRIC_BACKGROUND_RENDERER_STORAGE_KEY, id);
    } catch {
      // ignore storage errors
    }
    setBgRenderer({ renderer: resolveBackgroundRenderer(id) });
  };

  const downloadHref =
    currentSong && canAccessMedia ? `/api/songs/${currentSong.id}/file?download=1` : '';

  return (
    <div className="amll-settings-popover" ref={panelRef} role="dialog" aria-label={t('player.settingsTitle')}>
      <div className="amll-popover-header">
        <span className="amll-popover-title">{t('player.settingsTitle')}</span>
        <button
          type="button"
          className="amll-icon-btn"
          onClick={onClose}
          aria-label={t('common.close')}
        >
          <span className="material-icons" aria-hidden="true">close</span>
        </button>
      </div>

      <div className="amll-popover-section">
        <div className="amll-popover-label">{t('player.speedAria')}</div>
        <div className="amll-chip-row">
          {SPEED_OPTIONS.map((rate) => (
            <button
              key={rate}
              type="button"
              className={`amll-choice-chip ${playbackRate === rate ? 'is-active' : ''}`}
              onClick={() => onChangeSpeed(rate)}
            >
              {Number.isInteger(rate) ? `${rate}.0x` : `${rate}x`}
            </button>
          ))}
        </div>
      </div>

      {(currentLyrics?.has_translation || currentLyrics?.has_romaji) && (
        <div className="amll-popover-section">
          <div className="amll-toggle-row-group">
            {currentLyrics?.has_translation && (
              <label className="amll-switch-row">
                <span>{t('lyrics.transTitle')}</span>
                <input
                  type="checkbox"
                  checked={showTranslation}
                  onChange={onToggleTranslation}
                />
              </label>
            )}
            {currentLyrics?.has_romaji && (
              <label className="amll-switch-row">
                <span>{t('lyrics.romajiTitle')}</span>
                <input
                  type="checkbox"
                  checked={showRomaji}
                  onChange={onToggleRomaji}
                />
              </label>
            )}
          </div>
        </div>
      )}

      <div className="amll-popover-section">
        <div className="amll-popover-label">{t('player.bgRendererLabel')}</div>
        <div className="amll-chip-row">
          {availableRenderers.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`amll-choice-chip ${currentRendererId === item.id ? 'is-active' : ''}`}
              onClick={() => selectRenderer(item.id)}
            >
              {t(item.labelKey)}
            </button>
          ))}
        </div>
      </div>

      <div className="amll-popover-section">
        <div className="amll-popover-label">{t('player.lyricSizeLabel')}</div>
        <div className="amll-chip-row">
          {SIZE_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              className={`amll-choice-chip ${lyricSize === opt.value ? 'is-active' : ''}`}
              onClick={() => setLyricSize(opt.value)}
            >
              {t(opt.labelKey)}
            </button>
          ))}
        </div>
      </div>

      <div className="amll-popover-section">
        <div className="amll-toggle-row-group">
          <label className="amll-switch-row">
            <span>{t('player.bgStaticMode')}</span>
            <input
              type="checkbox"
              checked={staticBg}
              onChange={(e) => setStaticBg(e.target.checked)}
            />
          </label>
          <label className="amll-switch-row">
            <span>{t('player.lyricBlurEffect')}</span>
            <input
              type="checkbox"
              checked={lyricBlur}
              onChange={(e) => setLyricBlur(e.target.checked)}
            />
          </label>
          <label className="amll-switch-row">
            <span>{t('player.lyricSpringEffect')}</span>
            <input
              type="checkbox"
              checked={lyricSpring}
              onChange={(e) => setLyricSpring(e.target.checked)}
            />
          </label>
        </div>
      </div>

      <div className="amll-popover-footer">
        {downloadHref && (
          <a className="amll-secondary-pill-btn amll-full-width" href={downloadHref} download>
            <span className="material-icons" aria-hidden="true">download</span>
            <span>{t('player.saveFileTooltip')}</span>
          </a>
        )}
        <div className="amll-legal-links">
          <a
            href="https://github.com/Si-Jiu/class-song-request"
            target="_blank"
            rel="noopener noreferrer"
          >
            {t('footer.source')}
          </a>
          <a href="/LICENSE.txt" target="_blank" rel="noopener noreferrer">
            {t('footer.license')}
          </a>
          <a href="/THIRD_PARTY_NOTICES.txt" target="_blank" rel="noopener noreferrer">
            {t('footer.notices')}
          </a>
        </div>
      </div>
    </div>
  );
}
