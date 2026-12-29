import { t } from '../i18n/index.js';

/**
 * Format millisecond offset into human-readable label (e.g. "+0.2s（提前）").
 */
export function formatOffsetLabel(offsetMs, locale = null) {
  const num = Number(offsetMs || 0);
  if (!Number.isFinite(num) || Math.round(num) === 0) {
    return '0.0s';
  }
  const tenths = Math.round(Math.abs(num) / 100);
  if (tenths === 0) {
    return '0.0s';
  }
  const seconds = (tenths / 10).toFixed(1);
  return num > 0
    ? t('lyrics.offsetEarly', { seconds }, locale)
    : t('lyrics.offsetLate', { seconds }, locale);
}
