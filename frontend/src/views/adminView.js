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
  uploadSongApi,
} from '../api.js';
import { t } from '../i18n/index.js';
import { state } from '../state.js';
import { AUDIO_UPLOAD_ACCEPT, shouldRefreshUploadTab, validateUploadForm } from '../uploadForm.js';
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

const KNOWN_PROVIDERS = new Set(['qq', 'netease', 'kugou', 'lrclib', 'upload']);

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
            <h1 class="page-title" style="font-size:1.375rem; margin:0;">${escapeHtml(t('admin.loginTitle'))}</h1>
            <p class="page-subtitle" style="margin:2px 0 0;">${escapeHtml(t('admin.loginSubtitle'))}</p>
          </div>
        </div>

        ${state.usingDefaultPassword ? `
          <div class="default-pw-alert">
            <mdui-icon name="info_outline" style="font-size:18px; flex-shrink:0;"></mdui-icon>
            <span>${t('admin.loginDefaultPwAlert')}</span>
          </div>
        ` : ''}

        <form id="admin-login-form" class="form-stack">
          <mdui-text-field
            id="admin-password-input"
            variant="outlined"
            type="password"
            toggle-password
            label="${escapeHtml(t('admin.passwordLabel'))}"
            placeholder="${escapeHtml(t('admin.passwordPlaceholder'))}"
            icon="lock_outline"
            required
          ></mdui-text-field>
          <mdui-button id="admin-login-submit" type="submit" variant="filled" full-width icon="login">
            ${escapeHtml(t('admin.loginBtn'))}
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
      snackbar({ message: t('admin.passwordRequired'), placement: 'top' });
      pwInput.focus();
      return;
    }
    submitBtn.loading = true;
    submitBtn.disabled = true;
    try {
      await loginAdminApi(password);
      snackbar({ message: t('admin.loginSuccess'), placement: 'top' });
      mountAdminView(container, callbacks);
    } catch (err) {
      snackbar({ message: err.message || t('admin.loginFailed'), placement: 'top' });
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
        <h1 class="page-title">${escapeHtml(t('admin.dashboardTitle'))}</h1>
        <p class="page-subtitle">${escapeHtml(t('admin.dashboardSubtitle'))}</p>
      </div>
      <mdui-button variant="outlined" icon="logout" id="admin-logout-btn">${escapeHtml(t('admin.logoutBtn'))}</mdui-button>
    </div>

    ${state.usingDefaultPassword ? `
      <div class="default-pw-alert">
        <mdui-icon name="warning_amber" style="font-size:18px; flex-shrink:0;"></mdui-icon>
        <span>${t('admin.dashboardDefaultPwAlert')}</span>
      </div>
    ` : ''}

    <div class="admin-summary-strip" id="admin-summary-strip"></div>

    <mdui-tabs id="admin-sub-tabs" value="${escapeHtml(state.adminTab)}">
      <mdui-tab value="pending" icon="pending_actions">
        ${escapeHtml(t('admin.tabPending'))} (<span id="admin-tab-pending-count">${state.counts.pending || 0}</span>)
      </mdui-tab>
      <mdui-tab value="manage" icon="playlist_play">
        ${escapeHtml(t('admin.tabManage'))}
      </mdui-tab>
      <mdui-tab value="upload" icon="upload">
        ${escapeHtml(t('admin.tabUpload'))}
      </mdui-tab>
      <mdui-tab value="settings" icon="tune">
        ${escapeHtml(t('admin.tabSettings'))}
      </mdui-tab>
    </mdui-tabs>

    <div id="admin-tab-body" style="margin-top: 16px;"></div>
  `;

  container.querySelector('#admin-logout-btn').addEventListener('click', async () => {
    await logoutAdminApi();
    snackbar({ message: t('admin.logoutToast'), placement: 'top' });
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
      <div class="summary-tile-label">${escapeHtml(t('admin.summaryPending'))}</div>
    </div>
    <div class="summary-tile">
      <div class="summary-tile-value">${activeCount}</div>
      <div class="summary-tile-label">${escapeHtml(t('admin.summaryActive'))}</div>
    </div>
    <div class="summary-tile">
      <div class="summary-tile-value">${state.counts.completed || 0}</div>
      <div class="summary-tile-label">${escapeHtml(t('admin.summaryCompleted'))}</div>
    </div>
    <div class="summary-tile">
      <div class="summary-tile-value">${state.counts.failed || 0}</div>
      <div class="summary-tile-label">${escapeHtml(t('admin.summaryFailed'))}</div>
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
  } else if (state.adminTab === 'upload') {
    renderUploadTab(body);
  } else {
    renderSettingsTab(body);
  }
}

function bindEditSongButtons(container, onOpenEditDialog) {
  container.querySelectorAll('[data-edit-song-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = Number(btn.dataset.editSongId);
      const song = state.songs.find((s) => s.id === id);
      if (song) onOpenEditDialog?.(song);
    });
  });
}

function renderPendingTab(body, { onOpenRejectDialog, onOpenEditDialog }) {
  const pendingSongs = state.songs.filter((s) => s.status === 'pending');

  if (pendingSongs.length === 0) {
    body.innerHTML = `
      <div class="empty-state">
        <mdui-icon name="done_all"></mdui-icon>
        <p>${escapeHtml(t('admin.noPending'))}</p>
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
                <img class="song-thumb" src="${thumb}" alt="${escapeHtml(t('common.coverAlt'))}" referrerpolicy="no-referrer" data-cover-img />
                ${dur ? `<span class="song-duration-tag">${escapeHtml(dur)}</span>` : ''}
              </div>
              <div class="song-info">
                <div class="song-title-row">
                  <h2 class="song-title">${escapeHtml(song.title)}</h2>
                  <span class="status-pill status-pending">
                    <mdui-icon name="schedule"></mdui-icon>
                    <span>${escapeHtml(t('status.pending'))}</span>
                  </span>
                </div>
                <div class="song-meta-line">
                  <span class="platform-tag">${escapeHtml(song.platform || t('common.media'))}</span>
                  ${song.artist ? `<span>${escapeHtml(song.artist)}</span>` : ''}
                  <span>${escapeHtml(t('queue.requesterPrefix', { requester: song.requester }))}</span>
                  <span>${escapeHtml(formatRelativeTime(song.created_at))}</span>
                </div>
                ${song.message ? `<p class="song-message">“${escapeHtml(song.message)}”</p>` : ''}
              </div>
            </div>

            <div class="song-actions-row">
              <mdui-button variant="text" icon="open_in_new" href="${escapeHtml(song.url)}" target="_blank" rel="noopener noreferrer">
                ${escapeHtml(t('admin.openSourceLink'))}
              </mdui-button>
              <mdui-button variant="text" icon="edit--outlined" data-edit-song-id="${song.id}">
                ${escapeHtml(t('admin.editBtn'))}
              </mdui-button>
              <mdui-select
                variant="outlined"
                label="${escapeHtml(t('admin.downloadFormat'))}"
                class="admin-format-select"
                value="${escapeHtml(selFmt)}"
                data-format-select="${song.id}"
              >
                <mdui-menu-item value="mp3">${escapeHtml(t('admin.formatMp3'))}</mdui-menu-item>
                <mdui-menu-item value="m4a">${escapeHtml(t('admin.formatM4a'))}</mdui-menu-item>
                <mdui-menu-item value="mp4">${escapeHtml(t('admin.formatMp4'))}</mdui-menu-item>
              </mdui-select>
              <mdui-button variant="outlined" icon="close" data-reject-id="${song.id}">
                ${escapeHtml(t('admin.rejectBtn'))}
              </mdui-button>
              <mdui-button variant="filled" icon="check" data-approve-id="${song.id}">
                ${escapeHtml(t('admin.approveBtn'))}
              </mdui-button>
            </div>
          </mdui-card>
        `;
      }).join('')}
    </div>
  `;

  bindCoverFallbacks(body);
  bindEditSongButtons(body, onOpenEditDialog);

  body.querySelectorAll('[data-approve-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = Number(btn.dataset.approveId);
      const selectEl = body.querySelector(`[data-format-select="${id}"]`);
      const chosenFormat = selectEl?.value || defaultFmt;
      btn.loading = true;
      btn.disabled = true;
      try {
        const song = await approveSongApi(id, chosenFormat);
        snackbar({
          message: t('admin.approvedToast', {
            title: song.title,
            format: chosenFormat.toUpperCase(),
          }),
          placement: 'top',
        });
      } catch (err) {
        snackbar({ message: err.message || t('admin.approveFailed'), placement: 'top' });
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
    return `<span class="lyrics-admin-badge is-none">${escapeHtml(t('admin.lyricsNone'))}</span>`;
  }
  const src = KNOWN_PROVIDERS.has(song.lyrics_source)
    ? t(`admin.providerShort.${song.lyrics_source}`)
    : song.lyrics_source || '';
  if (st === 'instrumental') {
    return `<span class="lyrics-admin-badge is-found">${escapeHtml(t('admin.lyricsInstrumental'))}${src ? ` · ${escapeHtml(src)}` : ''}</span>`;
  }
  const kind = song.lyrics_is_syllable
    ? t('admin.lyricsSyllableShort')
    : song.lyrics_is_synced
      ? t('admin.lyricsLineShort')
      : t('admin.lyricsPlainShort');
  return `<span class="lyrics-admin-badge is-found">${escapeHtml(kind)}${src ? ` · ${escapeHtml(src)}` : ''}</span>`;
}

function renderManageTab(body, { onPlaySong, onOpenErrorDialog, onOpenLyricsDialog, onOpenEditDialog }) {
  const nonPending = state.songs.filter((s) => s.status !== 'pending');

  if (nonPending.length === 0) {
    body.innerHTML = `
      <div class="empty-state">
        <mdui-icon name="playlist_play--outlined"></mdui-icon>
        <p>${escapeHtml(t('admin.noTasks'))}</p>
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
                  <span>${escapeHtml(t('queue.requesterPrefix', { requester: song.requester }))}</span>
                  <span>${escapeHtml(t('admin.formatPrefix', { format: formatLabel(song.format) }))}</span>
                  ${size ? `<span>${escapeHtml(size)}</span>` : ''}
                  <span>${escapeHtml(formatRelativeTime(song.created_at))}</span>
                  ${renderLyricsBadge(song)}
                </div>
                ${song.message ? `<p class="song-message">“${escapeHtml(song.message)}”</p>` : ''}
                ${song.reject_reason ? `
                  <div class="song-reject-note">
                    <mdui-icon name="info_outline"></mdui-icon>
                    <span>${escapeHtml(t('admin.rejectReasonPrefix', { reason: song.reject_reason }))}</span>
                  </div>
                ` : ''}
              </div>
            </div>

            ${(isQueued || isDownloading) ? `
              <div class="progress-strip">
                <div class="progress-caption">
                  <span data-song-progress-text="${song.id}">${escapeHtml(song.progress_text || t('admin.processing'))}</span>
                  <span>${escapeHtml(formatLabel(song.format))}</span>
                </div>
                ${isQueued
                  ? `<mdui-linear-progress data-song-progress="${song.id}"></mdui-linear-progress>`
                  : `<mdui-linear-progress data-song-progress="${song.id}" max="100" value="${Number(song.progress || 0)}"></mdui-linear-progress>`}
              </div>
            ` : ''}

            <div class="song-actions-row">
              ${song.status === 'completed' ? `
                <mdui-button variant="tonal" icon="play_arrow" data-play-song-id="${song.id}">${escapeHtml(t('queue.preview'))}</mdui-button>
                <mdui-button variant="tonal" icon="lyrics--outlined" data-lyrics-song-id="${song.id}">${escapeHtml(t('admin.lyricsManageBtn'))}</mdui-button>
                <mdui-button variant="outlined" icon="download" href="/api/songs/${song.id}/file?download=1">${escapeHtml(t('common.download'))}</mdui-button>
              ` : ''}
              ${song.status === 'failed' && song.error_message ? `
                <mdui-button variant="text" icon="bug_report" data-error-song-id="${song.id}">${escapeHtml(t('admin.viewErrorBtn'))}</mdui-button>
              ` : ''}
              ${(song.status === 'failed' || song.status === 'rejected') ? `
                <mdui-button variant="tonal" icon="refresh" data-retry-song-id="${song.id}">${escapeHtml(t('admin.retryBtn'))}</mdui-button>
              ` : ''}
              <mdui-button variant="text" icon="edit--outlined" data-edit-song-id="${song.id}">${escapeHtml(t('admin.editBtn'))}</mdui-button>
              <mdui-button
                variant="text"
                icon="delete_outline"
                data-delete-song-id="${song.id}"
                ${isDownloading ? 'disabled' : ''}
              >
                ${escapeHtml(t('admin.deleteBtn'))}
              </mdui-button>
            </div>
          </mdui-card>
        `;
      }).join('')}
    </div>
  `;

  bindCoverFallbacks(body);
  bindEditSongButtons(body, onOpenEditDialog);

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
        snackbar({ message: t('admin.retriedToast'), placement: 'top' });
      } catch (err) {
        snackbar({ message: err.message || t('admin.retryFailed'), placement: 'top' });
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
          headline: t('admin.deleteHeadline'),
          description: song.file_name
            ? t('admin.deleteDescWithFile', { title: song.title })
            : t('admin.deleteDescNoFile', { title: song.title }),
          confirmText: t('admin.deleteConfirm'),
          cancelText: t('common.cancel'),
        });
      } catch {
        return;
      }
      try {
        await deleteSongApi(id, true);
        snackbar({ message: t('admin.deletedToast'), placement: 'top' });
      } catch (err) {
        snackbar({ message: err.message || t('admin.deleteFailed'), placement: 'top' });
      }
    });
  });
}

function renderUploadTab(body) {
  body.innerHTML = `
    <mdui-card variant="outlined" class="settings-panel-card">
      <form id="admin-upload-form" class="form-stack">
        <div>
          <h2 class="section-title" style="margin-bottom: 4px;">${escapeHtml(t('admin.uploadTitle'))}</h2>
          <p class="page-subtitle" style="margin:0;">${escapeHtml(t('admin.uploadSubtitle'))}</p>
        </div>

        <div class="form-stack" style="gap:8px;">
          <div>${escapeHtml(t('admin.uploadFileLabel'))}</div>
          <input id="upload-file-input" type="file" accept="${escapeHtml(AUDIO_UPLOAD_ACCEPT)}" hidden />
          <div class="upload-file-row">
            <mdui-button id="upload-choose-file-btn" type="button" variant="outlined" icon="attach_file">
              ${escapeHtml(t('admin.uploadChooseFile'))}
            </mdui-button>
            <span id="upload-file-name" class="upload-file-name">${escapeHtml(t('admin.uploadNoFile'))}</span>
          </div>
          <div class="supported-hint">${escapeHtml(t('admin.uploadFileHint', { maxMb: state.maxFilesizeMb }))}</div>
        </div>

        <mdui-text-field
          id="upload-title"
          variant="outlined"
          label="${escapeHtml(t('admin.uploadTitleLabel'))}"
          placeholder="${escapeHtml(t('admin.uploadTitlePlaceholder'))}"
          maxlength="200"
          required
        ></mdui-text-field>

        <div class="two-col-fields">
          <mdui-text-field
            id="upload-artist"
            variant="outlined"
            label="${escapeHtml(t('admin.uploadArtistLabel'))}"
            placeholder="${escapeHtml(t('admin.uploadArtistPlaceholder'))}"
            maxlength="120"
          ></mdui-text-field>
          <mdui-text-field
            id="upload-requester"
            variant="outlined"
            label="${escapeHtml(t('admin.uploadRequesterLabel'))}"
            placeholder="${escapeHtml(t('admin.uploadRequesterPlaceholder'))}"
            maxlength="32"
          ></mdui-text-field>
        </div>

        <mdui-text-field
          id="upload-message"
          variant="outlined"
          label="${escapeHtml(t('admin.uploadMessageLabel'))}"
          placeholder="${escapeHtml(t('admin.uploadMessagePlaceholder'))}"
          maxlength="120"
        ></mdui-text-field>

        <div id="upload-progress-wrap" class="upload-progress-wrap" hidden>
          <mdui-linear-progress id="upload-progress" max="100" value="0"></mdui-linear-progress>
          <span id="upload-progress-text" class="upload-file-name"></span>
        </div>

        <div class="submit-row" style="justify-content: flex-end;">
          <mdui-button id="upload-submit-btn" type="submit" variant="filled" icon="cloud_upload">
            ${escapeHtml(t('admin.uploadSubmitBtn'))}
          </mdui-button>
        </div>
      </form>
    </mdui-card>
  `;

  const form = body.querySelector('#admin-upload-form');
  const fileInput = body.querySelector('#upload-file-input');
  const chooseBtn = body.querySelector('#upload-choose-file-btn');
  const fileNameEl = body.querySelector('#upload-file-name');
  const titleInput = body.querySelector('#upload-title');
  const artistInput = body.querySelector('#upload-artist');
  const requesterInput = body.querySelector('#upload-requester');
  const messageInput = body.querySelector('#upload-message');
  const progressWrap = body.querySelector('#upload-progress-wrap');
  const progressEl = body.querySelector('#upload-progress');
  const progressTextEl = body.querySelector('#upload-progress-text');
  const submitBtn = body.querySelector('#upload-submit-btn');

  let selectedFile = null;

  chooseBtn.addEventListener('click', () => {
    fileInput.click();
  });

  fileInput.addEventListener('change', () => {
    selectedFile = fileInput.files?.[0] || null;
    if (selectedFile) {
      fileNameEl.textContent = `${selectedFile.name} · ${formatFileSize(selectedFile.size)}`;
    } else {
      fileNameEl.textContent = t('admin.uploadNoFile');
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const title = (titleInput.value || '').trim();
    const validationError = validateUploadForm({
      fileName: selectedFile?.name || '',
      fileSize: selectedFile?.size || 0,
      title,
      maxSizeMb: state.maxFilesizeMb,
    });
    if (validationError) {
      const validationKey =
        validationError === 'fileRequired'
          ? 'admin.uploadFileRequired'
          : validationError === 'tooLarge'
            ? 'admin.uploadTooLarge'
            : 'admin.uploadTitleRequired';
      const message =
        validationError === 'tooLarge'
          ? t(validationKey, { maxMb: state.maxFilesizeMb })
          : t(validationKey);
      snackbar({ message, placement: 'top' });
      return;
    }

    const formData = new FormData();
    formData.append('file', selectedFile);
    formData.append('title', title);
    formData.append('artist', (artistInput.value || '').trim());
    formData.append(
      'requester',
      (requesterInput.value || '').trim() || t('admin.uploadDefaultRequester'),
    );
    formData.append('message', (messageInput.value || '').trim());

    submitBtn.loading = true;
    submitBtn.disabled = true;
    progressWrap.hidden = false;
    progressEl.value = 0;
    progressTextEl.textContent = t('admin.uploadProgress', { pct: 0 });
    try {
      const song = await uploadSongApi(formData, (pct) => {
        progressEl.value = pct;
        progressTextEl.textContent = t('admin.uploadProgress', { pct });
      });
      snackbar({
        message: t('admin.uploadedToast', { title: song?.title || title }),
        placement: 'top',
      });
      if (shouldRefreshUploadTab(state.adminTab, body.isConnected)) {
        renderUploadTab(body);
      }
    } catch (err) {
      snackbar({ message: err.message || t('admin.uploadFailed'), placement: 'top' });
      if (shouldRefreshUploadTab(state.adminTab, body.isConnected)) {
        submitBtn.loading = false;
        submitBtn.disabled = false;
        progressWrap.hidden = true;
      }
    }
  });
}

function renderSettingsTab(body) {
  const s = state.settings;
  const diag = state.diagnostics;

  body.innerHTML = `
    <mdui-card variant="outlined" class="settings-panel-card">
      <form id="admin-settings-form" class="form-stack">
        <h2 class="section-title" style="margin-bottom: 4px;">${escapeHtml(t('admin.settingsTitle'))}</h2>

        <mdui-text-field
          id="set-class-name"
          variant="outlined"
          label="${escapeHtml(t('admin.classNameLabel'))}"
          value="${escapeHtml(s.class_name || '')}"
          maxlength="40"
          required
        ></mdui-text-field>

        <mdui-text-field
          id="set-announcement"
          variant="outlined"
          label="${escapeHtml(t('admin.announcementLabel'))}"
          value="${escapeHtml(s.announcement || '')}"
          maxlength="300"
          rows="2"
        ></mdui-text-field>

        <div class="two-col-fields">
          <mdui-select
            id="set-default-format"
            variant="outlined"
            label="${escapeHtml(t('admin.defaultFormatLabel'))}"
            value="${escapeHtml(s.default_format || 'mp3')}"
          >
            <mdui-menu-item value="mp3">${escapeHtml(t('admin.formatMp3'))}</mdui-menu-item>
            <mdui-menu-item value="m4a">${escapeHtml(t('admin.formatM4a'))}</mdui-menu-item>
            <mdui-menu-item value="mp4">${escapeHtml(t('admin.formatMp4Limit'))}</mdui-menu-item>
          </mdui-select>

          <mdui-select
            id="set-audio-quality"
            variant="outlined"
            label="${escapeHtml(t('admin.audioQualityLabel'))}"
            value="${escapeHtml(s.audio_quality || '192')}"
          >
            <mdui-menu-item value="128">${escapeHtml(t('admin.quality128'))}</mdui-menu-item>
            <mdui-menu-item value="192">${escapeHtml(t('admin.quality192'))}</mdui-menu-item>
            <mdui-menu-item value="320">${escapeHtml(t('admin.quality320'))}</mdui-menu-item>
          </mdui-select>
        </div>

        <mdui-text-field
          id="set-max-duration"
          variant="outlined"
          type="number"
          min="0"
          max="7200"
          label="${escapeHtml(t('admin.maxDurationLabel'))}"
          value="${escapeHtml(String(s.max_duration_sec ?? 600))}"
        ></mdui-text-field>

        <div class="switch-row">
          <div>
            <div class="switch-label-title">${escapeHtml(t('admin.allowSubmissionsTitle'))}</div>
            <div class="switch-label-desc">${escapeHtml(t('admin.allowSubmissionsDesc'))}</div>
          </div>
          <mdui-switch id="set-allow-submissions" ${s.allow_submissions ? 'checked' : ''}></mdui-switch>
        </div>

        <div class="switch-row">
          <div>
            <div class="switch-label-title">${escapeHtml(t('admin.publicPreviewTitle'))}</div>
            <div class="switch-label-desc">${escapeHtml(t('admin.publicPreviewDesc'))}</div>
          </div>
          <mdui-switch id="set-public-preview" ${s.public_preview ? 'checked' : ''}></mdui-switch>
        </div>

        <div class="switch-row">
          <div>
            <div class="switch-label-title">${escapeHtml(t('admin.autoFetchLyricsTitle'))}</div>
            <div class="switch-label-desc">${escapeHtml(t('admin.autoFetchLyricsDesc'))}</div>
          </div>
          <mdui-switch id="set-auto-fetch-lyrics" ${s.auto_fetch_lyrics !== false ? 'checked' : ''}></mdui-switch>
        </div>

        <div class="submit-row" style="justify-content: flex-end;">
          <mdui-button id="save-settings-btn" type="submit" variant="filled" icon="save">
            ${escapeHtml(t('admin.saveSettingsBtn'))}
          </mdui-button>
        </div>
      </form>
    </mdui-card>

    <mdui-card variant="outlined" class="settings-panel-card">
      <h2 class="section-title">${escapeHtml(t('admin.diagTitle'))}</h2>
      <div class="diag-grid" id="admin-diag-grid">
        <div class="diag-item">
          <div class="diag-key">${escapeHtml(t('admin.diagYtdlp'))}</div>
          <div class="diag-val">${escapeHtml(diag?.yt_dlp_version || t('admin.diagLoading'))}</div>
        </div>
        <div class="diag-item">
          <div class="diag-key">${escapeHtml(t('admin.diagFfmpeg'))}</div>
          <div class="diag-val">${escapeHtml(diag ? (diag.ffmpeg_available ? t('admin.diagReady') : t('admin.diagMissing')) : t('admin.diagLoading'))}</div>
        </div>
        <div class="diag-item">
          <div class="diag-key">${escapeHtml(t('admin.diagCookies'))}</div>
          <div class="diag-val">${escapeHtml(diag ? (diag.cookies_exists ? t('admin.diagCookiesActive') : t('admin.diagCookiesOptional')) : t('admin.diagLoading'))}</div>
        </div>
        <div class="diag-item">
          <div class="diag-key">${escapeHtml(t('admin.diagStorage'))}</div>
          <div class="diag-val">${diag ? escapeHtml(t('admin.diagFilesCount', { count: diag.download_count, size: formatFileSize(diag.download_total_bytes) || '0 B' })) : escapeHtml(t('admin.diagLoading'))}</div>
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
      snackbar({ message: t('admin.classNameRequired'), placement: 'top' });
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
      snackbar({ message: t('admin.settingsSaved'), placement: 'top' });
    } catch (err) {
      snackbar({ message: err.message || t('admin.settingsFailed'), placement: 'top' });
    } finally {
      saveBtn.loading = false;
      saveBtn.disabled = false;
    }
  });
}
