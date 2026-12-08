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
      <h1 class="page-title">班级点歌单</h1>
      <p class="page-subtitle">实时查看每位同学的点歌审核进度、yt-dlp 下载状态与曲库队列。</p>
    </header>

    <div class="toolbar-row">
      <mdui-text-field
        id="queue-search-input"
        class="toolbar-search"
        variant="outlined"
        icon="search"
        placeholder="搜索歌名、歌手、点歌人或留言"
        value="${escapeHtml(state.queueQuery)}"
        clearable
      ></mdui-text-field>

      <div class="filter-group-scroll">
        <mdui-segmented-button-group id="queue-filter-group" selects="single" value="${escapeHtml(state.queueFilter)}">
          <mdui-segmented-button value="all">全部</mdui-segmented-button>
          <mdui-segmented-button value="pending">待审核</mdui-segmented-button>
          <mdui-segmented-button value="active">下载中</mdui-segmented-button>
          <mdui-segmented-button value="completed">已就绪</mdui-segmented-button>
          <mdui-segmented-button value="closed">未通过</mdui-segmented-button>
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
        <p>${state.songs.length === 0 ? '点歌单暂时为空' : '没有符合筛选条件的点歌记录'}</p>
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

      return `
        <mdui-card variant="outlined" class="song-card" data-song-card="${song.id}">
          <div class="song-card-main">
            <div class="song-thumb-wrap">
              <img class="song-thumb" src="${thumb}" alt="封面" referrerpolicy="no-referrer" data-cover-img />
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
                <span class="platform-tag">${escapeHtml(song.platform || '媒体')}</span>
                ${song.artist ? `<span>${escapeHtml(song.artist)}</span>` : ''}
                <span>点歌人：${escapeHtml(song.requester)}</span>
                <span>${escapeHtml(formatRelativeTime(song.created_at))}</span>
                ${song.status === 'completed' ? `<span>${escapeHtml(formatLabel(song.format))}${size ? ` · ${escapeHtml(size)}` : ''}</span>` : ''}
              </div>

              ${song.message ? `<p class="song-message">“${escapeHtml(song.message)}”</p>` : ''}

              ${song.status === 'rejected' && song.reject_reason ? `
                <div class="song-reject-note">
                  <mdui-icon name="info_outline"></mdui-icon>
                  <span>未通过原因：${escapeHtml(song.reject_reason)}</span>
                </div>
              ` : ''}

              ${song.status === 'failed' && song.error_message ? `
                <div class="song-reject-note">
                  <mdui-icon name="warning_amber"></mdui-icon>
                  <span>下载异常：等待管理员重试</span>
                </div>
              ` : ''}
            </div>
          </div>

          ${(isDownloading || isQueued) ? `
            <div class="progress-strip">
              <div class="progress-caption">
                <span data-song-progress-text="${song.id}">${escapeHtml(song.progress_text || (isQueued ? '等待下载...' : '正在下载...'))}</span>
                <span>${escapeHtml(formatLabel(song.format))}</span>
              </div>
              ${isQueued
                ? `<mdui-linear-progress data-song-progress="${song.id}"></mdui-linear-progress>`
                : `<mdui-linear-progress data-song-progress="${song.id}" max="100" value="${Number(song.progress || 0)}"></mdui-linear-progress>`}
            </div>
          ` : ''}

          <div class="song-actions-row">
            <mdui-button variant="text" icon="open_in_new" href="${escapeHtml(song.url)}" target="_blank" rel="noopener noreferrer">
              原链接
            </mdui-button>
            ${song.status === 'completed' && canAccessFile ? `
              <mdui-button variant="tonal" icon="play_arrow" data-play-song-id="${song.id}">
                试听
              </mdui-button>
              <mdui-button variant="outlined" icon="download" href="/api/songs/${song.id}/file?download=1">
                下载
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
