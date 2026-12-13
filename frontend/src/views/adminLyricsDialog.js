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
import { formatOffsetLabel } from '../lyrics/lyricsSync.js';
import { escapeHtml, formatDuration } from '../utils.js';

const PROVIDER_LABELS = {
  qq: 'QQ音乐',
  netease: '网易云音乐',
  kugou: '酷狗音乐',
  lrclib: 'LRCLIB',
  upload: '本地导入',
};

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
    return '当前未配置歌词';
  }
  const src = PROVIDER_LABELS[doc.source] || doc.source || '未知';
  const kind = doc.is_syllable ? '逐字歌词' : doc.is_synced ? '逐行歌词' : '纯文本歌词';
  const fmt = (doc.format || '').toUpperCase();
  const titlePart = doc.matched_title
    ? ` · 匹配：${doc.matched_title}${doc.matched_artist ? ` - ${doc.matched_artist}` : ''}`
    : '';
  return `${kind} · ${src}${fmt ? ` (${fmt})` : ''}${titlePart}`;
}

function renderCandidateBadge(cand, preview) {
  let type = cand.lyric_type || (cand.has_syllable_hint ? 'syllable' : 'unknown');
  if (preview) {
    type = preview.is_syllable ? 'syllable' : preview.is_synced ? 'line' : 'plain';
  }
  if (type === 'syllable') {
    return '<span class="lyrics-syl-tag">逐字</span>';
  }
  if (type === 'line') {
    return '<span class="lyrics-lrc-tag">逐行</span>';
  }
  if (type === 'plain') {
    return '<span class="lyrics-lrc-tag">纯文本</span>';
  }
  return '<span class="lyrics-unknown-tag">待检测</span>';
}

export function initAdminLyricsDialog(dialogEl) {
  let currentSong = null;
  let currentDoc = null;
  let candidates = [];
  let activeTab = 'search';
  let previewCache = new Map();

  dialogEl.innerHTML = `
    <div class="lyrics-dialog-body">
      <div class="lyrics-current-card">
        <div class="lyrics-current-row">
          <div class="lyrics-current-info">
            <div class="lyrics-song-name" id="admin-lyr-song-name">-</div>
            <div class="lyrics-status-text" id="admin-lyr-status">加载中...</div>
          </div>
          <div class="lyrics-current-actions">
            <mdui-button variant="tonal" icon="auto_awesome" id="admin-lyr-auto-btn">一键匹配</mdui-button>
            <mdui-button variant="text" icon="delete_outline" id="admin-lyr-clear-btn">清除</mdui-button>
          </div>
        </div>

        <div class="lyrics-offset-row" id="admin-lyr-offset-row">
          <span class="lyrics-offset-label">时间轴偏移：<strong id="admin-lyr-offset-val">0.0s</strong></span>
          <div class="lyrics-offset-btns">
            <mdui-button variant="outlined" size="small" data-offset-delta="-500">-0.5s</mdui-button>
            <mdui-button variant="outlined" size="small" data-offset-delta="-100">-0.1s</mdui-button>
            <mdui-button variant="text" size="small" id="admin-lyr-offset-reset">归零</mdui-button>
            <mdui-button variant="outlined" size="small" data-offset-delta="100">+0.1s</mdui-button>
            <mdui-button variant="outlined" size="small" data-offset-delta="500">+0.5s</mdui-button>
          </div>
        </div>
      </div>

      <mdui-tabs id="admin-lyr-tabs" value="search">
        <mdui-tab value="search" icon="search">多源在线搜索</mdui-tab>
        <mdui-tab value="import" icon="upload_file">本地文件 / 文本导入</mdui-tab>
      </mdui-tabs>

      <div id="admin-lyr-panel-search" class="lyrics-panel">
        <form id="admin-lyr-search-form" class="lyrics-search-row">
          <mdui-text-field
            id="admin-lyr-query"
            variant="outlined"
            label="搜索关键词（歌名 / 歌手）"
            clearable
            class="lyrics-search-input"
          ></mdui-text-field>
          <mdui-button type="submit" variant="filled" icon="search" id="admin-lyr-search-btn">搜索</mdui-button>
        </form>
        <div id="admin-lyr-candidates" class="lyrics-candidate-list"></div>
      </div>

      <div id="admin-lyr-panel-import" class="lyrics-panel hidden">
        <div id="admin-lyr-dropzone" class="lyrics-dropzone" tabindex="0">
          <mdui-icon name="upload_file"></mdui-icon>
          <div>点击选择或拖拽歌词文件到此处</div>
          <div class="lyrics-drop-hint">支持 .ttml / .yrc / .qrc / .krc（含加密二进制）/ .lrc / .txt（≤ 512KB）</div>
          <input
            type="file"
            id="admin-lyr-file-input"
            accept=".ttml,.lrc,.yrc,.qrc,.krc,.txt"
            class="hidden"
          />
        </div>

        <div class="lyrics-import-controls">
          <mdui-select id="admin-lyr-format-hint" variant="outlined" label="格式识别" value="auto">
            <mdui-menu-item value="auto">自动识别</mdui-menu-item>
            <mdui-menu-item value="ttml">Apple Music TTML</mdui-menu-item>
            <mdui-menu-item value="yrc">网易云 YRC</mdui-menu-item>
            <mdui-menu-item value="qrc">QQ音乐 QRC</mdui-menu-item>
            <mdui-menu-item value="krc">酷狗 KRC</mdui-menu-item>
            <mdui-menu-item value="lyricify">Lyricify Syllable</mdui-menu-item>
            <mdui-menu-item value="lrc">标准 / 增强 LRC</mdui-menu-item>
            <mdui-menu-item value="plain">纯文本歌词</mdui-menu-item>
          </mdui-select>
          <mdui-button variant="filled" icon="save" id="admin-lyr-import-btn">解析并保存文本</mdui-button>
        </div>

        <mdui-text-field
          id="admin-lyr-raw-text"
          variant="outlined"
          label="或在此直接粘贴歌词文本"
          rows="6"
        ></mdui-text-field>
      </div>
    </div>
    <mdui-button slot="action" variant="text" id="admin-lyr-close-btn">关闭</mdui-button>
  `;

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
    statusEl.textContent = summarizeStoredLyrics(currentDoc);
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
    if (!candidates.length) {
      candidatesEl.innerHTML = `<div class="lyrics-empty-hint">输入歌名点击「搜索」查看多平台逐字歌词候选</div>`;
      return;
    }

    candidatesEl.innerHTML = candidates
      .map((cand, idx) => {
        const key = `${cand.provider}:${cand.candidate_id}`;
        const providerLabel = PROVIDER_LABELS[cand.provider] || cand.provider;
        const durSec = cand.duration_ms ? Math.round(cand.duration_ms / 1000) : null;
        const durLabel = durSec ? formatDuration(durSec) : '--:--';
        const preview = previewCache.get(key);

        return `
          <div class="lyrics-cand-item" data-cand-idx="${idx}">
            <div class="lyrics-cand-top">
              <div class="lyrics-cand-meta">
                <div class="lyrics-cand-title">
                  <span class="lyrics-provider-tag">${escapeHtml(providerLabel)}</span>
                  <strong>${escapeHtml(cand.title || '未知曲目')}</strong>
                  ${renderCandidateBadge(cand, preview)}
                </div>
                <div class="lyrics-cand-sub">
                  ${escapeHtml(cand.artist || '未知歌手')}
                  ${cand.album ? ` · ${escapeHtml(cand.album)}` : ''}
                  · ${escapeHtml(durLabel)} · 匹配度 ${Math.round(cand.score || 0)}
                </div>
              </div>
              <div class="lyrics-cand-actions">
                <mdui-button variant="text" size="small" data-preview-idx="${idx}">预览</mdui-button>
                <mdui-button variant="filled" size="small" data-apply-idx="${idx}">应用</mdui-button>
              </div>
            </div>
            ${preview ? `
              <div class="lyrics-preview-box">
                <div class="lyrics-preview-head">
                  ${escapeHtml(preview.is_syllable ? '逐字歌词预览' : preview.is_synced ? '逐行歌词预览' : '文本预览')}
                  （展示前 ${preview.lines.length} / ${preview.total_lines} 行）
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
        snackbar({ message: err.message || '预览失败', placement: 'top' });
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
        renderCurrentStatus();
        snackbar({ message: '歌词已保存并实时同步到播放器', placement: 'top' });
      } catch (err) {
        snackbar({ message: err.message || '应用候选失败', placement: 'top' });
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
    candidatesEl.innerHTML = `<div class="lyrics-empty-hint">正在跨平台搜索逐字歌词...</div>`;
    try {
      const res = await searchAdminLyricsApi(currentSong.id, q);
      candidates = Array.isArray(res?.candidates) ? res.candidates : [];
      if (!q && res?.query) {
        queryInputEl.value = res.query;
      }
      previewCache = new Map();
      if (!candidates.length) {
        candidatesEl.innerHTML = `<div class="lyrics-empty-hint">未找到匹配的候选歌词，请尝试简化关键词</div>`;
      } else {
        renderCandidates();
      }
    } catch (err) {
      candidatesEl.innerHTML = `<div class="lyrics-empty-hint">${escapeHtml(err.message || '搜索失败')}</div>`;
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
      renderCurrentStatus();
      if (currentDoc?.status && currentDoc.status !== 'none') {
        snackbar({ message: '已自动匹配并保存最佳歌词', placement: 'top' });
      } else {
        snackbar({ message: '未自动命中歌词，可尝试下方手动搜索或导入', placement: 'top' });
      }
    } catch (err) {
      snackbar({ message: err.message || '自动匹配失败', placement: 'top' });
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
      renderCurrentStatus();
      snackbar({ message: '已清除该歌曲的本地歌词', placement: 'top' });
    } catch (err) {
      snackbar({ message: err.message || '清除失败', placement: 'top' });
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
      renderCurrentStatus();
    } catch (err) {
      snackbar({ message: err.message || '更新偏移失败', placement: 'top' });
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
      snackbar({ message: '歌词文件不能超过 512 KB', placement: 'top' });
      return;
    }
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

    importBtn.loading = true;
    importBtn.disabled = true;
    try {
      currentDoc = await saveAdminLyricsApi(currentSong.id, payload);
      renderCurrentStatus();
      snackbar({ message: `已导入并解析 ${file.name}`, placement: 'top' });
    } catch (err) {
      snackbar({ message: err.message || '歌词文件解析失败', placement: 'top' });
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
      snackbar({ message: '请先粘贴歌词文本或上传文件', placement: 'top' });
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
      renderCurrentStatus();
      snackbar({ message: '歌词已解析保存并实时同步到播放器', placement: 'top' });
    } catch (err) {
      snackbar({ message: err.message || '歌词文本解析失败', placement: 'top' });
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

    songNameEl.textContent = [song.title, song.artist].filter(Boolean).join(' · ') || '歌曲歌词管理';
    queryInputEl.value = [song.artist, song.title].filter(Boolean).join(' ');
    statusEl.textContent = '读取本地歌词状态...';
    offsetRowEl.classList.add('hidden');
    candidatesEl.innerHTML = `<div class="lyrics-empty-hint">输入歌名点击「搜索」查看多平台逐字歌词候选</div>`;
    dialogEl.open = true;

    try {
      currentDoc = await fetchSongLyricsApi(song.id);
      renderCurrentStatus();
    } catch {
      statusEl.textContent = '读取歌词状态失败';
    }
  }

  return { open };
}
