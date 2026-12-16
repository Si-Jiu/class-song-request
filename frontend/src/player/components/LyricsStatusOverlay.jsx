import { getLyricsViewKind } from '../../lyrics/amllAdapter.js';

/**
 * Overlay rendered over AMLL's lyric column when lyrics are loading, instrumental, empty, or plain-text.
 */
export default function LyricsStatusOverlay({
  doc,
  isLoading,
  hideLyricView,
  showTranslation,
  showRomaji,
  t,
}) {
  if (hideLyricView) return null;

  const kind = getLyricsViewKind(doc, isLoading);
  if (kind === 'synced') return null;

  if (kind === 'plain') {
    const lines = Array.isArray(doc?.lines) ? doc.lines : [];
    return (
      <div className="amll-lyrics-status-overlay is-plain">
        <div className="amll-plain-header">
          <span className="amll-plain-badge">{t('lyrics.plainChip')}</span>
        </div>
        <div className="amll-plain-scroll">
          {lines.map((line, idx) => (
            <div
              key={`${idx}-${line.text || ''}`}
              className={`amll-plain-line ${line.alignment === 'right' ? 'is-right' : ''}`}
            >
              <div className="amll-plain-main">{line.text || ''}</div>
              {showRomaji && line.romaji && (
                <div className="amll-plain-sub">{line.romaji}</div>
              )}
              {showTranslation && line.translation && (
                <div className="amll-plain-sub">{line.translation}</div>
              )}
            </div>
          ))}
        </div>
      </div>
    );
  }

  const iconName =
    kind === 'loading' ? 'hourglass_empty' : kind === 'instrumental' ? 'piano' : 'lyrics';
  const iconClass = kind === 'loading' ? 'material-icons' : 'material-icons-outlined';
  const title =
    kind === 'loading'
      ? t('lyrics.loadingTitle')
      : kind === 'instrumental'
        ? t('lyrics.instrumentalTitle')
        : t('lyrics.emptyTitle');
  const desc =
    kind === 'loading'
      ? t('lyrics.loadingDesc')
      : kind === 'instrumental'
        ? t('lyrics.instrumentalDesc')
        : t('lyrics.emptyDesc');

  return (
    <div className="amll-lyrics-status-overlay is-notice" aria-live="polite">
      <div className="amll-lyrics-notice-card">
        <span className={`${iconClass} amll-lyrics-notice-icon`} aria-hidden="true">
          {iconName}
        </span>
        <div className="amll-lyrics-notice-title">{title}</div>
        <div className="amll-lyrics-notice-desc">{desc}</div>
      </div>
    </div>
  );
}
