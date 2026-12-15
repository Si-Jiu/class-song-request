import { t } from './i18n/index.js';

async function fetchJson(url) {
  const response = await fetch(url, { credentials: 'same-origin' });

  let data = null;
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    data = await response.json();
  }

  if (!response.ok) {
    const errMsg = data?.detail || t('common.requestFailed', { status: response.status });
    const err = new Error(errMsg);
    err.status = response.status;
    err.data = data;
    throw err;
  }
  return data;
}

/**
 * Fetch all completed songs from the backend across pages.
 */
export async function fetchCompletedSongs() {
  const pageSize = 500;
  const maxPages = 50;
  const collected = [];
  let offset = 0;

  for (let page = 0; page < maxPages; page += 1) {
    const res = await fetchJson(`/api/songs?status=completed&limit=${pageSize}&offset=${offset}`);
    const items = Array.isArray(res?.items) ? res.items : [];
    collected.push(...items);
    const total = Number(res?.total ?? collected.length);
    if (items.length === 0 || collected.length >= total) {
      break;
    }
    offset += items.length;
  }

  return collected;
}

/**
 * Load public config and completed songs for player initialization.
 */
export async function fetchPlayerInitialData() {
  const [cfg, songs] = await Promise.all([
    fetchJson('/api/config'),
    fetchCompletedSongs(),
  ]);
  return {
    settings: cfg?.settings || {},
    isAdmin: Boolean(cfg?.is_admin),
    songs,
  };
}

/**
 * Read stored lyrics for a song strictly from local backend SQLite cache.
 */
export async function fetchSongLyrics(songId) {
  const res = await fetchJson(`/api/songs/${songId}/lyrics`);
  return res?.lyrics || null;
}

/**
 * Subscribe to the SSE event stream for real-time library and settings updates.
 */
export function connectPlayerEvents({
  onStatus,
  onSongEvent,
  onSongDeleted,
  onSettingsUpdated,
  onLyricsUpdated,
  onReconnect,
} = {}) {
  let activeEventSource = null;
  let reconnectTimer = null;
  let hasConnectedOnce = false;
  let closed = false;

  function connect() {
    if (closed) return;
    if (activeEventSource) {
      activeEventSource.close();
      activeEventSource = null;
    }
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }

    onStatus?.('connecting');

    const es = new EventSource('/api/events');
    activeEventSource = es;

    es.addEventListener('connected', () => {
      onStatus?.('connected');
      if (hasConnectedOnce) {
        onReconnect?.();
      }
      hasConnectedOnce = true;
    });

    const handleSongPayload = (event) => {
      try {
        const payload = JSON.parse(event.data);
        if (payload?.song) {
          onSongEvent?.(payload.song);
        }
      } catch {
        // ignore malformed payload
      }
    };

    es.addEventListener('song_created', handleSongPayload);
    es.addEventListener('song_updated', handleSongPayload);

    es.addEventListener('song_deleted', (event) => {
      try {
        const payload = JSON.parse(event.data);
        if (payload?.id != null) {
          onSongDeleted?.(payload.id);
        }
      } catch {
        // ignore malformed payload
      }
    });

    es.addEventListener('settings_updated', (event) => {
      try {
        const payload = JSON.parse(event.data);
        if (payload?.settings) {
          onSettingsUpdated?.(payload.settings);
        }
      } catch {
        // ignore malformed payload
      }
    });

    es.addEventListener('song_lyrics_updated', (event) => {
      try {
        const payload = JSON.parse(event.data);
        if (payload?.song_id != null) {
          onLyricsUpdated?.(payload);
        }
      } catch {
        // ignore malformed payload
      }
    });

    es.onerror = () => {
      if (closed) return;
      onStatus?.('reconnecting');
      es.close();
      if (!reconnectTimer) {
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          connect();
        }, 3000);
      }
    };
  }

  connect();

  return () => {
    closed = true;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (activeEventSource) {
      activeEventSource.close();
      activeEventSource = null;
    }
  };
}
