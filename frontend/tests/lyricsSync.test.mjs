import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  INTERLUDE_EXIT_MS,
  INTERLUDE_GAP_MS,
  computeInterludeDotStates,
  computeLongSyllableGlow,
  computeLyricsFrame,
  computeLyricsScrollTarget,
  computeSyllableLift,
  computeSyllableProgress,
  formatOffsetLabel,
  isSameLyricsContent,
  resolveRecenterAction,
} from '../src/lyrics/lyricsSync.js';

const sampleSyllableDoc = {
  song_id: 1,
  status: 'found',
  source: 'ttml',
  format: 'ttml',
  is_synced: true,
  is_syllable: true,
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
      romaji: '',
      bg_vocals: [
        {
          start_ms: 8200,
          end_ms: 9000,
          text: '(Ooh)',
          syllables: [{ text: '(Ooh)', start_ms: 8200, end_ms: 9000 }],
        },
      ],
    },
    {
      start_ms: 8500,
      end_ms: 11000,
      text: '从出生那年就飘着',
      alignment: 'right',
      syllables: [{ text: '从出生那年就飘着', start_ms: 8500, end_ms: 11000 }],
      bg_vocals: [],
    },
    {
      start_ms: 17000,
      end_ms: 20000,
      text: '童年的荡秋千',
      alignment: 'left',
      syllables: [{ text: '童年的荡秋千', start_ms: 17000, end_ms: 20000 }],
      bg_vocals: [],
    },
  ],
};

describe('computeSyllableProgress', () => {
  it('clamps boundaries and handles zero-duration syllables safely', () => {
    assert.equal(computeSyllableProgress(500, 1000, 2000), 0);
    assert.equal(computeSyllableProgress(2500, 1000, 2000), 1);
    const mid = computeSyllableProgress(1500, 1000, 2000);
    assert.ok(mid > 0 && mid < 1);

    // Zero-duration syllable should never return NaN or Infinity
    assert.equal(computeSyllableProgress(6999, 7000, 7000), 0);
    assert.equal(computeSyllableProgress(7000, 7000, 7000), 1);
    assert.ok(Number.isFinite(computeSyllableProgress(7000, 7000, 6900)));
  });
});

describe('computeSyllableLift', () => {
  it('matches syllable fill progress 1:1 and stays lifted after completion', () => {
    assert.equal(computeSyllableLift(-0.2), 0);
    assert.equal(computeSyllableLift(0), 0);
    assert.equal(computeSyllableLift(0.25), 0.25);
    assert.equal(computeSyllableLift(0.5), 0.5);
    assert.equal(computeSyllableLift(0.75), 0.75);
    assert.equal(computeSyllableLift(1), 1);
    assert.equal(computeSyllableLift(1.5), 1);
  });
});

describe('computeLongSyllableGlow', () => {
  it('activates only for long sustained syllables while singing', () => {
    assert.equal(computeLongSyllableGlow(0.5, 200), 0);
    assert.equal(computeLongSyllableGlow(0, 1500), 0);
    assert.equal(computeLongSyllableGlow(1, 1500), 0);
    assert.ok(computeLongSyllableGlow(0.5, 1500) > 0.5);
  });
});

describe('computeLyricsFrame', () => {
  it('activates intro and inter-line interludes only when gap >= INTERLUDE_GAP_MS', () => {
    assert.equal(INTERLUDE_GAP_MS, 4000);

    const intro = computeLyricsFrame(sampleSyllableDoc, 2.0);
    assert.equal(intro.primaryIndex, -1);
    assert.equal(intro.interlude.active, true);
    assert.equal(intro.interlude.exiting, false);
    assert.equal(intro.interlude.anchorIndex, -1);
    assert.equal(intro.interlude.durationMs, 6000);
    assert.equal(intro.interlude.remainingMs, 4000);
    assert.ok(intro.interlude.progress > 0 && intro.interlude.progress < 1);

    const introEnding = computeLyricsFrame(sampleSyllableDoc, 5.6);
    assert.equal(introEnding.interlude.active, true);
    assert.equal(introEnding.interlude.exiting, true);
    assert.ok(introEnding.interlude.remainingMs <= INTERLUDE_EXIT_MS);

    const gapInterlude = computeLyricsFrame(sampleSyllableDoc, 14.0);
    assert.equal(gapInterlude.interlude.active, true);
    assert.equal(gapInterlude.interlude.exiting, false);
    assert.equal(gapInterlude.interlude.anchorIndex, 1);
    assert.equal(gapInterlude.interlude.durationMs, 6000);
    assert.equal(gapInterlude.interlude.remainingMs, 3000);

    const gapEnding = computeLyricsFrame(sampleSyllableDoc, 16.5);
    assert.equal(gapEnding.interlude.active, true);
    assert.equal(gapEnding.interlude.exiting, true);
  });

  it('computes high-contrast white breathing dots during interludes', () => {
    const startDots = computeInterludeDotStates(0.05, 500);
    const waveDots = computeInterludeDotStates(0.05, 1100);
    const lateDots = computeInterludeDotStates(0.95, 5000);

    assert.equal(startDots.length, 3);
    startDots.forEach((dot) => {
      assert.ok(dot.opacity >= 0.68 && dot.opacity <= 1);
      assert.ok(dot.liftPx <= 0);
    });
    assert.notEqual(startDots[0].scale, waveDots[0].scale);
    assert.equal(lateDots[0].opacity, 1);
    assert.equal(lateDots[1].opacity, 1);
  });

  it('supports overlapping duet lines and background vocal syllable progress', () => {
    const overlap = computeLyricsFrame(sampleSyllableDoc, 8.7);
    assert.deepEqual(overlap.activeIndices, [0, 1]);
    assert.equal(overlap.primaryIndex, 1);

    const line0 = overlap.activeSyllables.get(0);
    assert.ok(line0);
    assert.equal(line0.syllables[0].progress, 1);
    assert.equal(line0.syllables[0].lift, 1);
    assert.ok(line0.syllables[2].progress > 0 && line0.syllables[2].progress < 1);
    assert.equal(line0.syllables[2].lift, line0.syllables[2].progress);
    assert.ok(line0.bgVocals[0].syllables[0].progress > 0);
  });

  it('applies positive and negative offset_ms consistently', () => {
    const shiftedEarly = computeLyricsFrame({ ...sampleSyllableDoc, offset_ms: 1000 }, 5.5);
    assert.equal(shiftedEarly.effectiveMs, 6500);
    assert.deepEqual(shiftedEarly.activeIndices, [0]);

    const shiftedLate = computeLyricsFrame({ ...sampleSyllableDoc, offset_ms: -1000 }, 6.5);
    assert.equal(shiftedLate.effectiveMs, 5500);
    assert.deepEqual(shiftedLate.activeIndices, []);
  });

  it('handles unsynced plain-text lyrics without active lines or interlude', () => {
    const plainDoc = {
      song_id: 2,
      status: 'found',
      source: 'upload',
      format: 'plain',
      is_synced: false,
      is_syllable: false,
      offset_ms: 0,
      lines: [
        { start_ms: null, end_ms: null, text: '第一行' },
        { start_ms: null, end_ms: null, text: '第二行' },
      ],
    };
    const frame = computeLyricsFrame(plainDoc, 12.0);
    assert.equal(frame.isSynced, false);
    assert.deepEqual(frame.activeIndices, []);
    assert.equal(frame.interlude.active, false);
  });
});

describe('computeLyricsScrollTarget', () => {
  it('anchors the main lyric line consistently when romaji and translation expand height', () => {
    const compactTop = computeLyricsScrollTarget({
      lineTop: 600,
      lineHeight: 56,
      mainHeight: 40,
      viewportHeight: 600,
    });
    const expandedTop = computeLyricsScrollTarget({
      lineTop: 600,
      lineHeight: 160,
      mainHeight: 40,
      viewportHeight: 600,
    });
    assert.equal(expandedTop, compactTop);

    // Tall multi-line block nudges down to respect bottom 82% margin, while keeping >= 22% top clearance
    const tallTop = computeLyricsScrollTarget({
      lineTop: 600,
      lineHeight: 340,
      mainHeight: 80,
      viewportHeight: 600,
    });
    assert.ok(tallTop > compactTop);
    assert.ok(600 - tallTop >= 600 * 0.22 - 0.01);
  });
});

describe('formatOffsetLabel', () => {
  it('formats zero, positive, and negative offsets across locales', () => {
    assert.equal(formatOffsetLabel(0), '0.0s');
    assert.equal(formatOffsetLabel(200), '+0.2s（提前）');
    assert.equal(formatOffsetLabel(-350), '-0.4s（延後）');
    assert.equal(formatOffsetLabel(-350, 'zh-CN'), '-0.4s（延后）');
    assert.equal(formatOffsetLabel(200, 'en'), '+0.2s (Early)');
    assert.equal(formatOffsetLabel(-350, 'en'), '-0.4s (Late)');
  });
});

describe('resolveRecenterAction', () => {
  it('scrolls to top during intro waiting before the first lyric line', () => {
    assert.deepEqual(
      resolveRecenterAction({
        isSynced: true,
        lineCount: 10,
        primaryIndex: -1,
        hasActiveLine: false,
        interludePhase: 'visible',
        interludeAttached: true,
        interludeAtTop: true,
      }),
      { type: 'top' },
    );
    assert.deepEqual(
      resolveRecenterAction({
        isSynced: true,
        lineCount: 10,
        primaryIndex: -1,
        hasActiveLine: false,
        interludePhase: 'exiting',
        interludeAttached: true,
        interludeAtTop: true,
      }),
      { type: 'top' },
    );
    // Short intro (< INTERLUDE_GAP_MS) before first line also returns to top
    assert.deepEqual(
      resolveRecenterAction({
        isSynced: true,
        lineCount: 10,
        primaryIndex: -1,
        hasActiveLine: false,
        interludePhase: 'hidden',
        interludeAttached: false,
        interludeAtTop: false,
      }),
      { type: 'top' },
    );
  });

  it('focuses the interlude indicator during mid-song waiting gaps', () => {
    assert.deepEqual(
      resolveRecenterAction({
        isSynced: true,
        lineCount: 10,
        primaryIndex: 1,
        hasActiveLine: false,
        interludePhase: 'visible',
        interludeAttached: true,
        interludeAtTop: false,
      }),
      { type: 'interlude' },
    );
    assert.deepEqual(
      resolveRecenterAction({
        isSynced: true,
        lineCount: 10,
        primaryIndex: 1,
        hasActiveLine: false,
        interludePhase: 'exiting',
        interludeAttached: true,
        interludeAtTop: false,
      }),
      { type: 'interlude' },
    );
  });

  it('prefers the active singing line over an exiting interlude and handles short gaps or unsynced docs', () => {
    assert.deepEqual(
      resolveRecenterAction({
        isSynced: true,
        lineCount: 10,
        primaryIndex: 2,
        hasActiveLine: true,
        interludePhase: 'exiting',
        interludeAttached: true,
        interludeAtTop: false,
      }),
      { type: 'line', lineIndex: 2 },
    );
    assert.deepEqual(
      resolveRecenterAction({
        isSynced: true,
        lineCount: 10,
        primaryIndex: 2,
        hasActiveLine: false,
        interludePhase: 'hidden',
        interludeAttached: false,
        interludeAtTop: false,
      }),
      { type: 'line', lineIndex: 2 },
    );
    assert.deepEqual(
      resolveRecenterAction({
        isSynced: false,
        lineCount: 10,
        primaryIndex: -1,
      }),
      { type: 'none' },
    );
    assert.deepEqual(
      resolveRecenterAction({
        isSynced: true,
        lineCount: 0,
        primaryIndex: -1,
      }),
      { type: 'none' },
    );
  });
});

describe('isSameLyricsContent', () => {
  it('returns true when only offset_ms or updated_at differs on the same document', () => {
    const docA = { ...sampleSyllableDoc, offset_ms: 0, updated_at: '2026-12-14T10:00:00Z' };
    const docB = { ...sampleSyllableDoc, offset_ms: 500, updated_at: '2026-12-14T10:01:00Z' };
    assert.equal(isSameLyricsContent(docA, docB), true);
  });

  it('returns false when metadata, line contents, or none/null states differ', () => {
    assert.equal(isSameLyricsContent(null, sampleSyllableDoc), false);
    assert.equal(isSameLyricsContent(sampleSyllableDoc, null), false);
    assert.equal(isSameLyricsContent({ ...sampleSyllableDoc, status: 'none' }, sampleSyllableDoc), false);
    assert.equal(isSameLyricsContent(sampleSyllableDoc, { ...sampleSyllableDoc, song_id: 2 }), false);
    assert.equal(isSameLyricsContent(sampleSyllableDoc, { ...sampleSyllableDoc, source: 'qq' }), false);
    assert.equal(isSameLyricsContent(sampleSyllableDoc, { ...sampleSyllableDoc, format: 'qrc' }), false);
    assert.equal(isSameLyricsContent(sampleSyllableDoc, { ...sampleSyllableDoc, is_syllable: false }), false);
    const modifiedLines = sampleSyllableDoc.lines.map((line, i) =>
      i === 0 ? { ...line, text: '修改后的歌词' } : line,
    );
    assert.equal(isSameLyricsContent(sampleSyllableDoc, { ...sampleSyllableDoc, lines: modifiedLines }), false);
  });
});
