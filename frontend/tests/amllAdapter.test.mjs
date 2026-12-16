import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildLyricsAttributionText,
  buildSongDedicationText,
  convertBackendLyricsToAmllLines,
  getLyricsViewKind,
  mapPlayModeToAmllControls,
  resolveNextModeFromAmllRepeat,
  resolveNextModeFromAmllShuffle,
} from '../src/lyrics/amllAdapter.js';
import { setLocale, t } from '../src/i18n/index.js';

const sampleSyllableDoc = {
  song_id: 1,
  status: 'found',
  source: 'qq',
  format: 'qrc',
  is_synced: true,
  is_syllable: true,
  has_translation: true,
  has_romaji: true,
  offset_ms: 0,
  lines: [
    {
      start_ms: 6000,
      end_ms: 9000,
      text: '故事的小黄花',
      alignment: 'left',
      syllables: [
        { text: '故事', start_ms: 6000, end_ms: 7000 },
        { text: '的', start_ms: 7000, end_ms: 7000 },
        { text: '小黄花', start_ms: 7200, end_ms: 9000 },
      ],
      translation: 'Little yellow flower',
      romaji: 'gu shi de xiao huang hua',
      bg_vocals: [
        {
          start_ms: 8200,
          end_ms: 9000,
          text: '(Ooh)',
          syllables: [{ text: '(Ooh)', start_ms: 8200, end_ms: 9000 }],
          translation: '（和声）',
          romaji: '',
        },
      ],
    },
    {
      start_ms: 8500,
      end_ms: 11000,
      text: '从出生那年就飘着',
      alignment: 'right',
      syllables: [{ text: '从出生那年就飘着', start_ms: 8500, end_ms: 11000 }],
      translation: '',
      romaji: '',
      bg_vocals: [],
    },
  ],
};

describe('convertBackendLyricsToAmllLines', () => {
  it('returns empty array for empty, none, instrumental, or unsynced docs', () => {
    assert.deepEqual(convertBackendLyricsToAmllLines(null), []);
    assert.deepEqual(convertBackendLyricsToAmllLines({ status: 'none', lines: [] }), []);
    assert.deepEqual(
      convertBackendLyricsToAmllLines({
        status: 'instrumental',
        is_synced: true,
        lines: [{ start_ms: 0, end_ms: 1000, text: '纯音乐' }],
      }),
      [],
    );
    assert.deepEqual(
      convertBackendLyricsToAmllLines({
        status: 'found',
        is_synced: false,
        lines: [{ start_ms: null, end_ms: null, text: 'Plain' }],
      }),
      [],
    );
  });

  it('converts syllable lines, duet alignment, and bg_vocals into valid AMLL LyricLine[]', () => {
    const lines = convertBackendLyricsToAmllLines(sampleSyllableDoc);
    assert.equal(lines.length, 3);

    assert.equal(lines[0].isBG, false);
    assert.equal(lines[0].isDuet, false);
    assert.equal(lines[0].startTime, 6000);
    assert.equal(lines[0].endTime, 9000);
    assert.equal(lines[0].translatedLyric, 'Little yellow flower');
    assert.equal(lines[0].romanLyric, 'gu shi de xiao huang hua');
    assert.deepEqual(lines[0].words, [
      { word: '故事', startTime: 6000, endTime: 7000 },
      { word: '的', startTime: 7000, endTime: 7000 },
      { word: '小黄花', startTime: 7200, endTime: 9000 },
    ]);

    // Background vocal emitted immediately after main line
    assert.equal(lines[1].isBG, true);
    assert.equal(lines[1].isDuet, false);
    assert.equal(lines[1].startTime, 8200);
    assert.equal(lines[1].endTime, 9000);
    assert.equal(lines[1].translatedLyric, '（和声）');
    assert.deepEqual(lines[1].words, [{ word: '(Ooh)', startTime: 8200, endTime: 9000 }]);

    // Duet line
    assert.equal(lines[2].isBG, false);
    assert.equal(lines[2].isDuet, true);
  });

  it('converts line-synced lyrics without syllables into single-word lines', () => {
    const lines = convertBackendLyricsToAmllLines({
      status: 'found',
      is_synced: true,
      is_syllable: false,
      offset_ms: 0,
      lines: [
        {
          start_ms: 1500,
          end_ms: 4200,
          text: 'Hello World',
          alignment: 'left',
          syllables: [],
          translation: '你好世界',
        },
      ],
    });
    assert.equal(lines.length, 1);
    assert.deepEqual(lines[0].words, [{ word: 'Hello World', startTime: 1500, endTime: 4200 }]);
    assert.equal(lines[0].translatedLyric, '你好世界');
  });

  it('applies offset_ms cleanly and clamps negative shifted timestamps to 0', () => {
    const lines = convertBackendLyricsToAmllLines({
      status: 'found',
      is_synced: true,
      is_syllable: true,
      offset_ms: 7000,
      lines: [
        {
          start_ms: 6000,
          end_ms: 9000,
          text: '故事',
          syllables: [
            { text: '故', start_ms: 6000, end_ms: 6500 },
            { text: '事', start_ms: 6800, end_ms: 9000 },
          ],
        },
      ],
    });

    assert.equal(lines.length, 1);
    assert.equal(lines[0].startTime, 0);
    assert.equal(lines[0].endTime, 2000);
    assert.deepEqual(lines[0].words, [
      { word: '故', startTime: 0, endTime: 0 },
      { word: '事', startTime: 0, endTime: 2000 },
    ]);

    for (const line of lines) {
      assert.ok(Number.isFinite(line.startTime) && line.startTime >= 0);
      assert.ok(Number.isFinite(line.endTime) && line.endTime >= line.startTime);
      for (const word of line.words) {
        assert.ok(Number.isFinite(word.startTime) && word.startTime >= 0);
        assert.ok(Number.isFinite(word.endTime) && word.endTime >= word.startTime);
      }
    }
  });
});

describe('getLyricsViewKind', () => {
  it('distinguishes loading, instrumental, empty, plain, and synced states', () => {
    assert.equal(getLyricsViewKind(null, true), 'loading');
    assert.equal(getLyricsViewKind({ status: 'instrumental', lines: [] }, false), 'instrumental');
    assert.equal(getLyricsViewKind(null, false), 'empty');
    assert.equal(getLyricsViewKind({ status: 'none', lines: [] }, false), 'empty');
    assert.equal(
      getLyricsViewKind({ status: 'found', is_synced: false, lines: [{ text: 'abc' }] }, false),
      'plain',
    );
    assert.equal(getLyricsViewKind(sampleSyllableDoc, false), 'synced');
  });
});

describe('play mode mapping & transitions', () => {
  it('maps internal play modes to AMLL repeatMode & shuffle atoms', () => {
    assert.deepEqual(mapPlayModeToAmllControls('list'), {
      repeatMode: 'all',
      isShuffleActive: false,
    });
    assert.deepEqual(mapPlayModeToAmllControls('single'), {
      repeatMode: 'one',
      isShuffleActive: false,
    });
    assert.deepEqual(mapPlayModeToAmllControls('shuffle'), {
      repeatMode: 'all',
      isShuffleActive: true,
    });
  });

  it('resolves next play mode from AMLL repeat and shuffle clicks', () => {
    assert.equal(resolveNextModeFromAmllRepeat('list'), 'single');
    assert.equal(resolveNextModeFromAmllRepeat('single'), 'list');
    assert.equal(resolveNextModeFromAmllRepeat('shuffle'), 'single');

    assert.equal(resolveNextModeFromAmllShuffle('list'), 'shuffle');
    assert.equal(resolveNextModeFromAmllShuffle('shuffle'), 'list');
    assert.equal(resolveNextModeFromAmllShuffle('single'), 'shuffle');
  });
});

describe('metadata & attribution text helpers', () => {
  it('builds localized dedication text and lyrics attribution text', () => {
    setLocale('zh-CN', { persist: false, notify: false });
    assert.equal(
      buildSongDedicationText({ requester: '小明', message: '祝期末顺利' }, t),
      '小明 点播 · “祝期末顺利”',
    );
    assert.equal(buildSongDedicationText({ requester: '小明', message: '' }, t), '小明 点播');
    assert.equal(buildSongDedicationText(null, t), '');

    assert.deepEqual(buildLyricsAttributionText({ ...sampleSyllableDoc, offset_ms: 300 }, t), {
      sourceModeText: 'QQ音乐 · 逐字',
      offsetText: '偏移 +0.3s（提前）',
    });
    assert.deepEqual(buildLyricsAttributionText({ status: 'none', lines: [] }, t), {
      sourceModeText: '',
      offsetText: '',
    });
  });
});
