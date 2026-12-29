import { t } from './i18n/index.js';

const FALLBACK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><rect width="120" height="120" fill="#cde7ec"/><path d="M74 30v42.2A12.8 12.8 0 1 0 82 84V44h16V30H74zm-28 16v30.2A12.8 12.8 0 1 0 54 88V46H46z" fill="#006874" opacity="0.72"/></svg>`;

export const FALLBACK_COVER = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(FALLBACK_SVG)}`;

export function songCoverUrl(song) {
  if (!song || !song.id || !song.thumbnail) return FALLBACK_COVER;
  return `/api/songs/${song.id}/cover`;
}

export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function formatDuration(seconds) {
  if (seconds === null || seconds === undefined || Number.isNaN(Number(seconds))) {
    return '';
  }
  const total = Math.max(0, Math.floor(Number(seconds)));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatFileSize(bytes) {
  if (!bytes || bytes <= 0) return '';
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${bytes} B`;
}

export function formatRelativeTime(iso) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec < 30) return t('time.justNow');
  if (diffSec < 3600) return t('time.minutesAgo', { n: Math.floor(diffSec / 60) });
  if (diffSec < 86400) return t('time.hoursAgo', { n: Math.floor(diffSec / 3600) });
  const d = new Date(ts);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${m}-${day} ${hh}:${mm}`;
}

export function statusMeta(song) {
  switch (song.status) {
    case 'pending':
      return { label: t('status.pending'), icon: 'schedule', cssClass: 'status-pending' };
    case 'queued':
      return { label: t('status.queued'), icon: 'hourglass_top', cssClass: 'status-queued' };
    case 'downloading': {
      const pct = Math.round(Number(song.progress || 0));
      return {
        label: t('status.downloading', { pct }),
        icon: 'downloading',
        cssClass: 'status-downloading',
      };
    }
    case 'completed':
      return { label: t('status.completed'), icon: 'check_circle', cssClass: 'status-completed' };
    case 'rejected':
      return { label: t('status.rejected'), icon: 'cancel', cssClass: 'status-rejected' };
    case 'failed':
      return { label: t('status.failed'), icon: 'error', cssClass: 'status-failed' };
    default:
      return { label: song.status || t('status.unknown'), icon: 'help', cssClass: 'status-queued' };
  }
}

export function bindCoverFallbacks(root = document) {
  root.querySelectorAll('img[data-cover-img]').forEach((img) => {
    if (img.dataset.boundFallback) return;
    img.dataset.boundFallback = '1';
    img.addEventListener('error', () => {
      if (img.src !== FALLBACK_COVER) {
        img.src = FALLBACK_COVER;
      }
    });
  });
}

export function formatLabel(fmt) {
  if (!fmt) return 'MP3';
  return String(fmt).toUpperCase();
}
