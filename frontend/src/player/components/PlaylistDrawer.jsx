import { useEffect, useRef, useState } from 'react';
import { FALLBACK_COVER, formatDuration, formatLabel } from '../../utils.js';
import { getSongCoverUrl } from '../coverLoader.js';

const SORT_OPTIONS = [
  { value: 'newest', icon: 'schedule', labelKey: 'player.sortNewest' },
  { value: 'oldest', icon: 'history', labelKey: 'player.sortOldest' },
  { value: 'title', icon: 'sort_by_alpha', labelKey: 'player.sortAlpha' },
];

const MEDIA_FILTERS = [
  { value: 'all', labelKey: 'player.filterAll' },
  { value: 'audio', labelKey: 'player.filterAudio' },
  { value: 'video', labelKey: 'player.filterVideo' },
];

/**
 * Right slide-over frosted-glass playlist drawer with search, filter, sort, and EQ state.
 */
export default function PlaylistDrawer({
  open,
  onClose,
  allSongs,
  visibleSongs,
  currentSongId,
  isPlaying,
  searchQuery,
  onSearchChange,
  mediaFilter,
  onMediaFilterChange,
  sortOrder,
  onSortOrderChange,
  onClearFilters,
  onSelectSong,
  t,
}) {
  const [sortOpen, setSortOpen] = useState(false);
  const scrollRef = useRef(null);
  const sortWrapRef = useRef(null);

  useEffect(() => {
    if (!open) {
      setSortOpen(false);
      return;
    }
    const activeId = currentSongId;
    if (!activeId || !scrollRef.current) return;
    const activeEl = scrollRef.current.querySelector(`[data-song-id="${activeId}"]`);
    if (!activeEl) return;

    const container = scrollRef.current;
    const containerRect = container.getBoundingClientRect();
    const itemRect = activeEl.getBoundingClientRect();
    if (itemRect.top >= containerRect.top && itemRect.bottom <= containerRect.bottom) {
      return;
    }
    const offsetTop = itemRect.top - containerRect.top + container.scrollTop;
    const targetTop = Math.max(0, offsetTop - (container.clientHeight - itemRect.height) / 2);
    container.scrollTo({ top: targetTop, behavior: 'smooth' });
  }, [open, currentSongId]);

  useEffect(() => {
    if (!sortOpen) return undefined;
    const onPointerDown = (e) => {
      if (sortWrapRef.current && !sortWrapRef.current.contains(e.target)) {
        setSortOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [sortOpen]);

  const totalCount = allSongs.length;
  const visibleCount = visibleSongs.length;
  const countText =
    visibleCount === totalCount
      ? t('player.playlistCountSingle', { total: totalCount })
      : t('player.playlistCountFiltered', { visible: visibleCount, total: totalCount });

  const hasFilters = Boolean(searchQuery.trim() || mediaFilter !== 'all');

  return (
    <div
      className={`amll-drawer-backdrop ${open ? 'is-open' : ''}`}
      aria-hidden={!open}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <aside
        id="player-playlist-drawer"
        className={`amll-playlist-drawer ${open ? 'is-open' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={t('player.playlistTitle')}
      >
        <div className="amll-drawer-header">
          <h2 className="amll-drawer-title">{t('player.playlistTitle')}</h2>
          <span className="amll-count-pill">{countText}</span>
          <div className="amll-spacer" />

          <div className="amll-menu-anchor" ref={sortWrapRef}>
            <button
              type="button"
              className={`amll-icon-btn ${sortOpen ? 'is-active' : ''}`}
              onClick={() => setSortOpen((v) => !v)}
              title={t('player.sortTitle')}
              aria-label={t('player.sortTitle')}
              aria-expanded={sortOpen}
            >
              <span className="material-icons" aria-hidden="true">sort</span>
            </button>
            {sortOpen && (
              <div className="amll-dropdown-menu" role="menu">
                {SORT_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={sortOrder === opt.value}
                    className={`amll-dropdown-item ${sortOrder === opt.value ? 'is-selected' : ''}`}
                    onClick={() => {
                      onSortOrderChange(opt.value);
                      setSortOpen(false);
                    }}
                  >
                    <span className="material-icons amll-menu-lead-icon" aria-hidden="true">
                      {opt.icon}
                    </span>
                    <span>{t(opt.labelKey)}</span>
                    {sortOrder === opt.value && (
                      <span className="material-icons amll-check-icon" aria-hidden="true">
                        check
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>

          <button
            type="button"
            className="amll-icon-btn"
            onClick={onClose}
            aria-label={t('player.playlistCloseAria')}
          >
            <span className="material-icons" aria-hidden="true">close</span>
          </button>
        </div>

        <div className="amll-drawer-controls">
          <div className="amll-search-box">
            <span className="material-icons amll-search-icon" aria-hidden="true">search</span>
            <input
              type="search"
              className="amll-search-input"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder={t('player.searchPlaceholder')}
              aria-label={t('player.searchPlaceholder')}
            />
            {searchQuery && (
              <button
                type="button"
                className="amll-search-clear"
                onClick={() => onSearchChange('')}
                aria-label={t('common.close')}
              >
                <span className="material-icons" aria-hidden="true">close</span>
              </button>
            )}
          </div>

          <div className="amll-segmented" role="group" aria-label={t('player.filterAll')}>
            {MEDIA_FILTERS.map((flt) => (
              <button
                key={flt.value}
                type="button"
                className={`amll-seg-btn ${mediaFilter === flt.value ? 'is-active' : ''}`}
                aria-pressed={mediaFilter === flt.value}
                onClick={() => onMediaFilterChange(flt.value)}
              >
                {t(flt.labelKey)}
              </button>
            ))}
          </div>
        </div>

        <div className="amll-drawer-divider" />

        <div className="amll-drawer-scroll" ref={scrollRef}>
          {visibleCount === 0 ? (
            <div className="amll-drawer-empty">
              <span className="material-icons" aria-hidden="true">search_off</span>
              <p>
                {hasFilters ? t('player.playlistEmptyFiltered') : t('player.playlistEmptyLibrary')}
              </p>
              {hasFilters && (
                <button type="button" className="amll-secondary-pill-btn" onClick={onClearFilters}>
                  <span className="material-icons" aria-hidden="true">filter_alt_off</span>
                  <span>{t('player.clearFilterBtn')}</span>
                </button>
              )}
            </div>
          ) : (
            <div className="amll-track-list" role="list">
              {visibleSongs.map((song) => {
                const isActive = song.id === currentSongId;
                const thumbSrc = getSongCoverUrl(song) || song.thumbnail || FALLBACK_COVER;
                const dur = formatDuration(song.duration) || '--:--';
                const subText = [
                  song.artist,
                  t('common.requestedBy', { requester: song.requester }),
                ]
                  .filter(Boolean)
                  .join(' · ');

                return (
                  <button
                    key={song.id}
                    type="button"
                    role="listitem"
                    data-song-id={song.id}
                    className={`amll-track-item ${isActive ? 'is-active' : ''}`}
                    onClick={() => onSelectSong(song)}
                  >
                    <div className="amll-track-thumb-wrap">
                      <img
                        className="amll-track-thumb"
                        src={thumbSrc}
                        alt={t('common.coverAlt')}
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        onError={(e) => {
                          if (e.currentTarget.src !== FALLBACK_COVER) {
                            e.currentTarget.src = FALLBACK_COVER;
                          }
                        }}
                      />
                      {isActive && (
                        <div className="amll-track-playing-overlay" aria-hidden="true">
                          <div className={`amll-eq-bars ${isPlaying ? '' : 'is-paused'}`}>
                            <span />
                            <span />
                            <span />
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="amll-track-info">
                      <div className="amll-track-title">{song.title}</div>
                      <div className="amll-track-sub">{subText}</div>
                    </div>

                    <div className="amll-track-trailing">
                      <span className="amll-track-fmt">{formatLabel(song.format)}</span>
                      <span className="amll-track-dur">{dur}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
