import { setColorScheme } from 'mdui/functions/setColorScheme.js';
import { setTheme } from 'mdui/functions/setTheme.js';

const COLOR_KEY = 'class_jukebox_seed_color';
const THEME_KEY = 'class_jukebox_theme_mode';

export const DEFAULT_SEED_COLOR = '#006874';

export function applySeedColor(hex) {
  const safeHex = /^#[0-9a-fA-F]{6}$/.test(hex || '') ? hex : DEFAULT_SEED_COLOR;
  setColorScheme(safeHex, {
    customColors: [
      { name: 'success', value: '#2E7D32' },
      { name: 'warning', value: '#D97706' },
    ],
  });
  localStorage.setItem(COLOR_KEY, safeHex);
  return safeHex;
}

export function applyThemeMode(mode) {
  const valid = ['auto', 'light', 'dark'].includes(mode) ? mode : 'auto';
  setTheme(valid);
  localStorage.setItem(THEME_KEY, valid);
  return valid;
}

export function initTheme() {
  const savedColor = localStorage.getItem(COLOR_KEY) || DEFAULT_SEED_COLOR;
  const savedMode = localStorage.getItem(THEME_KEY) || 'auto';
  const activeColor = applySeedColor(savedColor);
  const activeMode = applyThemeMode(savedMode);
  return { activeColor, activeMode };
}
