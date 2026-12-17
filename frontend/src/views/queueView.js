import { t } from '../i18n/index.js';
import { state } from '../state.js';
import {
  bindCoverFallbacks,
  escapeHtml,
  FALLBACK_COVER,
  formatDuration,
  formatFileSize,
  formatLabel,
  formatRelativeTime,
  statusMeta,
} from '../utils.js';

function matchesFilter(song, filter) {
  if (filter === 'all') return true;
  if (filter === 'pending') return song.status === 'pending';
  if (filter === 'active') return song.status === 'queued' || song.status === 'downloading';
  if (filter === 'completed') return song.status === 'completed';
  if (filter === 'closed') return song.status === 'rejected' || song.status === 'failed';
  return true;
}

function matchesQuery(song, query) {
  const q = (query || '').trim().toLowerCase();
  if (!q) return true;
  return [song.title, song.artist, song.requester, song.message, song.platform]
    .filter(Boolean)
    .some((field) => String(field).toLowerCase().includes(q));
}

export function mountQueueView(container, { onPlaySong }) {
  container.innerHTML = `
    <header class="page-header">
      <h1 class="page-title">${escapeHtml(t('queue.title'))}</h1>
      <p class="page-subtitle">${escapeHtml(t('queue.subtitle'))}</p>
    </header>

    <div class="toolbar-row">
      <mdui-text-field
        id="queue-search-input"
        class="toolbar-search"
        variant="outlined"
        icon="search"
        placeholder="${escapeHtml(t('queue.searchPlaceholder'))}"
        value="${escapeHtml(state.queueQuery)}"
        clearable
      ></mdui-text-field>

      <div class="filter-group-scroll">
        <mdui-segmented-button-group id="queue-filter-group" selects="single" value="${escapeHtml(state.queueFilter)}">
          <mdui-segmented-button value="all">${escapeHtml(t('queue.filterAll'))}</mdui-segmented-button>
          <mdui-segmented-button value="pending">${escapeHtml(t('queue.filterPending'))}</mdui-segmented-button>
          <mdui-segmented-button value="active">${escapeHtml(t('queue.filterActive'))}</mdui-segmented-button>
          <mdui-segmented-button value="completed">${escapeHtml(t('queue.filterCompleted'))}</mdui-segmented-button>
          <mdui-segmented-button value="closed">${escapeHtml(t('queue.filterClosed'))}</mdui-segmented-button>
        </mdui-segmented-button-group>
      </div>
    </div>

    <div id="queue-list" class="song-list"></div>
  `;

  const searchInput = container.querySelector('#queue-search-input');
  const filterGroup = container.querySelector('#queue-filter-group');

  searchInput.addEventListener('input', () => {
    state.queueQuery = searchInput.value || '';
    renderQueueList(container, { onPlaySong });
  });

  filterGroup.addEventListener('change', () => {
    if (!filterGroup.value) {
      filterGroup.value = state.queueFilter;
      return;
    }
    state.queueFilter = filterGroup.value;
    renderQueueList(container, { onPlaySong });
  });

  renderQueueList(container, { onPlaySong });
}

export function renderQueueList(container, { onPlaySong }) {
  const listEl = container.querySelector('#queue-list');
  if (!listEl) return;

  const filtered = state.songs.filter(
    (song) => matchesFilter(song, state.queueFilter) && matchesQuery(song, state.queueQuery),
  );

  if (filtered.length === 0) {
    listEl.innerHTML = `
      <div class="empty-state">
        <mdui-icon name="queue_music--outlined"></mdui-icon>
        <p>${escapeHtml(state.songs.length === 0 ? t('queue.emptyAll') : t('queue.emptyFiltered'))}</p>
      </div>
    `;
    return;
  }

  const canAccessFile = state.settings.public_preview || state.isAdmin;

  listEl.innerHTML = filtered
    .map((song) => {
      const meta = statusMeta(song);
      const dur = formatDuration(song.duration);
      const size = formatFileSize(song.file_size);
      const thumb = escapeHtml(song.thumbnail || FALLBACK_COVER);
      const isDownloading = song.status === 'downloading';
      const isQueued = song.status === 'queued';
      const hasSourceUrl = /^https?:\/\//i.test(song.url || '');

      return `
        <mdui-card variant="outlined" class="song-card" data-song-card="${song.id}">
          <div class="song-card-main">
            <div class="song-thumb-wrap">
              <img class="song-thumb" src="${thumb}" alt="${escapeHtml(t('common.coverAlt'))}" referrerpolicy="no-referrer" data-cover-img />
              ${dur ? `<span class="song-duration-tag">${escapeHtml(dur)}</span>` : ''}
            </div>

            <div class="song-info">
              <div class="song-title-row">
                <h2 class="song-title">${escapeHtml(song.title)}</h2>
                <span class="status-pill ${meta.cssClass}" data-song-status-pill="${song.id}">
                  <mdui-icon name="${meta.icon}"></mdui-icon>
                  <span>${escapeHtml(meta.label)}</span>
                </span>
              </div>

              <div class="song-meta-line">
                <span class="platform-tag">${escapeHtml(song.platform || t('common.media'))}</span>
                ${song.artist ? `<span>${escapeHtml(song.artist)}</span>` : ''}
                <span>${escapeHtml(t('queue.requesterPrefix', { requester: song.requester }))}</span>
                <span>${escapeHtml(formatRelativeTime(song.created_at))}</span>
                ${song.status === 'completed' ? `<span>${escapeHtml(formatLabel(song.format))}${size ? ` · ${escapeHtml(size)}` : ''}</span>` : ''}
              </div>

              ${song.message ? `<p class="song-message">“${escapeHtml(song.message)}”</p>` : ''}

              ${song.status === 'rejected' && song.reject_reason ? `
                <div class="song-reject-note">
                  <mdui-icon name="info_outline"></mdui-icon>
                  <span>${escapeHtml(t('queue.rejectReasonPrefix', { reason: song.reject_reason }))}</span>
                </div>
              ` : ''}

              ${song.status === 'failed' && song.error_message ? `
                <div class="song-reject-note">
                  <mdui-icon name="warning_amber"></mdui-icon>
                  <span>${escapeHtml(t('queue.downloadErrorHint'))}</span>
                </div>
              ` : ''}
            </div>
          </div>

          ${(isDownloading || isQueued) ? `
            <div class="progress-strip">
              <div class="progress-caption">
                <span data-song-progress-text="${song.id}">${escapeHtml(song.progress_text || (isQueued ? t('queue.waitingDownload') : t('queue.downloadingFallback')))}</span>
                <span>${escapeHtml(formatLabel(song.format))}</span>
              </div>
              ${isQueued
                ? `<mdui-linear-progress data-song-progress="${song.id}"></mdui-linear-progress>`
                : `<mdui-linear-progress data-song-progress="${song.id}" max="100" value="${Number(song.progress || 0)}"></mdui-linear-progress>`}
            </div>
          ` : ''}

          <div class="song-actions-row">
            ${hasSourceUrl ? `
              <mdui-button variant="text" icon="open_in_new" href="${escapeHtml(song.url)}" target="_blank" rel="noopener noreferrer">
                ${escapeHtml(t('queue.sourceLink'))}
              </mdui-button>
            ` : ''}
            ${song.status === 'completed' && canAccessFile ? `
              <mdui-button variant="tonal" icon="play_arrow" data-play-song-id="${song.id}">
                ${escapeHtml(t('queue.preview'))}
              </mdui-button>
              <mdui-button variant="outlined" icon="download" href="/api/songs/${song.id}/file?download=1">
                ${escapeHtml(t('common.download'))}
              </mdui-button>
            ` : ''}
          </div>
        </mdui-card>
      `;
    })
    .join('');

  bindCoverFallbacks(listEl);

  listEl.querySelectorAll('[data-play-song-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = Number(btn.dataset.playSongId);
      const song = state.songs.find((s) => s.id === id);
      if (song) onPlaySong(song);
    });
  });
}
