import { confirm } from 'mdui/functions/confirm.js';
import { snackbar } from 'mdui/functions/snackbar.js';
import {
  approveSongApi,
  deleteSongApi,
  loadAdminSettings,
  loginAdminApi,
  logoutAdminApi,
  retrySongApi,
  updateAdminSettingsApi,
} from '../api.js';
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

export function mountAdminView(container, callbacks) {
  if (!state.isAdmin) {
    renderLoginView(container, callbacks);
    return;
  }

  renderDashboardShell(container, callbacks);
  if (!state.diagnostics) {
    loadAdminSettings().catch(() => {});
  }
}

function renderLoginView(container, callbacks) {
  container.innerHTML = `
    <div class="admin-login-wrap">
      <mdui-card variant="elevated" class="admin-login-card">
        <div class="admin-login-header">
          <div class="admin-login-icon">
            <mdui-icon name="admin_panel_settings"></mdui-icon>
          </div>
          <div>
            <h1 class="page-title" style="font-size:1.375rem; margin:0;">管理员审核登录</h1>
            <p class="page-subtitle" style="margin:2px 0 0;">班级 IT Helper 专属后台</p>
          </div>
        </div>

        ${state.usingDefaultPassword ? `
          <div class="default-pw-alert">
            <mdui-icon name="info_outline" style="font-size:18px; flex-shrink:0;"></mdui-icon>
            <span>当前正使用默认初始密码（<code>admin123</code>），建议登录后尽快通过环境变量 <code>ADMIN_PASSWORD</code> 修改。</span>
          </div>
        ` : ''}

        <form id="admin-login-form" class="form-stack">
          <mdui-text-field
            id="admin-password-input"
            variant="outlined"
            type="password"
            toggle-password
            label="管理员密码"
            placeholder="请输入管理员密码"
            icon="lock_outline"
            required
          ></mdui-text-field>
          <mdui-button id="admin-login-submit" type="submit" variant="filled" full-width icon="login">
            登录管理后台
          </mdui-button>
        </form>
      </mdui-card>
    </div>
  `;

  const form = container.querySelector('#admin-login-form');
  const pwInput = container.querySelector('#admin-password-input');
  const submitBtn = container.querySelector('#admin-login-submit');

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const password = (pwInput.value || '').trim();
    if (!password) {
      snackbar({ message: '请输入管理员密码', placement: 'top' });
      pwInput.focus();
      return;
    }
    submitBtn.loading = true;
    submitBtn.disabled = true;
    try {
      await loginAdminApi(password);
      snackbar({ message: '已登录审核管理后台', placement: 'top' });
      mountAdminView(container, callbacks);
    } catch (err) {
      snackbar({ message: err.message || '密码错误', placement: 'top' });
    } finally {
      submitBtn.loading = false;
      submitBtn.disabled = false;
    }
  });
}

function renderDashboardShell(container, callbacks) {
  container.innerHTML = `
    <div class="admin-top-bar">
      <div>
        <h1 class="page-title">审核与曲库管理</h1>
        <p class="page-subtitle">批准后自动调用 yt-dlp 下载并转码到班级曲库目录。</p>
      </div>
      <mdui-button variant="outlined" icon="logout" id="admin-logout-btn">退出登录</mdui-button>
    </div>

    ${state.usingDefaultPassword ? `
      <div class="default-pw-alert">
        <mdui-icon name="warning_amber" style="font-size:18px; flex-shrink:0;"></mdui-icon>
        <span>安全提示：当前使用的是默认密码 <code>admin123</code>。部署在校园内网时，请在 <code>.env</code> 中修改 <code>ADMIN_PASSWORD</code> 并重启容器。</span>
      </div>
    ` : ''}

    <div class="admin-summary-strip" id="admin-summary-strip"></div>

    <mdui-tabs id="admin-sub-tabs" value="${escapeHtml(state.adminTab)}">
      <mdui-tab value="pending" icon="pending_actions">
        待审核 (<span id="admin-tab-pending-count">${state.counts.pending || 0}</span>)
      </mdui-tab>
      <mdui-tab value="manage" icon="playlist_play">
        全部任务
      </mdui-tab>
      <mdui-tab value="settings" icon="tune">
        系统设置
      </mdui-tab>
    </mdui-tabs>

    <div id="admin-tab-body" style="margin-top: 16px;"></div>
  `;

  container.querySelector('#admin-logout-btn').addEventListener('click', async () => {
    await logoutAdminApi();
    snackbar({ message: '已退出管理员登录', placement: 'top' });
    mountAdminView(container, callbacks);
  });

  const tabs = container.querySelector('#admin-sub-tabs');
  tabs.addEventListener('change', () => {
    if (!tabs.value) return;
    state.adminTab = tabs.value;
    renderAdminActiveSubTab(container, callbacks);
  });

  renderAdminSummary(container);
  renderAdminActiveSubTab(container, callbacks);
}

export function renderAdminSummary(container) {
  if (!state.isAdmin) return;
  const strip = container.querySelector('#admin-summary-strip');
  if (!strip) return;

  const activeCount = (state.counts.queued || 0) + (state.counts.downloading || 0);
  strip.innerHTML = `
    <div class="summary-tile">
      <div class="summary-tile-value">${state.counts.pending || 0}</div>
      <div class="summary-tile-label">待审核</div>
    </div>
    <div class="summary-tile">
      <div class="summary-tile-value">${activeCount}</div>
      <div class="summary-tile-label">排队 / 下载中</div>
    </div>
    <div class="summary-tile">
      <div class="summary-tile-value">${state.counts.completed || 0}</div>
      <div class="summary-tile-label">已入库</div>
    </div>
    <div class="summary-tile">
      <div class="summary-tile-value">${state.counts.failed || 0}</div>
      <div class="summary-tile-label">下载失败</div>
    </div>
  `;

  const tabCountEl = container.querySelector('#admin-tab-pending-count');
  if (tabCountEl) {
    tabCountEl.textContent = String(state.counts.pending || 0);
  }
}

export function renderAdminActiveSubTab(container, callbacks) {
  if (!state.isAdmin) return;
  renderAdminSummary(container);
  const body = container.querySelector('#admin-tab-body');
  if (!body) return;

  if (state.adminTab === 'pending') {
    renderPendingTab(body, callbacks);
  } else if (state.adminTab === 'manage') {
    renderManageTab(body, callbacks);
  } else {
    renderSettingsTab(body);
  }
}

function renderPendingTab(body, { onOpenRejectDialog }) {
  const pendingSongs = state.songs.filter((s) => s.status === 'pending');

  if (pendingSongs.length === 0) {
    body.innerHTML = `
      <div class="empty-state">
        <mdui-icon name="done_all"></mdui-icon>
        <p>太棒了，目前没有待审核的点歌请求！</p>
      </div>
    `;
    return;
  }

  const defaultFmt = state.settings.default_format || 'mp3';

  body.innerHTML = `
    <div class="song-list" id="admin-pending-list">
      ${pendingSongs.map((song) => {
        const dur = formatDuration(song.duration);
        const thumb = escapeHtml(song.thumbnail || FALLBACK_COVER);
        const selFmt = song.format || defaultFmt;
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
                  <span class="status-pill status-pending">
                    <mdui-icon name="schedule"></mdui-icon>
                    <span>待审核</span>
                  </span>
                </div>
                <div class="song-meta-line">
                  <span class="platform-tag">${escapeHtml(song.platform || '媒体')}</span>
                  ${song.artist ? `<span>${escapeHtml(song.artist)}</span>` : ''}
                  <span>点歌人：${escapeHtml(song.requester)}</span>
                  <span>${escapeHtml(formatRelativeTime(song.created_at))}</span>
                </div>
                ${song.message ? `<p class="song-message">“${escapeHtml(song.message)}”</p>` : ''}
              </div>
            </div>

            <div class="song-actions-row">
              <mdui-button variant="text" icon="open_in_new" href="${escapeHtml(song.url)}" target="_blank" rel="noopener noreferrer">
                打开原链接
              </mdui-button>
              <mdui-select
                variant="outlined"
                label="下载格式"
                class="admin-format-select"
                value="${escapeHtml(selFmt)}"
                data-format-select="${song.id}"
              >
                <mdui-menu-item value="mp3">MP3 音频</mdui-menu-item>
                <mdui-menu-item value="m4a">M4A 音频</mdui-menu-item>
                <mdui-menu-item value="mp4">MP4 视频</mdui-menu-item>
              </mdui-select>
              <mdui-button variant="outlined" icon="close" data-reject-id="${song.id}">
                拒绝
              </mdui-button>
              <mdui-button variant="filled" icon="check" data-approve-id="${song.id}">
                批准并下载
              </mdui-button>
            </div>
          </mdui-card>
        `;
      }).join('')}
    </div>
  `;

  bindCoverFallbacks(body);

  body.querySelectorAll('[data-approve-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = Number(btn.dataset.approveId);
      const selectEl = body.querySelector(`[data-format-select="${id}"]`);
      const chosenFormat = selectEl?.value || defaultFmt;
      btn.loading = true;
      btn.disabled = true;
      try {
        const song = await approveSongApi(id, chosenFormat);
        snackbar({ message: `已批准《${song.title}》，开始后台下载 (${chosenFormat.toUpperCase()})`, placement: 'top' });
      } catch (err) {
        snackbar({ message: err.message || '批准失败', placement: 'top' });
        btn.loading = false;
        btn.disabled = false;
      }
    });
  });

  body.querySelectorAll('[data-reject-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = Number(btn.dataset.rejectId);
      const song = state.songs.find((s) => s.id === id);
      if (song) onOpenRejectDialog(song);
    });
  });
}

function renderLyricsBadge(song) {
  if (song.status !== 'completed') return '';
  const st = song.lyrics_status || 'none';
  if (st === 'none') {
    return '<span class="lyrics-admin-badge is-none">未配歌词</span>';
  }
  const srcMap = {
    qq: 'QQ',
    netease: '网易',
    kugou: '酷狗',
    lrclib: 'LRCLIB',
    upload: '本地',
  };
  const src = srcMap[song.lyrics_source] || song.lyrics_source || '';
  if (st === 'instrumental') {
    return `<span class="lyrics-admin-badge is-found">纯音乐${src ? ` · ${escapeHtml(src)}` : ''}</span>`;
  }
  const kind = song.lyrics_is_syllable ? '逐字' : song.lyrics_is_synced ? '逐行' : '文本';
  return `<span class="lyrics-admin-badge is-found">${kind}${src ? ` · ${escapeHtml(src)}` : ''}</span>`;
}

function renderManageTab(body, { onPlaySong, onOpenErrorDialog, onOpenLyricsDialog }) {
  const nonPending = state.songs.filter((s) => s.status !== 'pending');

  if (nonPending.length === 0) {
    body.innerHTML = `
      <div class="empty-state">
        <mdui-icon name="playlist_play--outlined"></mdui-icon>
        <p>暂无已审核或下载中的历史任务</p>
      </div>
    `;
    return;
  }

  body.innerHTML = `
    <div class="song-list" id="admin-manage-list">
      ${nonPending.map((song) => {
        const meta = statusMeta(song);
        const thumb = escapeHtml(song.thumbnail || FALLBACK_COVER);
        const dur = formatDuration(song.duration);
        const size = formatFileSize(song.file_size);
        const isQueued = song.status === 'queued';
        const isDownloading = song.status === 'downloading';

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
                  <span>点歌人：${escapeHtml(song.requester)}</span>
                  <span>格式：${escapeHtml(formatLabel(song.format))}</span>
                  ${size ? `<span>${escapeHtml(size)}</span>` : ''}
                  <span>${escapeHtml(formatRelativeTime(song.created_at))}</span>
                  ${renderLyricsBadge(song)}
                </div>
                ${song.reject_reason ? `
                  <div class="song-reject-note">
                    <mdui-icon name="info_outline"></mdui-icon>
                    <span>拒绝理由：${escapeHtml(song.reject_reason)}</span>
                  </div>
                ` : ''}
              </div>
            </div>

            ${(isQueued || isDownloading) ? `
              <div class="progress-strip">
                <div class="progress-caption">
                  <span data-song-progress-text="${song.id}">${escapeHtml(song.progress_text || '处理中...')}</span>
                  <span>${escapeHtml(formatLabel(song.format))}</span>
                </div>
                ${isQueued
                  ? `<mdui-linear-progress data-song-progress="${song.id}"></mdui-linear-progress>`
                  : `<mdui-linear-progress data-song-progress="${song.id}" max="100" value="${Number(song.progress || 0)}"></mdui-linear-progress>`}
              </div>
            ` : ''}

            <div class="song-actions-row">
              ${song.status === 'completed' ? `
                <mdui-button variant="tonal" icon="play_arrow" data-play-song-id="${song.id}">试听</mdui-button>
                <mdui-button variant="tonal" icon="lyrics--outlined" data-lyrics-song-id="${song.id}">歌词管理</mdui-button>
                <mdui-button variant="outlined" icon="download" href="/api/songs/${song.id}/file?download=1">下载</mdui-button>
              ` : ''}
              ${song.status === 'failed' && song.error_message ? `
                <mdui-button variant="text" icon="bug_report" data-error-song-id="${song.id}">查看错误</mdui-button>
              ` : ''}
              ${(song.status === 'failed' || song.status === 'rejected') ? `
                <mdui-button variant="tonal" icon="refresh" data-retry-song-id="${song.id}">重新下载</mdui-button>
              ` : ''}
              <mdui-button
                variant="text"
                icon="delete_outline"
                data-delete-song-id="${song.id}"
                ${isDownloading ? 'disabled' : ''}
              >
                删除
              </mdui-button>
            </div>
          </mdui-card>
        `;
      }).join('')}
    </div>
  `;

  bindCoverFallbacks(body);

  body.querySelectorAll('[data-play-song-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = Number(btn.dataset.playSongId);
      const song = state.songs.find((s) => s.id === id);
      if (song) onPlaySong(song);
    });
  });

  body.querySelectorAll('[data-lyrics-song-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = Number(btn.dataset.lyricsSongId);
      const song = state.songs.find((s) => s.id === id);
      if (song) onOpenLyricsDialog?.(song);
    });
  });

  body.querySelectorAll('[data-error-song-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = Number(btn.dataset.errorSongId);
      const song = state.songs.find((s) => s.id === id);
      if (song) onOpenErrorDialog(song);
    });
  });

  body.querySelectorAll('[data-retry-song-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = Number(btn.dataset.retrySongId);
      btn.loading = true;
      btn.disabled = true;
      try {
        await retrySongApi(id);
        snackbar({ message: '已重新加入下载队列', placement: 'top' });
      } catch (err) {
        snackbar({ message: err.message || '重试失败', placement: 'top' });
        btn.loading = false;
        btn.disabled = false;
      }
    });
  });

  body.querySelectorAll('[data-delete-song-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = Number(btn.dataset.deleteSongId);
      const song = state.songs.find((s) => s.id === id);
      if (!song) return;
      try {
        await confirm({
          headline: '删除点歌记录？',
          description: `将删除《${song.title}》的记录${song.file_name ? '及服务器本地媒体文件' : ''}，此操作不可恢复。`,
          confirmText: '确认删除',
          cancelText: '取消',
        });
      } catch {
        return;
      }
      try {
        await deleteSongApi(id, true);
        snackbar({ message: '已删除记录与本地文件', placement: 'top' });
      } catch (err) {
        snackbar({ message: err.message || '删除失败', placement: 'top' });
      }
    });
  });
}

function renderSettingsTab(body) {
  const s = state.settings;
  const diag = state.diagnostics;

  body.innerHTML = `
    <mdui-card variant="outlined" class="settings-panel-card">
      <form id="admin-settings-form" class="form-stack">
        <h2 class="section-title" style="margin-bottom: 4px;">点歌台配置</h2>

        <mdui-text-field
          id="set-class-name"
          variant="outlined"
          label="班级点歌台名称"
          value="${escapeHtml(s.class_name || '')}"
          maxlength="40"
          required
        ></mdui-text-field>

        <mdui-text-field
          id="set-announcement"
          variant="outlined"
          label="首页公告栏"
          value="${escapeHtml(s.announcement || '')}"
          maxlength="300"
          rows="2"
        ></mdui-text-field>

        <div class="two-col-fields">
          <mdui-select id="set-default-format" variant="outlined" label="默认下载格式" value="${escapeHtml(s.default_format || 'mp3')}">
            <mdui-menu-item value="mp3">MP3 音频</mdui-menu-item>
            <mdui-menu-item value="m4a">M4A 音频</mdui-menu-item>
            <mdui-menu-item value="mp4">MP4 视频（≤1080p）</mdui-menu-item>
          </mdui-select>

          <mdui-select id="set-audio-quality" variant="outlined" label="音频比特率（kbps）" value="${escapeHtml(s.audio_quality || '192')}">
            <mdui-menu-item value="128">128 kbps（省空间）</mdui-menu-item>
            <mdui-menu-item value="192">192 kbps（均衡推荐）</mdui-menu-item>
            <mdui-menu-item value="320">320 kbps（高音质）</mdui-menu-item>
          </mdui-select>
        </div>

        <mdui-text-field
          id="set-max-duration"
          variant="outlined"
          type="number"
          min="0"
          max="7200"
          label="建议单曲最大时长（秒，0 表示不提示限制）"
          value="${escapeHtml(String(s.max_duration_sec ?? 600))}"
        ></mdui-text-field>

        <div class="switch-row">
          <div>
            <div class="switch-label-title">开放新点歌提交</div>
            <div class="switch-label-desc">关闭后同学们只能查看点歌单与已下载曲库</div>
          </div>
          <mdui-switch id="set-allow-submissions" ${s.allow_submissions ? 'checked' : ''}></mdui-switch>
        </div>

        <div class="switch-row">
          <div>
            <div class="switch-label-title">允许同学公开试听与下载曲库</div>
            <div class="switch-label-desc">关闭后仅管理员登录后可试听或下载文件</div>
          </div>
          <mdui-switch id="set-public-preview" ${s.public_preview ? 'checked' : ''}></mdui-switch>
        </div>

        <div class="switch-row">
          <div>
            <div class="switch-label-title">下载完成后自动匹配歌词</div>
            <div class="switch-label-desc">关闭后仅由管理员在后台手动搜索或导入本地歌词</div>
          </div>
          <mdui-switch id="set-auto-fetch-lyrics" ${s.auto_fetch_lyrics !== false ? 'checked' : ''}></mdui-switch>
        </div>

        <div class="submit-row" style="justify-content: flex-end;">
          <mdui-button id="save-settings-btn" type="submit" variant="filled" icon="save">保存设置</mdui-button>
        </div>
      </form>
    </mdui-card>

    <mdui-card variant="outlined" class="settings-panel-card">
      <h2 class="section-title">运行环境状态</h2>
      <div class="diag-grid" id="admin-diag-grid">
        <div class="diag-item">
          <div class="diag-key">yt-dlp 版本</div>
          <div class="diag-val">${escapeHtml(diag?.yt_dlp_version || '加载中...')}</div>
        </div>
        <div class="diag-item">
          <div class="diag-key">ffmpeg 转码器</div>
          <div class="diag-val">${diag ? (diag.ffmpeg_available ? '已就绪' : '未检测到') : '加载中...'}</div>
        </div>
        <div class="diag-item">
          <div class="diag-key">cookies.txt 凭据</div>
          <div class="diag-val">${diag ? (diag.cookies_exists ? '已挂载生效' : '未配置（可选）') : '加载中...'}</div>
        </div>
        <div class="diag-item">
          <div class="diag-key">曲库本地存储</div>
          <div class="diag-val">${diag ? `${diag.download_count} 个文件 · ${escapeHtml(formatFileSize(diag.download_total_bytes) || '0 B')}` : '加载中...'}</div>
        </div>
      </div>
    </mdui-card>
  `;

  const form = body.querySelector('#admin-settings-form');
  const saveBtn = body.querySelector('#save-settings-btn');

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const className = (body.querySelector('#set-class-name').value || '').trim();
    const announcement = (body.querySelector('#set-announcement').value || '').trim();
    const defaultFormat = body.querySelector('#set-default-format').value;
    const audioQuality = body.querySelector('#set-audio-quality').value;
    const maxDuration = Number(body.querySelector('#set-max-duration').value || 600);
    const allowSubmissions = Boolean(body.querySelector('#set-allow-submissions').checked);
    const publicPreview = Boolean(body.querySelector('#set-public-preview').checked);
    const autoFetchLyrics = Boolean(body.querySelector('#set-auto-fetch-lyrics').checked);

    if (!className) {
      snackbar({ message: '班级点歌台名称不能为空', placement: 'top' });
      return;
    }

    saveBtn.loading = true;
    saveBtn.disabled = true;
    try {
      await updateAdminSettingsApi({
        class_name: className,
        announcement,
        default_format: defaultFormat,
        audio_quality: audioQuality,
        max_duration_sec: Math.max(0, Math.min(7200, Math.floor(maxDuration || 0))),
        allow_submissions: allowSubmissions,
        public_preview: publicPreview,
        auto_fetch_lyrics: autoFetchLyrics,
      });
      snackbar({ message: '系统设置已保存并实时同步', placement: 'top' });
    } catch (err) {
      snackbar({ message: err.message || '保存设置失败', placement: 'top' });
    } finally {
      saveBtn.loading = false;
      saveBtn.disabled = false;
    }
  });
}
