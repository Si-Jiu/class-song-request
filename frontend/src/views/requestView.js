import { snackbar } from 'mdui/functions/snackbar.js';
import { probeUrlApi, submitSongApi } from '../api.js';
import { localizeAnnouncement, localizeClassName, t } from '../i18n/index.js';
import { state } from '../state.js';
import {
  bindCoverFallbacks,
  escapeHtml,
  FALLBACK_COVER,
  formatDuration,
  formatRelativeTime,
  songCoverUrl,
  statusMeta,
} from '../utils.js';

const REQUESTER_KEY = 'class_jukebox_requester';

export function mountRequestView(container, { onNavigate }) {
  const savedRequester = localStorage.getItem(REQUESTER_KEY) || '';
  const paused = !state.settings.allow_submissions;
  const className = localizeClassName(state.settings.class_name);
  const announcement = localizeAnnouncement(state.settings.announcement);
  const defaultFmt = (state.settings.default_format || 'mp3').toUpperCase();

  container.innerHTML = `
    <header class="page-header">
      <h1 class="page-title" id="request-page-title">${escapeHtml(className)}</h1>
      <p class="page-subtitle" id="request-page-announcement">${escapeHtml(announcement)}</p>
    </header>

    ${paused ? `
      <div class="paused-banner" id="submissions-paused-banner">
        <mdui-icon name="pause_circle_outline"></mdui-icon>
        <span>${escapeHtml(t('request.pausedBanner'))}</span>
      </div>
    ` : ''}

    <section class="request-card" aria-label="${escapeHtml(t('request.formAria'))}">
      <form id="song-request-form" class="form-stack" novalidate>
        <div class="url-input-row">
          <mdui-text-field
            id="req-url"
            variant="outlined"
            type="url"
            label="${escapeHtml(t('request.urlLabel'))}"
            placeholder="${escapeHtml(t('request.urlPlaceholder'))}"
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
            ${escapeHtml(t('request.probeBtn'))}
          </mdui-button>
        </div>

        <div id="probe-preview-container" class="hidden"></div>

        <div class="two-col-fields">
          <mdui-text-field
            id="req-title"
            variant="outlined"
            label="${escapeHtml(t('request.titleLabel'))}"
            placeholder="${escapeHtml(t('request.titlePlaceholder'))}"
            icon="audiotrack"
            maxlength="200"
            ${paused ? 'disabled' : ''}
          ></mdui-text-field>

          <mdui-text-field
            id="req-requester"
            variant="outlined"
            label="${escapeHtml(t('request.requesterLabel'))}"
            placeholder="${escapeHtml(t('request.requesterPlaceholder'))}"
            icon="person"
            value="${escapeHtml(savedRequester)}"
            maxlength="32"
            ${paused ? 'disabled' : ''}
          ></mdui-text-field>
        </div>

        <mdui-text-field
          id="req-message"
          variant="outlined"
          label="${escapeHtml(t('request.messageLabel'))}"
          placeholder="${escapeHtml(t('request.messagePlaceholder'))}"
          icon="chat_bubble_outline"
          maxlength="120"
          counter
          ${paused ? 'disabled' : ''}
        ></mdui-text-field>

        <div class="submit-row">
          <span class="supported-hint">
            ${escapeHtml(t('request.supportedHint', { format: defaultFmt }))}
          </span>
          <mdui-button
            id="req-submit-btn"
            type="submit"
            variant="filled"
            icon="send"
            ${paused ? 'disabled' : ''}
          >
            ${escapeHtml(t('request.submitBtn'))}
          </mdui-button>
        </div>
      </form>
    </section>

    <div class="section-header-row">
      <h2 class="section-title">${escapeHtml(t('request.recentTitle'))}</h2>
      <mdui-button variant="text" end-icon="arrow_forward" id="goto-queue-btn">${escapeHtml(t('request.viewAllQueue'))}</mdui-button>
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
    const noFormats = probedMeta.has_formats === false || probedMeta.format_count === 0;

    previewContainer.classList.remove('hidden');
    previewContainer.innerHTML = `
      <div class="probe-preview-box">
        <img
          class="probe-preview-thumb"
          src="${escapeHtml(probedMeta.thumbnail || FALLBACK_COVER)}"
          alt="${escapeHtml(t('player.coverAlt'))}"
          referrerpolicy="no-referrer"
          data-cover-img
        />
        <div class="probe-preview-info">
          <div class="probe-preview-title">${escapeHtml(probedMeta.title || t('request.probeDetected'))}</div>
          <div class="probe-preview-meta">
            <span class="platform-tag">${escapeHtml(probedMeta.platform || t('request.probeMediaFallback'))}</span>
            ${probedMeta.artist ? `<span>${escapeHtml(probedMeta.artist)}</span>` : ''}
            ${dur ? `<span>${escapeHtml(t('request.probeDuration', { duration: dur }))}</span>` : ''}
          </div>
        </div>
      </div>
      ${overLimit ? `
        <div class="duration-warning" style="margin-top:8px;">
          <mdui-icon name="info_outline"></mdui-icon>
          <span>${escapeHtml(t('request.probeOverLimit', { maxDuration: formatDuration(maxDur) }))}</span>
        </div>
      ` : ''}
      ${noFormats ? `
        <div class="duration-warning" style="margin-top:8px;" data-no-formats-warning>
          <mdui-icon name="warning"></mdui-icon>
          <span>${escapeHtml(t('request.probeNoFormatsWarning'))}</span>
        </div>
      ` : ''}
    `;
    bindCoverFallbacks(previewContainer);
  }

  async function handleProbe() {
    const rawUrl = (urlInput.value || '').trim();
    if (!rawUrl) {
      snackbar({ message: t('request.enterUrlFirst'), placement: 'top' });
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
      snackbar({ message: t('request.probeSuccess'), placement: 'top' });
    } catch (err) {
      snackbar({ message: err.message || t('request.probeFailed'), placement: 'top' });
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
      snackbar({ message: t('request.submissionsPausedToast'), placement: 'top' });
      return;
    }

    const url = (urlInput.value || '').trim();
    const requester = (requesterInput.value || '').trim();
    const title = (titleInput.value || '').trim();
    const message = (messageInput.value || '').trim();

    if (!url) {
      snackbar({ message: t('request.urlRequired'), placement: 'top' });
      urlInput.focus();
      return;
    }
    if (!requester) {
      snackbar({ message: t('request.requesterRequired'), placement: 'top' });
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
        message: t('request.submittedToast', { title: song.title }),
        action: t('request.viewQueueAction'),
        placement: 'top',
        onActionClick: () => onNavigate('queue'),
      });
    } catch (err) {
      snackbar({ message: err.message || t('request.submitFailed'), placement: 'top' });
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
  if (titleEl) titleEl.textContent = localizeClassName(state.settings.class_name);
  if (annEl) annEl.textContent = localizeAnnouncement(state.settings.announcement);

  const recent = state.songs.slice(0, 5);
  if (recent.length === 0) {
    listEl.innerHTML = `
      <div class="empty-state">
        <mdui-icon name="music_note--outlined"></mdui-icon>
        <p>${escapeHtml(t('request.emptyRecent'))}</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = recent
    .map((song) => {
      const meta = statusMeta(song);
      const thumb = escapeHtml(songCoverUrl(song));
      const byline = t('common.requestedBy', { requester: song.requester });
      return `
        <div class="compact-song-row">
          <img class="compact-thumb" src="${thumb}" alt="${escapeHtml(t('common.coverAlt'))}" referrerpolicy="no-referrer" data-cover-img />
          <div class="compact-info">
            <div class="compact-title">${escapeHtml(song.title)}</div>
            <div class="compact-sub">
              ${escapeHtml(byline)} · ${escapeHtml(song.platform || t('common.media'))} · ${escapeHtml(formatRelativeTime(song.created_at))}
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
