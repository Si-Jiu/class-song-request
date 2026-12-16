import { FALLBACK_COVER } from '../utils.js';

let cachedFallbackPngUrl = '';

/**
 * Build a small PNG data URL fallback so WebGL textures never receive an SVG data URI.
 */
export function getSafeFallbackCoverUrl() {
  if (cachedFallbackPngUrl) return cachedFallbackPngUrl;
  if (typeof document === 'undefined') return FALLBACK_COVER;

  try {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    if (!ctx) return FALLBACK_COVER;

    const grad = ctx.createLinearGradient(0, 0, 128, 128);
    grad.addColorStop(0, '#163542');
    grad.addColorStop(0.55, '#0f2430');
    grad.addColorStop(1, '#1d1c34');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 128);

    ctx.fillStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.beginPath();
    ctx.arc(48, 86, 12, 0, Math.PI * 2);
    ctx.arc(82, 78, 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(56, 36, 6, 50);
    ctx.fillRect(90, 28, 6, 50);
    ctx.fillRect(56, 28, 40, 10);

    cachedFallbackPngUrl = canvas.toDataURL('image/png');
    return cachedFallbackPngUrl;
  } catch {
    return FALLBACK_COVER;
  }
}

export function getSongCoverUrl(song) {
  return song?.id && song?.thumbnail ? `/api/songs/${song.id}/cover` : '';
}

function preloadImage(url) {
  return new Promise((resolve, reject) => {
    if (!url) {
      reject(new Error('Empty image URL'));
      return;
    }
    const img = new Image();
    img.referrerPolicy = 'no-referrer';
    img.onload = () => resolve(url);
    img.onerror = () => reject(new Error(`Failed to load image: ${url}`));
    img.src = url;
  });
}

/**
 * Resolve a CORS-safe, WebGL-compatible cover URL for AMLL Cover and BackgroundRender.
 */
export async function resolveSafeCoverUrl(song) {
  const fallback = getSafeFallbackCoverUrl();
  const proxyUrl = getSongCoverUrl(song);
  if (!proxyUrl) {
    return fallback;
  }
  try {
    return await preloadImage(proxyUrl);
  } catch {
    return fallback;
  }
}
