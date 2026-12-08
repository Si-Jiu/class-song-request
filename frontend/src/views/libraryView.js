import { state } from '../state.js';
import {
  bindCoverFallbacks,
  escapeHtml,
  FALLBACK_COVER,
  formatDuration,
  formatFileSize,
  formatLabel,
  formatRelativeTime,
} from '../utils.js';

export function mountLibraryView(container, { onNavigate, onPlaySong }) {
  container.innerHTML = `
    <header class="page-header">
      <h1 class="page-title">班级已下载曲库</h1>
      <p class="page-subtitle">所有管理员已审核通过并由 yt-dlp 下载完成的文件都会出现在这里，可直接试听或保存。</p>
    </header>

    <div class="toolbar-row">
      <mdui-text-field
        id="library-search-input"
        class="toolbar-search"
        variant="outlined"
        icon="search"
        placeholder="搜索曲库中的歌曲、歌手或点歌人"
        value="${escapeHtml(state.libraryQuery)}"
        clearable
      ></mdui-text-field>
    </div>

    <div id="library-list" class="song-list"></div>
  `;

  const searchInput = container.querySelector('#library-search-input');
  searchInput.addEventListener('input', () => {
    state.libraryQuery = searchInput.value || '';
    renderLibraryList(container, { onNavigate, onPlaySong });
  });

  renderLibraryList(container, { onNavigate, onPlaySong });
}

export function renderLibraryList(container, { onNavigate, onPlaySong }) {
  const listEl = container.querySelector('#library-list');
  if (!listEl) return;

  const q = (state.libraryQuery || '').trim().toLowerCase();
  const completed = state.songs.filter((song) => {
    if (song.status !== 'completed') return false;
    if (!q) return true;
    return [song.title, song.artist, song.requester, song.message, song.platform]
      .filter(Boolean)
      .some((f) => String(f).toLowerCase().includes(q));
  });

  if (completed.length === 0) {
    listEl.innerHTML = `
      <div class="empty-state">
        <mdui-icon name="library_music--outlined"></mdui-icon>
        <p>${q ? '曲库中没有找到匹配的歌曲' : '班级曲库还没有已下载完成的歌曲'}</p>
        ${!q ? `<mdui-button variant="tonal" icon="add" id="library-goto-request">去点一首歌</mdui-button>` : ''}
      </div>
    `;
    const btn = listEl.querySelector('#library-goto-request');
    if (btn) btn.addEventListener('click', () => onNavigate('request'));
    return;
  }

  const canAccessFile = state.settings.public_preview || state.isAdmin;

  listEl.innerHTML = completed
    .map((song) => {
      const thumb = escapeHtml(song.thumbnail || FALLBACK_COVER);
      const dur = formatDuration(song.duration);
      const size = formatFileSize(song.file_size);
      const isVideo = (song.format || '').toLowerCase() === 'mp4';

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
                <span class="status-pill status-completed">
                  <mdui-icon name="check_circle"></mdui-icon>
                  <span>${escapeHtml(formatLabel(song.format))}</span>
                </span>
              </div>

              <div class="song-meta-line">
                <span class="platform-tag">${escapeHtml(song.platform || '媒体')}</span>
                ${song.artist ? `<span>${escapeHtml(song.artist)}</span>` : ''}
                <span>由 ${escapeHtml(song.requester)} 点播</span>
                ${size ? `<span>${escapeHtml(size)}</span>` : ''}
                <span>完成于 ${escapeHtml(formatRelativeTime(song.completed_at || song.created_at))}</span>
              </div>

              ${song.message ? `<p class="song-message">“${escapeHtml(song.message)}”</p>` : ''}
            </div>
          </div>

          <div class="song-actions-row">
            ${canAccessFile ? `
              <mdui-button variant="filled" icon="${isVideo ? 'smart_display' : 'play_arrow'}" data-play-song-id="${song.id}">
                ${isVideo ? '播放视频' : '播放试听'}
              </mdui-button>
              <mdui-button variant="outlined" icon="download" href="/api/songs/${song.id}/file?download=1">
                保存文件
              </mdui-button>
            ` : `
              <span class="supported-hint">管理员已开启仅限后台下载模式</span>
            `}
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
