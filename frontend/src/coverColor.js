import {
  Hct,
  QuantizerCelebi,
  Score,
  argbFromHex,
  argbFromRgb,
  blueFromArgb,
  greenFromArgb,
  hexFromArgb,
  redFromArgb,
} from '@material/material-color-utilities';

export const DEFAULT_FALLBACK_HEX = '#006874';

const MAX_CACHE_ENTRIES = 200;
const MONOCHROME_SENTINEL_ARGB = 0xff000001;
const paletteCache = new Map();

function argbToRgbTuple(argb) {
  return `${redFromArgb(argb)}, ${greenFromArgb(argb)}, ${blueFromArgb(argb)}`;
}

function normalizeHex(hex) {
  return /^#[0-9a-fA-F]{6}$/.test(hex || '') ? String(hex).toLowerCase() : DEFAULT_FALLBACK_HEX;
}

/**
 * Derive ambient UI palette values (primary, analogous secondary, dark glass tint, glow) from a hex color.
 */
export function buildPaletteFromHex(hex, secondaryArgbOverride = null) {
  const safeHex = normalizeHex(hex);
  const primaryArgb = argbFromHex(safeHex);
  const hct = Hct.fromInt(primaryArgb);

  const secondaryArgb =
    typeof secondaryArgbOverride === 'number'
      ? secondaryArgbOverride
      : Hct.from((hct.hue + 28) % 360, Math.max(24, hct.chroma), hct.tone).toInt();

  const glassArgb = Hct.from(hct.hue, Math.min(28, hct.chroma * 0.45), 11).toInt();
  const glowArgb = Hct.from(hct.hue, Math.max(36, Math.min(68, hct.chroma)), 56).toInt();

  return {
    seedHex: safeHex,
    primaryRgb: argbToRgbTuple(primaryArgb),
    secondaryRgb: argbToRgbTuple(secondaryArgb),
    glassTintRgb: argbToRgbTuple(glassArgb),
    glowRgb: argbToRgbTuple(glowArgb),
    isFallback: false,
  };
}

/**
 * Quantize and score an RGBA pixel buffer via Material Color Utilities (`QuantizerCelebi` + `Score`).
 */
export function extractPaletteFromPixels(rgbaBytes, { fallbackHex = DEFAULT_FALLBACK_HEX } = {}) {
  const safeFallback = normalizeHex(fallbackHex);
  const pixels = [];

  if (rgbaBytes && typeof rgbaBytes.length === 'number') {
    for (let i = 0; i + 3 < rgbaBytes.length; i += 4) {
      const a = rgbaBytes[i + 3];
      if (a < 200) continue;
      pixels.push(argbFromRgb(rgbaBytes[i], rgbaBytes[i + 1], rgbaBytes[i + 2]));
    }
  }

  if (pixels.length === 0) {
    return { ...buildPaletteFromHex(safeFallback), isFallback: true };
  }

  const quantized = QuantizerCelebi.quantize(pixels, 64);
  const ranked = Score.score(quantized, {
    desired: 4,
    fallbackColorARGB: MONOCHROME_SENTINEL_ARGB,
    filter: true,
  });

  if (!ranked.length || ranked[0] === MONOCHROME_SENTINEL_ARGB) {
    return { ...buildPaletteFromHex(safeFallback), isFallback: true };
  }

  const primaryHex = hexFromArgb(ranked[0]).toLowerCase();
  const secondaryArgb = ranked.length > 1 ? ranked[1] : null;
  return buildPaletteFromHex(primaryHex, secondaryArgb);
}

function cachePalette(key, palette) {
  if (!key || !palette) return;
  if (paletteCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = paletteCache.keys().next().value;
    if (oldestKey !== undefined) {
      paletteCache.delete(oldestKey);
    }
  }
  paletteCache.set(key, palette);
}

/**
 * Load an image URL onto an offscreen 64x64 canvas and extract a Material You palette safely.
 * Never throws: returns fallback palette on CORS/network/decode errors.
 */
export async function extractPaletteFromUrl(imageUrl, { fallbackHex = DEFAULT_FALLBACK_HEX } = {}) {
  const safeFallback = normalizeHex(fallbackHex);
  const trimmed = String(imageUrl || '').trim();
  if (!trimmed || typeof Image === 'undefined' || typeof document === 'undefined') {
    return { ...buildPaletteFromHex(safeFallback), isFallback: true };
  }

  const cached = paletteCache.get(trimmed);
  if (cached) {
    return cached;
  }

  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      if (!trimmed.startsWith('data:')) {
        el.crossOrigin = 'anonymous';
      }
      el.decoding = 'async';
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image load failed'));
      el.src = trimmed;
    });

    const srcW = Math.max(1, img.naturalWidth || img.width || 64);
    const srcH = Math.max(1, img.naturalHeight || img.height || 64);
    const scale = Math.min(1, 64 / Math.max(srcW, srcH));
    const width = Math.max(1, Math.round(srcW * scale));
    const height = Math.max(1, Math.round(srcH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      return { ...buildPaletteFromHex(safeFallback), isFallback: true };
    }

    ctx.drawImage(img, 0, 0, width, height);
    const { data } = ctx.getImageData(0, 0, width, height);
    const palette = extractPaletteFromPixels(data, { fallbackHex: safeFallback });
    cachePalette(trimmed, palette);
    return palette;
  } catch {
    return { ...buildPaletteFromHex(safeFallback), isFallback: true };
  }
}
