import { snackbar } from 'mdui/functions/snackbar.js';
import { probeUrlApi, submitSongApi } from '../api.js';
import { state } from '../state.js';
import {
  bindCoverFallbacks,
  escapeHtml,
  FALLBACK_COVER,
  formatDuration,
  formatRelativeTime,
  statusMeta,
} from '../utils.js';

const REQUESTER_KEY = 'class_jukebox_requester';

export function mountRequestView(container, { onNavigate }) {
  const savedRequester = localStorage.getItem(REQUESTER_KEY) || '';
  const paused = !state.settings.allow_submissions;

  container.innerHTML = `
    <header class="page-header">
      <h1 class="page-title" id="request-page-title">${escapeHtml(state.settings.class_name || '班级点歌台')}</h1>
      <p class="page-subtitle" id="request-page-announcement">${escapeHtml(state.settings.announcement || '')}</p>
    </header>

    ${paused ? `
      <div class="paused-banner" id="submissions-paused-banner">
        <mdui-icon name="pause_circle_outline"></mdui-icon>
        <span>管理员当前已暂停接收新的点歌申请，你可以先浏览点歌单或收听已下载曲库。</span>
      </div>
    ` : ''}

    <section class="request-card" aria-label="提交点歌表单">
      <form id="song-request-form" class="form-stack" novalidate>
        <div class="url-input-row">
          <mdui-text-field
            id="req-url"
            variant="outlined"
            type="url"
            label="歌曲或视频链接（必填）"
            placeholder="粘贴 Bilibili、YouTube、SoundCloud 或直链音频/视频地址"
            icon="link"
            clearable
            ${paused ? 'disabled' : ''}
          ></mdui-text-field>
          <mdui-button
            id="req-probe-btn"
            class="probe-btn"
            type="button"
            variant="tonal"
            icon="travel_explore"
            ${paused ? 'disabled' : ''}
          >
            解析信息
          </mdui-button>
        </div>

        <div id="probe-preview-container" class="hidden"></div>

        <div class="two-col-fields">
          <mdui-text-field
            id="req-title"
            variant="outlined"
            label="曲目名称（可自动解析或手动填写）"
            placeholder="例如：晴天 - 周杰伦"
            icon="audiotrack"
            maxlength="200"
            ${paused ? 'disabled' : ''}
          ></mdui-text-field>

          <mdui-text-field
            id="req-requester"
            variant="outlined"
            label="点歌人姓名 / 昵称（必填）"
            placeholder="例如：三班小李"
            icon="person"
            value="${escapeHtml(savedRequester)}"
            maxlength="32"
            ${paused ? 'disabled' : ''}
          ></mdui-text-field>
        </div>

        <mdui-text-field
          id="req-message"
          variant="outlined"
          label="点歌留言 / 祝福语（选填）"
          placeholder="例如：祝全班同学期末顺利！"
          icon="chat_bubble_outline"
          maxlength="120"
          counter
          ${paused ? 'disabled' : ''}
        ></mdui-text-field>

        <div class="submit-row">
          <span class="supported-hint">
            支持 yt-dlp 兼容站点 · 默认转码为 ${escapeHtml((state.settings.default_format || 'mp3').toUpperCase())} · 审核通过后自动下载
          </span>
          <mdui-button
            id="req-submit-btn"
            type="submit"
            variant="filled"
            icon="send"
            ${paused ? 'disabled' : ''}
          >
            提交点歌申请
          </mdui-button>
        </div>
      </form>
    </section>

    <div class="section-header-row">
      <h2 class="section-title">最新动态</h2>
      <mdui-button variant="text" end-icon="arrow_forward" id="goto-queue-btn">查看全部点歌单</mdui-button>
    </div>
    <div id="recent-activity-list" class="song-list"></div>
  `;

  const form = container.querySelector('#song-request-form');
  const urlInput = container.querySelector('#req-url');
  const probeBtn = container.querySelector('#req-probe-btn');
  const titleInput = container.querySelector('#req-title');
  const requesterInput = container.querySelector('#req-requester');
  const messageInput = container.querySelector('#req-message');
  const submitBtn = container.querySelector('#req-submit-btn');
  const previewContainer = container.querySelector('#probe-preview-container');
  const gotoQueueBtn = container.querySelector('#goto-queue-btn');

  let probedMeta = null;

  function renderProbePreview() {
    if (!probedMeta) {
      previewContainer.classList.add('hidden');
      previewContainer.innerHTML = '';
      return;
    }

    const dur = formatDuration(probedMeta.duration);
    const maxDur = Number(state.settings.max_duration_sec || 0);
    const overLimit = maxDur > 0 && probedMeta.duration && probedMeta.duration > maxDur;

    previewContainer.classList.remove('hidden');
    previewContainer.innerHTML = `
      <div class="probe-preview-box">
        <img
          class="probe-preview-thumb"
          src="${escapeHtml(probedMeta.thumbnail || FALLBACK_COVER)}"
          alt="曲目封面"
          referrerpolicy="no-referrer"
          data-cover-img
        />
        <div class="probe-preview-info">
          <div class="probe-preview-title">${escapeHtml(probedMeta.title || '已识别链接')}</div>
          <div class="probe-preview-meta">
            <span class="platform-tag">${escapeHtml(probedMeta.platform || '媒体链接')}</span>
            ${probedMeta.artist ? `<span>${escapeHtml(probedMeta.artist)}</span>` : ''}
            ${dur ? `<span>时长 ${escapeHtml(dur)}</span>` : ''}
          </div>
        </div>
      </div>
      ${overLimit ? `
        <div class="duration-warning" style="margin-top:8px;">
          <mdui-icon name="info_outline"></mdui-icon>
          <span>提示：该曲目时长超过班级建议上限（${escapeHtml(formatDuration(maxDur))}），管理员审核时可能会酌情评估。</span>
        </div>
      ` : ''}
    `;
    bindCoverFallbacks(previewContainer);
  }

  async function handleProbe() {
    const rawUrl = (urlInput.value || '').trim();
    if (!rawUrl) {
      snackbar({ message: '请先输入歌曲或视频链接', placement: 'top' });
      urlInput.focus();
      return;
    }
    probeBtn.loading = true;
    probeBtn.disabled = true;
    try {
      const meta = await probeUrlApi(rawUrl);
      probedMeta = meta;
      if (meta.title && !(titleInput.value || '').trim()) {
        titleInput.value = meta.title;
      }
      renderProbePreview();
      snackbar({ message: '链接信息解析成功', placement: 'top' });
    } catch (err) {
      snackbar({ message: err.message || '链接解析失败，你仍可直接填写歌名并提交', placement: 'top' });
    } finally {
      probeBtn.loading = false;
      probeBtn.disabled = !state.settings.allow_submissions;
    }
  }

  probeBtn.addEventListener('click', handleProbe);

  urlInput.addEventListener('input', () => {
    if (probedMeta && (urlInput.value || '').trim() !== probedMeta.url) {
      probedMeta = null;
      renderProbePreview();
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!state.settings.allow_submissions) {
      snackbar({ message: '管理员已暂停接收新的点歌申请', placement: 'top' });
      return;
    }

    const url = (urlInput.value || '').trim();
    const requester = (requesterInput.value || '').trim();
    const title = (titleInput.value || '').trim();
    const message = (messageInput.value || '').trim();

    if (!url) {
      snackbar({ message: '请输入歌曲或视频链接', placement: 'top' });
      urlInput.focus();
      return;
    }
    if (!requester) {
      snackbar({ message: '请填写你的姓名或昵称', placement: 'top' });
      requesterInput.focus();
      return;
    }

    submitBtn.loading = true;
    submitBtn.disabled = true;
    try {
      localStorage.setItem(REQUESTER_KEY, requester);
      const song = await submitSongApi({
        url,
        title: title || undefined,
        artist: probedMeta?.artist || undefined,
        duration: probedMeta?.duration ?? undefined,
        thumbnail: probedMeta?.thumbnail || undefined,
        requester,
        message,
      });

      urlInput.value = '';
      titleInput.value = '';
      messageInput.value = '';
      probedMeta = null;
      renderProbePreview();

      snackbar({
        message: `已提交《${song.title}》，等待管理员审核`,
        action: '查看点歌单',
        placement: 'top',
        onActionClick: () => onNavigate('queue'),
      });
    } catch (err) {
      snackbar({ message: err.message || '提交失败，请检查链接', placement: 'top' });
    } finally {
      submitBtn.loading = false;
      submitBtn.disabled = !state.settings.allow_submissions;
    }
  });

  gotoQueueBtn.addEventListener('click', () => onNavigate('queue'));
  renderRequestRecentList(container);
}

export function renderRequestRecentList(container) {
  const listEl = container.querySelector('#recent-activity-list');
  if (!listEl) return;

  const titleEl = container.querySelector('#request-page-title');
  const annEl = container.querySelector('#request-page-announcement');
  if (titleEl) titleEl.textContent = state.settings.class_name || '班级点歌台';
  if (annEl) annEl.textContent = state.settings.announcement || '';

  const recent = state.songs.slice(0, 5);
  if (recent.length === 0) {
    listEl.innerHTML = `
      <div class="empty-state">
        <mdui-icon name="music_note--outlined"></mdui-icon>
        <p>还没有同学点歌，快来提交第一首吧！</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = recent
    .map((song) => {
      const meta = statusMeta(song);
      const thumb = escapeHtml(song.thumbnail || FALLBACK_COVER);
      return `
        <div class="compact-song-row">
          <img class="compact-thumb" src="${thumb}" alt="封面" referrerpolicy="no-referrer" data-cover-img />
          <div class="compact-info">
            <div class="compact-title">${escapeHtml(song.title)}</div>
            <div class="compact-sub">
              ${escapeHtml(song.requester)} 点播 · ${escapeHtml(song.platform || '媒体')} · ${escapeHtml(formatRelativeTime(song.created_at))}
            </div>
          </div>
          <span class="status-pill ${meta.cssClass}" data-song-status-pill="${song.id}">
            <mdui-icon name="${meta.icon}"></mdui-icon>
            <span>${escapeHtml(meta.label)}</span>
          </span>
        </div>
      `;
    })
    .join('');

  bindCoverFallbacks(listEl);
}
