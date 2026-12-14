import { t } from '../i18n/index.js';

export const INTERLUDE_GAP_MS = 4000;
export const INTERLUDE_EXIT_MS = 620;
export const LONG_SYLLABLE_MS = 700;

function clamp01(value) {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

/**
 * Compute smooth [0, 1] fill progress for a single syllable or line at timeMs.
 */
export function computeSyllableProgress(timeMs, startMs, endMs) {
  if (!Number.isFinite(timeMs) || !Number.isFinite(startMs)) return 0;
  const safeEnd = Number.isFinite(endMs) ? endMs : startMs;
  if (safeEnd <= startMs) {
    return timeMs >= startMs ? 1 : 0;
  }
  if (timeMs <= startMs) return 0;
  if (timeMs >= safeEnd) return 1;

  const linear = (timeMs - startMs) / (safeEnd - startMs);
  // Subtle Apple-Music-like ease-out curve for crisp consonant entry and smooth tail
  return clamp01(linear * 0.85 + (1 - (1 - linear) * (1 - linear)) * 0.15);
}

/**
 * Compute upward float factor matching syllable fill progress [0, 1] 1:1.
 */
export function computeSyllableLift(progress) {
  return clamp01(progress);
}

/**
 * Compute extra emphasis glow/scale [0, 1] for long sustained syllables.
 */
export function computeLongSyllableGlow(progress, durationMs) {
  if (!Number.isFinite(durationMs) || durationMs < LONG_SYLLABLE_MS) return 0;
  if (progress <= 0 || progress >= 1) return 0;
  return clamp01(Math.sin(progress * Math.PI));
}

/**
 * Compute continuous breathing + countdown animation states for the 3 interlude dots.
 */
export function computeInterludeDotStates(progress, effectiveMs = 0) {
  const p = clamp01(progress);
  const tSec = (Number.isFinite(effectiveMs) ? effectiveMs : 0) / 1000;
  return [0, 1, 2].map((idx) => {
    const wave = 0.5 + 0.5 * Math.sin(tSec * 2.8 - idx * 0.85);
    const local = clamp01((p - idx / 3) * 3);
    const pulse = Math.sin(local * Math.PI);
    const opacity = clamp01(0.68 + 0.14 * wave + 0.32 * local);
    const scale = 0.86 + 0.1 * wave + 0.18 * pulse + 0.08 * local;
    const liftPx = -(1.4 * wave + 1.8 * pulse);
    const glow = clamp01(0.25 * wave + 0.75 * local);
    return { opacity, scale, liftPx, glow };
  });
}

function computeSyllableStates(syllables, effectiveMs) {
  if (!Array.isArray(syllables) || syllables.length === 0) return [];
  return syllables.map((syl) => {
    const start = Number(syl.start_ms ?? 0);
    const end = Math.max(start, Number(syl.end_ms ?? start));
    const progress = computeSyllableProgress(effectiveMs, start, end);
    const isActive = progress > 0 && progress < 1;
    const glow = computeLongSyllableGlow(progress, end - start);
    const lift = computeSyllableLift(progress);
    return { progress, isActive, lift, glow };
  });
}

/**
 * Compute the complete render frame for a given lyrics document and media playback time (seconds).
 */
export function computeLyricsFrame(lyricsDoc, mediaTimeSec) {
  const lines = Array.isArray(lyricsDoc?.lines) ? lyricsDoc.lines : [];
  const offsetMs = Number(lyricsDoc?.offset_ms || 0);
  const safeTimeSec = Number.isFinite(mediaTimeSec) ? mediaTimeSec : 0;
  const effectiveMs = Math.round(safeTimeSec * 1000 + offsetMs);
  const isSynced = Boolean(lyricsDoc?.is_synced);

  if (!isSynced || lines.length === 0) {
    return {
      effectiveMs,
      isSynced: false,
      activeIndices: [],
      primaryIndex: -1,
      nextIndex: lines.length > 0 ? 0 : -1,
      interlude: { active: false, exiting: false, anchorIndex: -1, progress: 0, durationMs: 0, remainingMs: 0 },
      distances: lines.map((_, idx) => idx + 1),
      activeSyllables: new Map(),
    };
  }

  const activeIndices = [];
  let lastStartedIndex = -1;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const start = Number(line.start_ms ?? 0);
    const end = Math.max(start, Number(line.end_ms ?? start));
    if (effectiveMs >= start) {
      lastStartedIndex = i;
    }
    if (effectiveMs >= start && effectiveMs < end) {
      activeIndices.push(i);
    }
  }

  const primaryIndex = activeIndices.length > 0 ? activeIndices[activeIndices.length - 1] : lastStartedIndex;
  const nextIndex = primaryIndex + 1 < lines.length ? primaryIndex + 1 : -1;

  // Determine interlude breathing dots before first line or in long instrumental gaps
  let interlude = { active: false, exiting: false, anchorIndex: -1, progress: 0, durationMs: 0, remainingMs: 0 };
  if (activeIndices.length === 0) {
    if (lastStartedIndex < 0) {
      const firstStart = Number(lines[0].start_ms ?? 0);
      if (firstStart >= INTERLUDE_GAP_MS && effectiveMs >= 0 && effectiveMs < firstStart) {
        const remainingMs = Math.max(0, firstStart - effectiveMs);
        interlude = {
          active: true,
          exiting: remainingMs <= INTERLUDE_EXIT_MS,
          anchorIndex: -1,
          progress: clamp01(effectiveMs / firstStart),
          durationMs: firstStart,
          remainingMs,
        };
      }
    } else if (lastStartedIndex + 1 < lines.length) {
      const prevLine = lines[lastStartedIndex];
      const nextLine = lines[lastStartedIndex + 1];
      const prevEnd = Math.max(Number(prevLine.start_ms ?? 0), Number(prevLine.end_ms ?? 0));
      const nextStart = Number(nextLine.start_ms ?? prevEnd);
      const gap = nextStart - prevEnd;
      if (gap >= INTERLUDE_GAP_MS && effectiveMs >= prevEnd && effectiveMs < nextStart) {
        const remainingMs = Math.max(0, nextStart - effectiveMs);
        interlude = {
          active: true,
          exiting: remainingMs <= INTERLUDE_EXIT_MS,
          anchorIndex: lastStartedIndex,
          progress: clamp01((effectiveMs - prevEnd) / gap),
          durationMs: gap,
          remainingMs,
        };
      }
    }
  }

  const activeSet = new Set(activeIndices);
  const anchorForDistance = primaryIndex >= 0 ? primaryIndex : 0;
  const distances = lines.map((_, idx) => {
    if (activeSet.has(idx)) return 0;
    return Math.min(4, Math.abs(idx - anchorForDistance));
  });

  const activeSyllables = new Map();
  for (const idx of activeIndices) {
    const line = lines[idx];
    activeSyllables.set(idx, {
      syllables: computeSyllableStates(line.syllables, effectiveMs),
      bgVocals: Array.isArray(line.bg_vocals)
        ? line.bg_vocals.map((bg) => ({
            syllables: computeSyllableStates(bg.syllables, effectiveMs),
            progress: computeSyllableProgress(effectiveMs, Number(bg.start_ms ?? 0), Number(bg.end_ms ?? 0)),
          }))
        : [],
    });
  }

  return {
    effectiveMs,
    isSynced: true,
    activeIndices,
    primaryIndex,
    nextIndex,
    interlude,
    distances,
    activeSyllables,
  };
}

/**
 * Compute viewport scrollTop that anchors the primary lyric line around 38% of viewport height
 * even when romaji/translation expand the block downward.
 */
export function computeLyricsScrollTarget({
  lineTop,
  lineHeight,
  mainHeight = lineHeight,
  viewportHeight,
  paddingTop = 8,
}) {
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0 || !Number.isFinite(lineTop)) {
    return 0;
  }
  const safeLineHeight = Number.isFinite(lineHeight) && lineHeight > 0 ? lineHeight : 0;
  const safeMainHeight = Number.isFinite(mainHeight) && mainHeight > 0 ? mainHeight : safeLineHeight;
  const safePaddingTop = Number.isFinite(paddingTop) ? paddingTop : 0;

  let targetTop = lineTop + safePaddingTop + safeMainHeight * 0.5 - viewportHeight * 0.38;

  const bottomOverflow = lineTop + safeLineHeight - (targetTop + viewportHeight * 0.82);
  if (bottomOverflow > 0) {
    targetTop += bottomOverflow;
  }

  const maxTop = lineTop - viewportHeight * 0.22;
  if (targetTop > maxTop) {
    targetTop = maxTop;
  }

  return Math.max(0, targetTop);
}

/**
 * Resolve where the viewport should scroll when recentering to the active playback position,
 * including intro/interlude waiting states before or between lyric lines.
 */
export function resolveRecenterAction({
  isSynced = false,
  lineCount = 0,
  primaryIndex = -1,
  hasActiveLine = false,
  interludePhase = 'hidden',
  interludeAttached = false,
  interludeAtTop = false,
} = {}) {
  if (!isSynced || !Number.isFinite(lineCount) || lineCount <= 0) {
    return { type: 'none' };
  }

  const safePrimary = Number.isFinite(primaryIndex) ? Math.trunc(primaryIndex) : -1;

  if (hasActiveLine && safePrimary >= 0 && safePrimary < lineCount) {
    return { type: 'line', lineIndex: safePrimary };
  }

  if ((interludePhase === 'visible' || interludePhase === 'exiting') && interludeAttached) {
    return interludeAtTop || safePrimary < 0 ? { type: 'top' } : { type: 'interlude' };
  }

  if (safePrimary >= 0 && safePrimary < lineCount) {
    return { type: 'line', lineIndex: safePrimary };
  }

  return { type: 'top' };
}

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

/**
 * Check whether two lyrics documents represent identical lyric lines/metadata
 * (differing only in offset_ms or timestamps such as updated_at) so UI state can update in place.
 */
export function isSameLyricsContent(prevDoc, nextDoc) {
  if (!prevDoc || !nextDoc) return false;
  if (prevDoc.status === 'none' || nextDoc.status === 'none') return false;
  const prevLines = Array.isArray(prevDoc.lines) ? prevDoc.lines : [];
  const nextLines = Array.isArray(nextDoc.lines) ? nextDoc.lines : [];
  if (prevLines.length === 0 || prevLines.length !== nextLines.length) return false;
  if (
    prevDoc.song_id !== nextDoc.song_id ||
    prevDoc.status !== nextDoc.status ||
    prevDoc.source !== nextDoc.source ||
    prevDoc.format !== nextDoc.format ||
    Boolean(prevDoc.is_synced) !== Boolean(nextDoc.is_synced) ||
    Boolean(prevDoc.is_syllable) !== Boolean(nextDoc.is_syllable) ||
    Boolean(prevDoc.has_translation) !== Boolean(nextDoc.has_translation) ||
    Boolean(prevDoc.has_romaji) !== Boolean(nextDoc.has_romaji)
  ) {
    return false;
  }
  return JSON.stringify(prevLines) === JSON.stringify(nextLines);
}
