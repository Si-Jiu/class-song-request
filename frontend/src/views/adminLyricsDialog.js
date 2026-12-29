import { snackbar } from 'mdui/functions/snackbar.js';
import {
  autoMatchAdminLyricsApi,
  deleteAdminLyricsApi,
  fetchSongLyricsApi,
  previewAdminLyricsApi,
  saveAdminLyricsApi,
  searchAdminLyricsApi,
  updateAdminLyricsOffsetApi,
} from '../api.js';
import { applyI18nToDom, t } from '../i18n/index.js';
import { formatOffsetLabel } from '../lyrics/lyricsSync.js';
import { escapeHtml, formatDuration } from '../utils.js';

const KNOWN_PROVIDERS = new Set(['qq', 'netease', 'kugou', 'lrclib', 'upload']);

function getProviderLabel(provider) {
  if (KNOWN_PROVIDERS.has(provider)) {
    return t(`lyrics.provider.${provider}`);
  }
  return provider || t('lyricsDialog.unknownSource');
}

function uint8ToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function summarizeStoredLyrics(doc) {
  if (!doc || doc.status === 'none') {
    return t('lyricsDialog.noneStored');
  }
  const src = getProviderLabel(doc.source);
  const kind = doc.is_syllable
    ? t('lyricsDialog.kindSyllable')
    : doc.is_synced
      ? t('lyricsDialog.kindLine')
      : t('lyricsDialog.kindPlain');
  const fmt = (doc.format || '').toUpperCase();
  const matchedName = doc.matched_title
    ? `${doc.matched_title}${doc.matched_artist ? ` - ${doc.matched_artist}` : ''}`
    : '';
  const titlePart = matchedName
    ? t('lyricsDialog.matchedPart', { title: matchedName })
    : '';
  return `${kind} · ${src}${fmt ? ` (${fmt})` : ''}${titlePart}`;
}

function renderCandidateBadge(cand, preview) {
  let type = cand.lyric_type || (cand.has_syllable_hint ? 'syllable' : 'unknown');
  if (preview) {
    type = preview.is_syllable ? 'syllable' : preview.is_synced ? 'line' : 'plain';
  }
  if (type === 'syllable') {
    return `<span class="lyrics-syl-tag">${escapeHtml(t('lyrics.modeSyllable'))}</span>`;
  }
  if (type === 'line') {
    return `<span class="lyrics-lrc-tag">${escapeHtml(t('lyrics.modeLine'))}</span>`;
  }
  if (type === 'plain') {
    return `<span class="lyrics-lrc-tag">${escapeHtml(t('admin.lyricsPlainShort'))}</span>`;
  }
  return `<span class="lyrics-unknown-tag">${escapeHtml(t('lyricsDialog.badgeUnknown'))}</span>`;
}

export function initAdminLyricsDialog(dialogEl) {
  let currentSong = null;
  let currentDoc = null;
  let candidates = [];
  let activeTab = 'search';
  let previewCache = new Map();
  let statusPhase = 'idle'; // 'idle' | 'reading' | 'error'
  let candidatePhase = 'idle'; // 'idle' | 'searching' | 'empty' | 'error' | 'list'
  let candidateError = '';

  dialogEl.innerHTML = `
    <div class="lyrics-dialog-body">
      <div class="lyrics-current-card">
        <div class="lyrics-current-row">
          <div class="lyrics-current-info">
            <div class="lyrics-song-name" id="admin-lyr-song-name">-</div>
            <div class="lyrics-status-text" id="admin-lyr-status" data-i18n="lyricsDialog.loadingStatus">載入中...</div>
          </div>
          <div class="lyrics-current-actions">
            <mdui-button variant="tonal" icon="auto_awesome" id="admin-lyr-auto-btn" data-i18n="lyricsDialog.autoMatchBtn">一鍵配對</mdui-button>
            <mdui-button variant="text" icon="delete_outline" id="admin-lyr-clear-btn" data-i18n="lyricsDialog.clearBtn">清除</mdui-button>
          </div>
        </div>

        <div class="lyrics-offset-row" id="admin-lyr-offset-row">
          <span class="lyrics-offset-label">
            <span data-i18n="lyricsDialog.offsetLabel">時間軸偏移：</span>
            <strong id="admin-lyr-offset-val">0.0s</strong>
          </span>
          <div class="lyrics-offset-btns">
            <mdui-button variant="outlined" size="small" data-offset-delta="-500">-0.5s</mdui-button>
            <mdui-button variant="outlined" size="small" data-offset-delta="-100">-0.1s</mdui-button>
            <mdui-button variant="text" size="small" id="admin-lyr-offset-reset" data-i18n="lyricsDialog.offsetReset">歸零</mdui-button>
            <mdui-button variant="outlined" size="small" data-offset-delta="100">+0.1s</mdui-button>
            <mdui-button variant="outlined" size="small" data-offset-delta="500">+0.5s</mdui-button>
          </div>
        </div>
      </div>

      <mdui-tabs id="admin-lyr-tabs" value="search">
        <mdui-tab value="search" icon="search" data-i18n="lyricsDialog.tabSearch">多源線上搜尋</mdui-tab>
        <mdui-tab value="import" icon="upload_file" data-i18n="lyricsDialog.tabImport">本地檔案 / 文字匯入</mdui-tab>
      </mdui-tabs>

      <div id="admin-lyr-panel-search" class="lyrics-panel">
        <form id="admin-lyr-search-form" class="lyrics-search-row">
          <mdui-text-field
            id="admin-lyr-query"
            variant="outlined"
            label="搜尋關鍵字（歌名 / 歌手）"
            data-i18n-label="lyricsDialog.searchLabel"
            clearable
            class="lyrics-search-input"
          ></mdui-text-field>
          <mdui-button type="submit" variant="filled" icon="search" id="admin-lyr-search-btn" data-i18n="lyricsDialog.searchBtn">搜尋</mdui-button>
        </form>
        <div id="admin-lyr-candidates" class="lyrics-candidate-list"></div>
      </div>

      <div id="admin-lyr-panel-import" class="lyrics-panel hidden">
        <div id="admin-lyr-dropzone" class="lyrics-dropzone" tabindex="0">
          <mdui-icon name="upload_file"></mdui-icon>
          <div data-i18n="lyricsDialog.dropPrompt">點擊選擇或拖曳歌詞檔案到此處</div>
          <div class="lyrics-drop-hint" data-i18n="lyricsDialog.dropHint">支援 .ttml / .yrc / .qrc / .krc（含加密二進位）/ .lrc / .txt（≤ 512KB）</div>
          <input
            type="file"
            id="admin-lyr-file-input"
            accept=".ttml,.lrc,.yrc,.qrc,.krc,.txt"
            class="hidden"
          />
        </div>

        <div class="lyrics-import-controls">
          <mdui-select
            id="admin-lyr-format-hint"
            variant="outlined"
            label="格式辨識"
            data-i18n-label="lyricsDialog.formatLabel"
            value="auto"
          >
            <mdui-menu-item value="auto" data-i18n="lyricsDialog.fmtAuto">自動辨識</mdui-menu-item>
            <mdui-menu-item value="ttml" data-i18n="lyricsDialog.fmtTtml">Apple Music TTML</mdui-menu-item>
            <mdui-menu-item value="yrc" data-i18n="lyricsDialog.fmtYrc">網易雲 YRC</mdui-menu-item>
            <mdui-menu-item value="qrc" data-i18n="lyricsDialog.fmtQrc">QQ音樂 QRC</mdui-menu-item>
            <mdui-menu-item value="krc" data-i18n="lyricsDialog.fmtKrc">酷狗 KRC</mdui-menu-item>
            <mdui-menu-item value="lyricify" data-i18n="lyricsDialog.fmtLyricify">Lyricify Syllable</mdui-menu-item>
            <mdui-menu-item value="lrc" data-i18n="lyricsDialog.fmtLrc">標準 / 增強 LRC</mdui-menu-item>
            <mdui-menu-item value="plain" data-i18n="lyricsDialog.fmtPlain">純文字歌詞</mdui-menu-item>
          </mdui-select>
          <mdui-button variant="filled" icon="save" id="admin-lyr-import-btn" data-i18n="lyricsDialog.importBtn">解析並儲存文字</mdui-button>
        </div>

        <mdui-text-field
          id="admin-lyr-raw-text"
          variant="outlined"
          label="或在此直接貼上歌詞文字"
          data-i18n-label="lyricsDialog.rawTextLabel"
          rows="6"
        ></mdui-text-field>
      </div>
    </div>
    <mdui-button slot="action" variant="text" id="admin-lyr-close-btn" data-i18n="common.close">關閉</mdui-button>
  `;

  applyI18nToDom(dialogEl);

  const songNameEl = dialogEl.querySelector('#admin-lyr-song-name');
  const statusEl = dialogEl.querySelector('#admin-lyr-status');
  const autoBtn = dialogEl.querySelector('#admin-lyr-auto-btn');
  const clearBtn = dialogEl.querySelector('#admin-lyr-clear-btn');
  const offsetRowEl = dialogEl.querySelector('#admin-lyr-offset-row');
  const offsetValEl = dialogEl.querySelector('#admin-lyr-offset-val');
  const offsetResetBtn = dialogEl.querySelector('#admin-lyr-offset-reset');
  const tabsEl = dialogEl.querySelector('#admin-lyr-tabs');
  const searchPanelEl = dialogEl.querySelector('#admin-lyr-panel-search');
  const importPanelEl = dialogEl.querySelector('#admin-lyr-panel-import');
  const searchFormEl = dialogEl.querySelector('#admin-lyr-search-form');
  const queryInputEl = dialogEl.querySelector('#admin-lyr-query');
  const searchBtn = dialogEl.querySelector('#admin-lyr-search-btn');
  const candidatesEl = dialogEl.querySelector('#admin-lyr-candidates');
  const dropzoneEl = dialogEl.querySelector('#admin-lyr-dropzone');
  const fileInputEl = dialogEl.querySelector('#admin-lyr-file-input');
  const formatHintEl = dialogEl.querySelector('#admin-lyr-format-hint');
  const importBtn = dialogEl.querySelector('#admin-lyr-import-btn');
  const rawTextEl = dialogEl.querySelector('#admin-lyr-raw-text');
  const closeBtn = dialogEl.querySelector('#admin-lyr-close-btn');

  closeBtn.addEventListener('click', () => {
    dialogEl.open = false;
  });

  function renderCurrentStatus() {
    if (statusPhase === 'reading') {
      statusEl.textContent = t('lyricsDialog.readingStatus');
    } else if (statusPhase === 'error') {
      statusEl.textContent = t('lyricsDialog.readStatusFailed');
    } else {
      statusEl.textContent = summarizeStoredLyrics(currentDoc);
    }
    const hasSynced = Boolean(currentDoc && currentDoc.status !== 'none' && currentDoc.is_synced);
    offsetRowEl.classList.toggle('hidden', !hasSynced);
    clearBtn.disabled = !currentDoc || currentDoc.status === 'none';
    offsetValEl.textContent = formatOffsetLabel(currentDoc?.offset_ms || 0);
  }

  function syncTabPanels() {
    searchPanelEl.classList.toggle('hidden', activeTab !== 'search');
    importPanelEl.classList.toggle('hidden', activeTab !== 'import');
  }

  tabsEl.addEventListener('change', () => {
    if (!tabsEl.value) return;
    activeTab = tabsEl.value;
    syncTabPanels();
  });

  function renderCandidates() {
    if (candidatePhase === 'searching') {
      candidatesEl.innerHTML = `<div class="lyrics-empty-hint">${escapeHtml(t('lyricsDialog.searching'))}</div>`;
      return;
    }
    if (candidatePhase === 'empty') {
      candidatesEl.innerHTML = `<div class="lyrics-empty-hint">${escapeHtml(t('lyricsDialog.noCandidates'))}</div>`;
      return;
    }
    if (candidatePhase === 'error') {
      candidatesEl.innerHTML = `<div class="lyrics-empty-hint">${escapeHtml(candidateError || t('lyricsDialog.searchFailed'))}</div>`;
      return;
    }
    if (!candidates.length) {
      candidatesEl.innerHTML = `<div class="lyrics-empty-hint">${escapeHtml(t('lyricsDialog.searchHint'))}</div>`;
      return;
    }

    candidatesEl.innerHTML = candidates
      .map((cand, idx) => {
        const key = `${cand.provider}:${cand.candidate_id}`;
        const providerLabel = getProviderLabel(cand.provider);
        const durSec = cand.duration_ms ? Math.round(cand.duration_ms / 1000) : null;
        const durLabel = durSec ? formatDuration(durSec) : '--:--';
        const preview = previewCache.get(key);
        const previewHeading = preview
          ? preview.is_syllable
            ? t('lyricsDialog.previewSyllable')
            : preview.is_synced
              ? t('lyricsDialog.previewLine')
              : t('lyricsDialog.previewPlain')
          : '';

        return `
          <div class="lyrics-cand-item" data-cand-idx="${idx}">
            <div class="lyrics-cand-top">
              <div class="lyrics-cand-meta">
                <div class="lyrics-cand-title">
                  <span class="lyrics-provider-tag">${escapeHtml(providerLabel)}</span>
                  <strong>${escapeHtml(cand.title || t('common.unknownTrack'))}</strong>
                  ${renderCandidateBadge(cand, preview)}
                </div>
                <div class="lyrics-cand-sub">
                  ${escapeHtml(cand.artist || t('common.unknownArtist'))}
                  ${cand.album ? ` · ${escapeHtml(cand.album)}` : ''}
                  · ${escapeHtml(durLabel)} · ${escapeHtml(t('lyricsDialog.score', { score: Math.round(cand.score || 0) }))}
                </div>
              </div>
              <div class="lyrics-cand-actions">
                <mdui-button variant="text" size="small" data-preview-idx="${idx}">${escapeHtml(t('lyricsDialog.previewBtn'))}</mdui-button>
                <mdui-button variant="filled" size="small" data-apply-idx="${idx}">${escapeHtml(t('lyricsDialog.applyBtn'))}</mdui-button>
              </div>
            </div>
            ${preview ? `
              <div class="lyrics-preview-box">
                <div class="lyrics-preview-head">
                  ${escapeHtml(previewHeading)}${escapeHtml(t('lyricsDialog.previewLinesCount', { shown: preview.lines.length, total: preview.total_lines }))}
                </div>
                <div class="lyrics-preview-lines">
                  ${preview.lines.map((ln) => `
                    <div class="lyrics-preview-line">
                      <div>${escapeHtml(ln.text)}</div>
                      ${ln.translation ? `<div class="lyrics-preview-trans">${escapeHtml(ln.translation)}</div>` : ''}
                    </div>
                  `).join('')}
                </div>
              </div>
            ` : ''}
          </div>
        `;
      })
      .join('');
  }

  candidatesEl.addEventListener('click', async (event) => {
    if (!currentSong) return;
    const prevBtn = event.target.closest('[data-preview-idx]');
    if (prevBtn) {
      const idx = Number(prevBtn.dataset.previewIdx);
      const cand = candidates[idx];
      if (!cand) return;
      const key = `${cand.provider}:${cand.candidate_id}`;
      if (previewCache.has(key)) {
        previewCache.delete(key);
        renderCandidates();
        return;
      }
      prevBtn.loading = true;
      prevBtn.disabled = true;
      try {
        const res = await previewAdminLyricsApi(currentSong.id, cand.provider, cand.candidate_id);
        if (res?.preview) {
          previewCache.set(key, res.preview);
          renderCandidates();
        }
      } catch (err) {
        snackbar({ message: err.message || t('lyricsDialog.previewFailed'), placement: 'top' });
      } finally {
        prevBtn.loading = false;
        prevBtn.disabled = false;
      }
      return;
    }

    const applyBtn = event.target.closest('[data-apply-idx]');
    if (applyBtn) {
      const idx = Number(applyBtn.dataset.applyIdx);
      const cand = candidates[idx];
      if (!cand) return;
      applyBtn.loading = true;
      applyBtn.disabled = true;
      try {
        currentDoc = await saveAdminLyricsApi(currentSong.id, {
          provider: cand.provider,
          candidate_id: cand.candidate_id,
          title: cand.title || '',
          artist: cand.artist || '',
          duration_ms: cand.duration_ms ?? null,
          offset_ms: currentDoc?.offset_ms || 0,
        });
        statusPhase = 'idle';
        renderCurrentStatus();
        snackbar({ message: t('lyricsDialog.appliedToast'), placement: 'top' });
      } catch (err) {
        snackbar({ message: err.message || t('lyricsDialog.applyFailed'), placement: 'top' });
      } finally {
        applyBtn.loading = false;
        applyBtn.disabled = false;
      }
    }
  });

  async function runSearch() {
    if (!currentSong) return;
    const q = (queryInputEl.value || '').trim();
    searchBtn.loading = true;
    searchBtn.disabled = true;
    candidatePhase = 'searching';
    candidateError = '';
    renderCandidates();
    try {
      const res = await searchAdminLyricsApi(currentSong.id, q);
      candidates = Array.isArray(res?.candidates) ? res.candidates : [];
      if (!q && res?.query) {
        queryInputEl.value = res.query;
      }
      previewCache = new Map();
      candidatePhase = candidates.length ? 'list' : 'empty';
      renderCandidates();
    } catch (err) {
      candidatePhase = 'error';
      candidateError = err.message || '';
      renderCandidates();
    } finally {
      searchBtn.loading = false;
      searchBtn.disabled = false;
    }
  }

  searchFormEl.addEventListener('submit', (e) => {
    e.preventDefault();
    runSearch();
  });

  autoBtn.addEventListener('click', async () => {
    if (!currentSong) return;
    autoBtn.loading = true;
    autoBtn.disabled = true;
    try {
      currentDoc = await autoMatchAdminLyricsApi(currentSong.id);
      statusPhase = 'idle';
      renderCurrentStatus();
      if (currentDoc?.status && currentDoc.status !== 'none') {
        snackbar({ message: t('lyricsDialog.autoMatchedToast'), placement: 'top' });
      } else {
        snackbar({ message: t('lyricsDialog.autoMissedToast'), placement: 'top' });
      }
    } catch (err) {
      snackbar({ message: err.message || t('lyricsDialog.autoMatchFailed'), placement: 'top' });
    } finally {
      autoBtn.loading = false;
      autoBtn.disabled = false;
    }
  });

  clearBtn.addEventListener('click', async () => {
    if (!currentSong) return;
    clearBtn.loading = true;
    clearBtn.disabled = true;
    try {
      await deleteAdminLyricsApi(currentSong.id);
      currentDoc = { song_id: currentSong.id, status: 'none', lines: [], offset_ms: 0 };
      statusPhase = 'idle';
      renderCurrentStatus();
      snackbar({ message: t('lyricsDialog.clearedToast'), placement: 'top' });
    } catch (err) {
      snackbar({ message: err.message || t('lyricsDialog.clearFailed'), placement: 'top' });
    } finally {
      clearBtn.loading = false;
      renderCurrentStatus();
    }
  });

  async function applyOffset(nextOffsetMs) {
    if (!currentSong || !currentDoc || currentDoc.status === 'none') return;
    const clamped = Math.max(-30000, Math.min(30000, Math.round(nextOffsetMs)));
    try {
      currentDoc = await updateAdminLyricsOffsetApi(currentSong.id, clamped);
      statusPhase = 'idle';
      renderCurrentStatus();
    } catch (err) {
      snackbar({ message: err.message || t('lyricsDialog.offsetFailed'), placement: 'top' });
    }
  }

  dialogEl.querySelectorAll('[data-offset-delta]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const delta = Number(btn.dataset.offsetDelta || 0);
      applyOffset(Number(currentDoc?.offset_ms || 0) + delta);
    });
  });

  offsetResetBtn.addEventListener('click', () => applyOffset(0));

  async function handleFileUpload(file) {
    if (!currentSong || !file) return;
    if (file.size > 512 * 1024) {
      snackbar({ message: t('lyricsDialog.fileTooLarge'), placement: 'top' });
      return;
    }
    importBtn.loading = true;
    importBtn.disabled = true;
    try {
      const ext = file.name.includes('.') ? file.name.split('.').pop().toLowerCase() : '';
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      const isKrcMagic =
        bytes.length >= 4 && bytes[0] === 0x6b && bytes[1] === 0x72 && bytes[2] === 0x63 && bytes[3] === 0x31;

      let payload;
      if (ext === 'krc' || ext === 'qrc' || isKrcMagic) {
        payload = {
          raw_base64: uint8ToBase64(bytes),
          filename: file.name,
          format_hint: formatHintEl.value || 'auto',
          offset_ms: currentDoc?.offset_ms || 0,
        };
      } else {
        const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
        rawTextEl.value = text;
        payload = {
          raw_text: text,
          filename: file.name,
          format_hint: formatHintEl.value || 'auto',
          offset_ms: currentDoc?.offset_ms || 0,
        };
      }

      currentDoc = await saveAdminLyricsApi(currentSong.id, payload);
      statusPhase = 'idle';
      renderCurrentStatus();
      snackbar({ message: t('lyricsDialog.importedFileToast', { filename: file.name }), placement: 'top' });
    } catch (err) {
      snackbar({ message: err.message || t('lyricsDialog.parseFileFailed'), placement: 'top' });
    } finally {
      importBtn.loading = false;
      importBtn.disabled = false;
    }
  }

  dropzoneEl.addEventListener('click', () => fileInputEl.click());
  dropzoneEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInputEl.click();
    }
  });
  dropzoneEl.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzoneEl.classList.add('is-dragover');
  });
  dropzoneEl.addEventListener('dragleave', () => {
    dropzoneEl.classList.remove('is-dragover');
  });
  dropzoneEl.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzoneEl.classList.remove('is-dragover');
    const file = e.dataTransfer?.files?.[0];
    if (file) handleFileUpload(file);
  });
  fileInputEl.addEventListener('change', () => {
    const file = fileInputEl.files?.[0];
    if (file) handleFileUpload(file);
    fileInputEl.value = '';
  });

  importBtn.addEventListener('click', async () => {
    if (!currentSong) return;
    const rawText = rawTextEl.value || '';
    if (!rawText.trim()) {
      snackbar({ message: t('lyricsDialog.pasteOrUploadPrompt'), placement: 'top' });
      return;
    }
    importBtn.loading = true;
    importBtn.disabled = true;
    try {
      currentDoc = await saveAdminLyricsApi(currentSong.id, {
        raw_text: rawText,
        format_hint: formatHintEl.value || 'auto',
        offset_ms: currentDoc?.offset_ms || 0,
      });
      statusPhase = 'idle';
      renderCurrentStatus();
      snackbar({ message: t('lyricsDialog.importedTextToast'), placement: 'top' });
    } catch (err) {
      snackbar({ message: err.message || t('lyricsDialog.parseTextFailed'), placement: 'top' });
    } finally {
      importBtn.loading = false;
      importBtn.disabled = false;
    }
  });

  async function open(song) {
    currentSong = song;
    currentDoc = null;
    candidates = [];
    previewCache = new Map();
    activeTab = 'search';
    tabsEl.value = 'search';
    syncTabPanels();
    rawTextEl.value = '';
    formatHintEl.value = 'auto';

    songNameEl.textContent = [song.title, song.artist].filter(Boolean).join(' · ') || t('lyricsDialog.defaultSongTitle');
    queryInputEl.value = [song.artist, song.title].filter(Boolean).join(' ');
    statusPhase = 'reading';
    candidatePhase = 'idle';
    candidateError = '';
    offsetRowEl.classList.add('hidden');
    renderCurrentStatus();
    renderCandidates();
    dialogEl.open = true;

    try {
      currentDoc = await fetchSongLyricsApi(song.id);
      statusPhase = 'idle';
      renderCurrentStatus();
      if (
        (!currentDoc || currentDoc.status === 'none') &&
        currentSong?.id === song.id &&
        dialogEl.open
      ) {
        runSearch();
      }
    } catch {
      statusPhase = 'error';
      renderCurrentStatus();
    }
  }

  function refreshLocale() {
    applyI18nToDom(dialogEl);
    if (currentSong) {
      songNameEl.textContent =
        [currentSong.title, currentSong.artist].filter(Boolean).join(' · ') || t('lyricsDialog.defaultSongTitle');
    }
    const selectedFormat = formatHintEl.value || 'auto';
    formatHintEl.value = '';
    formatHintEl.value = selectedFormat;
    if (dialogEl.open || currentSong) {
      renderCurrentStatus();
      renderCandidates();
    }
  }

  return { open, refreshLocale };
}
