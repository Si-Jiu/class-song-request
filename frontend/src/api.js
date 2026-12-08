import { notify, patchSongProgress, removeSongById, state, upsertSong } from './state.js';

async function request(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && !(options.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
  }
  const response = await fetch(url, {
    credentials: 'same-origin',
    ...options,
    headers,
  });

  let data = null;
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    data = await response.json();
  }

  if (!response.ok) {
    const errMsg = data?.detail || `请求失败（HTTP ${response.status}）`;
    const err = new Error(errMsg);
    err.status = response.status;
    err.data = data;
    throw err;
  }
  return data;
}

export async function loadInitialData() {
  const [cfg, listRes] = await Promise.all([
    request('/api/config'),
    request('/api/songs?limit=200'),
  ]);
  state.settings = cfg.settings;
  state.isAdmin = Boolean(cfg.is_admin);
  state.usingDefaultPassword = Boolean(cfg.using_default_password);
  state.maxFilesizeMb = cfg.max_filesize_mb || 150;
  state.songs = listRes.items || [];
  if (listRes.counts) {
    state.counts = listRes.counts;
  }
  notify('init');
  if (state.isAdmin) {
    loadAdminSettings().catch(() => {});
  }
}

export async function refreshSongs() {
  const res = await request('/api/songs?limit=200');
  state.songs = res.items || [];
  if (res.counts) {
    state.counts = res.counts;
  }
  notify('songs');
}

export function probeUrlApi(url) {
  return request('/api/probe', {
    method: 'POST',
    body: JSON.stringify({ url }),
  });
}

export async function submitSongApi(payload) {
  const res = await request('/api/songs', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  if (res.song) {
    upsertSong(res.song);
    notify('songs');
  }
  return res.song;
}

export async function loginAdminApi(password) {
  const res = await request('/api/admin/login', {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
  state.isAdmin = Boolean(res.authenticated);
  state.usingDefaultPassword = Boolean(res.using_default_password);
  await loadAdminSettings().catch(() => {});
  notify('auth');
  return res;
}

export async function logoutAdminApi() {
  await request('/api/admin/logout', { method: 'POST' });
  state.isAdmin = false;
  state.diagnostics = null;
  notify('auth');
}

export async function approveSongApi(songId, format) {
  const res = await request(`/api/admin/songs/${songId}/approve`, {
    method: 'POST',
    body: JSON.stringify({ format }),
  });
  if (res.song) {
    upsertSong(res.song);
    notify('songs');
  }
  return res.song;
}

export async function rejectSongApi(songId, reason) {
  const res = await request(`/api/admin/songs/${songId}/reject`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
  if (res.song) {
    upsertSong(res.song);
    notify('songs');
  }
  return res.song;
}

export async function retrySongApi(songId, format) {
  const res = await request(`/api/admin/songs/${songId}/retry`, {
    method: 'POST',
    body: JSON.stringify({ format }),
  });
  if (res.song) {
    upsertSong(res.song);
    notify('songs');
  }
  return res.song;
}

export async function deleteSongApi(songId, deleteFile = true) {
  await request(`/api/admin/songs/${songId}?delete_file=${deleteFile ? 'true' : 'false'}`, {
    method: 'DELETE',
  });
  removeSongById(songId);
  notify('songs');
}

export async function loadAdminSettings() {
  const res = await request('/api/admin/settings');
  state.settings = res.settings;
  state.diagnostics = res.diagnostics;
  notify('settings');
  return res;
}

export async function updateAdminSettingsApi(updates) {
  const res = await request('/api/admin/settings', {
    method: 'PATCH',
    body: JSON.stringify(updates),
  });
  state.settings = res.settings;
  state.diagnostics = res.diagnostics;
  notify('settings');
  return res;
}

let activeEventSource = null;
let reconnectTimer = null;
let hasConnectedOnce = false;

export function connectEventStream() {
  if (activeEventSource) {
    activeEventSource.close();
    activeEventSource = null;
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  state.sseStatus = 'connecting';
  notify('sse');

  const es = new EventSource('/api/events');
  activeEventSource = es;

  es.addEventListener('connected', () => {
    state.sseStatus = 'connected';
    notify('sse');
    if (hasConnectedOnce) {
      refreshSongs().catch(() => {});
    }
    hasConnectedOnce = true;
  });

  es.addEventListener('song_created', (event) => {
    try {
      const payload = JSON.parse(event.data);
      if (payload.song) {
        upsertSong(payload.song);
        notify('songs');
      }
    } catch {
      // ignore malformed payload
    }
  });

  es.addEventListener('song_updated', (event) => {
    try {
      const payload = JSON.parse(event.data);
      if (payload.song) {
        upsertSong(payload.song);
        notify('songs');
      }
    } catch {
      // ignore
    }
  });

  es.addEventListener('song_progress', (event) => {
    try {
      const payload = JSON.parse(event.data);
      patchSongProgress(payload);
      notify({ type: 'progress', payload });
    } catch {
      // ignore
    }
  });

  es.addEventListener('song_deleted', (event) => {
    try {
      const payload = JSON.parse(event.data);
      if (payload.id) {
        removeSongById(payload.id);
        notify('songs');
      }
    } catch {
      // ignore
    }
  });

  es.addEventListener('settings_updated', (event) => {
    try {
      const payload = JSON.parse(event.data);
      if (payload.settings) {
        state.settings = payload.settings;
        notify('settings');
      }
    } catch {
      // ignore
    }
  });

  es.onerror = () => {
    state.sseStatus = 'reconnecting';
    notify('sse');
    es.close();
    if (!reconnectTimer) {
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connectEventStream();
      }, 3000);
    }
  };
}
