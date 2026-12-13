import { setColorScheme } from 'mdui/functions/setColorScheme.js';
import { setTheme } from 'mdui/functions/setTheme.js';
import { buildPaletteFromHex } from './coverColor.js';

export const COLOR_KEY = 'class_jukebox_seed_color';
export const PLAYER_COLOR_KEY = 'class_jukebox_player_color_mode';
const THEME_KEY = 'class_jukebox_theme_mode';

export const DYNAMIC_COLOR_VALUE = 'dynamic';
export const DEFAULT_SEED_COLOR = '#006874';

let lastAppliedSchemeHex = '';

/**
 * Apply Material You scheme & ambient CSS color variables at runtime without touching localStorage.
 */
export function applyRuntimeColorScheme(hex, palette = null) {
  const safeHex = /^#[0-9a-fA-F]{6}$/.test(hex || '') ? hex.toLowerCase() : DEFAULT_SEED_COLOR;
  if (safeHex !== lastAppliedSchemeHex) {
    setColorScheme(safeHex, {
      customColors: [
        { name: 'success', value: '#2E7D32' },
        { name: 'warning', value: '#D97706' },
      ],
    });
    lastAppliedSchemeHex = safeHex;
  }

  if (typeof document !== 'undefined' && document.documentElement) {
    const resolved = palette || buildPaletteFromHex(safeHex);
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty('--cover-primary-rgb', resolved.primaryRgb);
    rootStyle.setProperty('--cover-secondary-rgb', resolved.secondaryRgb);
    rootStyle.setProperty('--cover-glass-rgb', resolved.glassTintRgb);
    rootStyle.setProperty('--cover-glow-rgb', resolved.glowRgb);
  }

  return safeHex;
}

export function applySeedColor(value, { storageKey = COLOR_KEY } = {}) {
  const isDynamic = value === DYNAMIC_COLOR_VALUE;
  const normalized = isDynamic
    ? DYNAMIC_COLOR_VALUE
    : /^#[0-9a-fA-F]{6}$/.test(value || '')
      ? value
      : DEFAULT_SEED_COLOR;

  applyRuntimeColorScheme(isDynamic ? DEFAULT_SEED_COLOR : normalized);

  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(storageKey, normalized);
  }
  return normalized;
}

export function applyThemeMode(mode) {
  const valid = ['auto', 'light', 'dark'].includes(mode) ? mode : 'auto';
  setTheme(valid);
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(THEME_KEY, valid);
  }
  return valid;
}

export function initTheme({
  colorStorageKey = COLOR_KEY,
  defaultColor = DEFAULT_SEED_COLOR,
} = {}) {
  const savedColor =
    (typeof localStorage !== 'undefined' ? localStorage.getItem(colorStorageKey) : null) ||
    defaultColor;
  const savedMode =
    (typeof localStorage !== 'undefined' ? localStorage.getItem(THEME_KEY) : null) || 'auto';
  const activeColor = applySeedColor(savedColor, { storageKey: colorStorageKey });
  const activeMode = applyThemeMode(savedMode);
  return { activeColor, activeMode };
}
