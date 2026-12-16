import { formatOffsetLabel } from './lyricsSync.js';

const KNOWN_SOURCES = new Set(['qq', 'netease', 'kugou', 'lrclib', 'upload']);

function toFiniteMs(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function shiftTimestampMs(rawMs, offsetMs) {
  return Math.max(0, Math.round(toFiniteMs(rawMs, 0) - offsetMs));
}

function mapWords(syllables, fallbackText, fallbackStart, fallbackEnd, offsetMs, useSyllables) {
  if (useSyllables && Array.isArray(syllables) && syllables.length > 0) {
    const words = [];
    for (const syl of syllables) {
      if (!syl || typeof syl.text !== 'string' || syl.text.length === 0) continue;
      if (syl.start_ms === null || syl.start_ms === undefined || !Number.isFinite(Number(syl.start_ms))) {
        continue;
      }
      const startTime = shiftTimestampMs(syl.start_ms, offsetMs);
      const rawEnd =
        syl.end_ms !== null && syl.end_ms !== undefined && Number.isFinite(Number(syl.end_ms))
          ? Number(syl.end_ms)
          : Number(syl.start_ms);
      const endTime = Math.max(startTime, shiftTimestampMs(rawEnd, offsetMs));
      words.push({
        word: syl.text,
        startTime,
        endTime,
      });
    }
    if (words.length > 0) {
      return words;
    }
  }

  return [
    {
      word: typeof fallbackText === 'string' ? fallbackText : '',
      startTime: fallbackStart,
      endTime: Math.max(fallbackStart, fallbackEnd),
    },
  ];
}

/**
 * Convert a backend lyrics document into AMLL `LyricLine[]` structures with `offset_ms` baked into timestamps.
 */
export function convertBackendLyricsToAmllLines(doc) {
  if (
    !doc ||
    doc.status === 'none' ||
    doc.status === 'instrumental' ||
    !doc.is_synced ||
    !Array.isArray(doc.lines) ||
    doc.lines.length === 0
  ) {
    return [];
  }

  const offsetMs = Number.isFinite(Number(doc.offset_ms)) ? Number(doc.offset_ms) : 0;
  const isSyllable = Boolean(doc.is_syllable);
  const result = [];

  for (const line of doc.lines) {
    if (!line || line.start_ms === null || line.start_ms === undefined) continue;
    const rawStart = Number(line.start_ms);
    if (!Number.isFinite(rawStart)) continue;

    const rawEnd =
      line.end_ms !== null && line.end_ms !== undefined && Number.isFinite(Number(line.end_ms))
        ? Math.max(rawStart, Number(line.end_ms))
        : rawStart;

    const lineStart = shiftTimestampMs(rawStart, offsetMs);
    const lineEnd = Math.max(lineStart, shiftTimestampMs(rawEnd, offsetMs));
    const isDuet = line.alignment === 'right';
    const bgList = Array.isArray(line.bg_vocals) ? line.bg_vocals : [];
    const mainText = typeof line.text === 'string' ? line.text : '';
    const hasMainSyllables = Array.isArray(line.syllables) && line.syllables.some((s) => s?.text);

    if (!mainText && !hasMainSyllables && bgList.length === 0) {
      continue;
    }

    const words = mapWords(line.syllables, mainText, lineStart, lineEnd, offsetMs, isSyllable);
    let finalStart = lineStart;
    let finalEnd = lineEnd;
    for (const w of words) {
      if (w.startTime < finalStart) finalStart = w.startTime;
      if (w.endTime > finalEnd) finalEnd = w.endTime;
    }

    result.push({
      words,
      translatedLyric: typeof line.translation === 'string' ? line.translation : '',
      romanLyric: typeof line.romaji === 'string' ? line.romaji : '',
      startTime: finalStart,
      endTime: Math.max(finalStart, finalEnd),
      isBG: false,
      isDuet,
    });

    for (const bg of bgList) {
      if (!bg) continue;
      const bgText = typeof bg.text === 'string' ? bg.text : '';
      const hasBgSyllables = Array.isArray(bg.syllables) && bg.syllables.some((s) => s?.text);
      if (!bgText.trim() && !hasBgSyllables) continue;

      const rawBgStart = Number.isFinite(Number(bg.start_ms)) ? Number(bg.start_ms) : rawStart;
      const rawBgEnd = Number.isFinite(Number(bg.end_ms))
        ? Math.max(rawBgStart, Number(bg.end_ms))
        : rawBgStart;
      const bgStart = shiftTimestampMs(rawBgStart, offsetMs);
      const bgEnd = Math.max(bgStart, shiftTimestampMs(rawBgEnd, offsetMs));

      const bgWords = mapWords(bg.syllables, bgText, bgStart, bgEnd, offsetMs, isSyllable);
      let finalBgStart = bgStart;
      let finalBgEnd = bgEnd;
      for (const w of bgWords) {
        if (w.startTime < finalBgStart) finalBgStart = w.startTime;
        if (w.endTime > finalBgEnd) finalBgEnd = w.endTime;
      }

      result.push({
        words: bgWords,
        translatedLyric: typeof bg.translation === 'string' ? bg.translation : '',
        romanLyric: typeof bg.romaji === 'string' ? bg.romaji : '',
        startTime: finalBgStart,
        endTime: Math.max(finalBgStart, finalBgEnd),
        isBG: true,
        isDuet,
      });
    }
  }

  return result;
}

/**
 * Determine which lyrics overlay/stage mode should be displayed.
 */
export function getLyricsViewKind(doc, isLoading = false) {
  if (isLoading) return 'loading';
  if (doc?.status === 'instrumental') return 'instrumental';
  const lines = Array.isArray(doc?.lines) ? doc.lines : [];
  if (!doc || doc.status === 'none' || lines.length === 0) {
    return 'empty';
  }
  return doc.is_synced ? 'synced' : 'plain';
}

/**
 * Map internal play mode ('list' | 'single' | 'shuffle') to AMLL control atoms.
 */
export function mapPlayModeToAmllControls(playMode) {
  if (playMode === 'single') {
    return { repeatMode: 'one', isShuffleActive: false };
  }
  if (playMode === 'shuffle') {
    return { repeatMode: 'all', isShuffleActive: true };
  }
  return { repeatMode: 'all', isShuffleActive: false };
}

/**
 * Compute next internal play mode when AMLL's repeat button is clicked.
 */
export function resolveNextModeFromAmllRepeat(currentMode) {
  return currentMode === 'single' ? 'list' : 'single';
}

/**
 * Compute next internal play mode when AMLL's shuffle button is clicked.
 */
export function resolveNextModeFromAmllShuffle(currentMode) {
  return currentMode === 'shuffle' ? 'list' : 'shuffle';
}

/**
 * Build localized requester + dedication subtitle shown in AMLL MusicInfo album slot.
 */
export function buildSongDedicationText(song, tFn) {
  if (!song) return '';
  const parts = [];
  if (song.requester) {
    parts.push(tFn('common.requestedBy', { requester: song.requester }));
  }
  if (song.message) {
    parts.push(`“${song.message}”`);
  }
  return parts.join(' · ');
}

/**
 * Build localized lyrics source, sync mode, and offset attribution labels.
 */
export function buildLyricsAttributionText(doc, tFn) {
  const lines = Array.isArray(doc?.lines) ? doc.lines : [];
  if (!doc || doc.status === 'none' || doc.status === 'instrumental' || lines.length === 0) {
    return { sourceModeText: '', offsetText: '' };
  }

  const srcLabel = KNOWN_SOURCES.has(doc.source)
    ? tFn(`lyrics.provider.${doc.source}`)
    : doc.source || tFn('lyrics.fallbackSource');

  const modeLabel = doc.is_syllable
    ? tFn('lyrics.modeSyllable')
    : doc.is_synced
      ? tFn('lyrics.modeLine')
      : tFn('lyrics.modePlain');

  const sourceModeText = `${srcLabel} · ${modeLabel}`;
  const offsetText =
    doc.is_synced && Number(doc.offset_ms || 0) !== 0
      ? tFn('lyrics.offsetChip', { offset: formatOffsetLabel(doc.offset_ms) })
      : '';

  return { sourceModeText, offsetText };
}
