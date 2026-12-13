import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_LOCALE,
  MESSAGES,
  SUPPORTED_LOCALES,
  getLocale,
  initI18n,
  localizeAnnouncement,
  localizeClassName,
  onLocaleChange,
  setLocale,
  t,
} from '../src/i18n/index.js';

function extractPlaceholders(str) {
  return [...String(str).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
}

describe('i18n configuration & defaults', () => {
  beforeEach(() => {
    setLocale(DEFAULT_LOCALE, { persist: false, notify: false });
  });

  it('uses Traditional Chinese (zh-TW) as the default locale', () => {
    assert.equal(DEFAULT_LOCALE, 'zh-TW');
    assert.equal(initI18n(), 'zh-TW');
    assert.equal(getLocale(), 'zh-TW');
    assert.ok(SUPPORTED_LOCALES.includes('zh-TW'));
    assert.ok(SUPPORTED_LOCALES.includes('zh-CN'));
    assert.ok(SUPPORTED_LOCALES.includes('en'));
  });

  it('maintains strict 1:1 key parity and non-empty strings across all locales', () => {
    const baseKeys = Object.keys(MESSAGES['zh-TW']).sort();
    assert.ok(baseKeys.length > 100);

    for (const locale of SUPPORTED_LOCALES) {
      const dict = MESSAGES[locale];
      const keys = Object.keys(dict).sort();
      assert.deepEqual(keys, baseKeys, `Key mismatch in locale ${locale}`);

      for (const key of keys) {
        assert.equal(typeof dict[key], 'string', `Expected string for ${locale}:${key}`);
        assert.ok(dict[key].trim().length > 0, `Empty value for ${locale}:${key}`);
      }
    }
  });

  it('preserves matching interpolation placeholders across all locales', () => {
    const baseDict = MESSAGES['zh-TW'];
    for (const key of Object.keys(baseDict)) {
      const expectedVars = extractPlaceholders(baseDict[key]);
      for (const locale of SUPPORTED_LOCALES) {
        const actualVars = extractPlaceholders(MESSAGES[locale][key]);
        assert.deepEqual(
          actualVars,
          expectedVars,
          `Placeholder mismatch for ${locale}:${key}`,
        );
      }
    }
  });
});

describe('i18n runtime helpers', () => {
  beforeEach(() => {
    setLocale(DEFAULT_LOCALE, { persist: false, notify: false });
  });

  it('translates strings and interpolates parameters accurately', () => {
    assert.equal(t('app.defaultClassName'), '班級點歌台');
    assert.equal(t('player.playlistTitle'), '播放清單');
    assert.equal(t('status.downloading', { pct: 42 }), '下載中 42%');

    setLocale('zh-CN', { persist: false, notify: false });
    assert.equal(t('app.defaultClassName'), '班级点歌台');
    assert.equal(t('player.playlistTitle'), '播放列表');

    setLocale('en', { persist: false, notify: false });
    assert.equal(t('app.defaultClassName'), 'Class Jukebox');
    assert.equal(t('status.downloading', { pct: 42 }), 'Downloading 42%');
  });

  it('falls back gracefully for missing keys and invalid locales', () => {
    assert.equal(t('non.existent.key'), 'non.existent.key');
    assert.equal(setLocale('fr-FR', { persist: false, notify: false }), 'zh-TW');
  });

  it('notifies subscribers only when locale changes and supports unsubscribe', () => {
    const events = [];
    const unsub = onLocaleChange((loc) => events.push(loc));

    setLocale('zh-TW', { persist: false });
    assert.deepEqual(events, []);

    setLocale('zh-CN', { persist: false });
    setLocale('en', { persist: false });
    unsub();
    setLocale('zh-TW', { persist: false });

    assert.deepEqual(events, ['zh-CN', 'en']);
  });

  it('localizes stock settings while preserving admin-customized values', () => {
    setLocale('zh-TW', { persist: false, notify: false });
    assert.equal(localizeClassName('班级点歌台'), '班級點歌台');
    assert.equal(localizeClassName(''), '班級點歌台');
    assert.equal(localizeClassName('高二（3）班點歌台'), '高二（3）班點歌台');

    const stockScAnn =
      '粘贴歌曲或视频链接即可点歌，IT 委员审核通过后将自动使用 yt-dlp 下载至班级曲库。';
    assert.equal(localizeAnnouncement(stockScAnn), MESSAGES['zh-TW']['app.defaultAnnouncement']);
    assert.equal(localizeAnnouncement('自訂班級公告'), '自訂班級公告');
    assert.equal(localizeAnnouncement(''), '');
  });
});
