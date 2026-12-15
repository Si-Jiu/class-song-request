import en from './locales/en.js';
import zhCN from './locales/zh-CN.js';
import zhTW from './locales/zh-TW.js';

export const DEFAULT_LOCALE = 'zh-TW';
export const STORAGE_KEY = 'class_jukebox_locale';

export const LOCALE_OPTIONS = [
  { code: 'zh-TW', label: '繁體中文' },
  { code: 'zh-CN', label: '简体中文' },
  { code: 'en', label: 'English' },
];

export const MESSAGES = {
  'zh-TW': zhTW,
  'zh-CN': zhCN,
  en,
};

export const SUPPORTED_LOCALES = Object.keys(MESSAGES);

const STOCK_CLASS_NAMES = new Set(
  SUPPORTED_LOCALES.map((loc) => MESSAGES[loc]['app.defaultClassName']),
);
const STOCK_ANNOUNCEMENTS = new Set(
  SUPPORTED_LOCALES.map((loc) => MESSAGES[loc]['app.defaultAnnouncement']),
);

const listeners = new Set();
let currentLocale = DEFAULT_LOCALE;

function safeGetStoredLocale() {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return SUPPORTED_LOCALES.includes(raw) ? raw : null;
  } catch {
    return null;
  }
}

function safeSetDocumentLang(locale) {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = locale;
  }
}

export function initI18n() {
  const saved = safeGetStoredLocale();
  currentLocale = saved || DEFAULT_LOCALE;
  safeSetDocumentLang(currentLocale);
  return currentLocale;
}

export function getLocale() {
  return currentLocale;
}

export function setLocale(nextLocale, { persist = true, notify = true } = {}) {
  const normalized = SUPPORTED_LOCALES.includes(nextLocale) ? nextLocale : DEFAULT_LOCALE;
  const changed = normalized !== currentLocale;
  currentLocale = normalized;

  if (persist && typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(STORAGE_KEY, normalized);
    } catch {
      // Ignore storage quota / private mode failures
    }
  }

  safeSetDocumentLang(normalized);

  if (notify && changed) {
    for (const fn of listeners) {
      fn(normalized);
    }
  }
  return currentLocale;
}

export function onLocaleChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * Resolve a localized string by key with optional `{placeholder}` interpolation.
 */
export function t(key, params = {}, localeOverride = null) {
  const loc = SUPPORTED_LOCALES.includes(localeOverride) ? localeOverride : currentLocale;
  const template = MESSAGES[loc]?.[key] ?? MESSAGES[DEFAULT_LOCALE]?.[key] ?? key;
  if (!params || typeof params !== 'object') {
    return template;
  }
  return String(template).replace(/\{(\w+)\}/g, (match, token) => {
    if (Object.hasOwn(params, token) && params[token] !== undefined && params[token] !== null) {
      return String(params[token]);
    }
    return match;
  });
}

/**
 * Translate declarative HTML attributes (`data-i18n*`) across `root` without clobbering slots.
 */
export function applyI18nToDom(root = typeof document !== 'undefined' ? document : null) {
  if (!root) return;

  root.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.dataset.i18n;
    if (key) el.textContent = t(key);
  });

  const attrBindings = [
    ['[data-i18n-title]', 'i18nTitle', 'title'],
    ['[data-i18n-aria-label]', 'i18nAriaLabel', 'aria-label'],
    ['[data-i18n-placeholder]', 'i18nPlaceholder', 'placeholder'],
    ['[data-i18n-label]', 'i18nLabel', 'label'],
    ['[data-i18n-headline]', 'i18nHeadline', 'headline'],
    ['[data-i18n-content]', 'i18nContent', 'content'],
    ['[data-i18n-alt]', 'i18nAlt', 'alt'],
  ];

  for (const [selector, dataProp, attrName] of attrBindings) {
    root.querySelectorAll(selector).forEach((el) => {
      const key = el.dataset[dataProp];
      if (key) el.setAttribute(attrName, t(key));
    });
  }

  root.querySelectorAll('[data-i18n-reason]').forEach((el) => {
    const key = el.dataset.i18nReason;
    if (key) el.dataset.reason = t(key);
  });
}

/**
 * Localize stock default class name while preserving admin-customized titles verbatim.
 */
export function localizeClassName(value, localeOverride = null) {
  const trimmed = String(value || '').trim();
  if (!trimmed || STOCK_CLASS_NAMES.has(trimmed)) {
    return t('app.defaultClassName', {}, localeOverride);
  }
  return trimmed;
}

/**
 * Localize stock default announcement while preserving admin-customized notices verbatim.
 */
export function localizeAnnouncement(value, localeOverride = null) {
  const trimmed = String(value || '').trim();
  if (!trimmed) return '';
  if (STOCK_ANNOUNCEMENTS.has(trimmed)) {
    return t('app.defaultAnnouncement', {}, localeOverride);
  }
  return trimmed;
}
