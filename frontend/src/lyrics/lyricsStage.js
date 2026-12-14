import { t } from '../i18n/index.js';
import {
  computeInterludeDotStates,
  computeLyricsFrame,
  computeLyricsScrollTarget,
  computeSyllableLift,
  computeSyllableProgress,
  formatOffsetLabel,
  isSameLyricsContent,
  resolveRecenterAction,
} from './lyricsSync.js';

const PREF_KEYS = {
  translation: 'class_jukebox_lyrics_show_translation',
  romaji: 'class_jukebox_lyrics_show_romaji',
};

const KNOWN_SOURCES = new Set(['qq', 'netease', 'kugou', 'lrclib', 'upload']);

function getSourceLabel(source) {
  if (KNOWN_SOURCES.has(source)) {
    return t(`lyrics.provider.${source}`);
  }
  return source || t('lyrics.fallbackSource');
}

function loadBoolPref(key, fallback) {
  const raw = localStorage.getItem(key);
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return fallback;
}

/**
 * Apple Music style read-only syllable lyrics stage with 60fps rAF updates.
 */
export function createLyricsStage(containerEl, { onSeek } = {}) {
  containerEl.innerHTML = '';
  containerEl.classList.add('am-lyrics-stage');

  // Top utility bar inside lyrics pane
  const toolbarEl = document.createElement('div');
  toolbarEl.className = 'am-lyrics-toolbar';

  const badgeGroupEl = document.createElement('div');
  badgeGroupEl.className = 'am-lyrics-badges';

  const sourceChipEl = document.createElement('span');
  sourceChipEl.className = 'am-chip hidden';

  const offsetChipEl = document.createElement('span');
  offsetChipEl.className = 'am-chip hidden';

  const plainChipEl = document.createElement('span');
  plainChipEl.className = 'am-chip hidden';

  badgeGroupEl.append(sourceChipEl, offsetChipEl, plainChipEl);

  const toggleGroupEl = document.createElement('div');
  toggleGroupEl.className = 'am-lyrics-toggles';

  const transBtnEl = document.createElement('button');
  transBtnEl.type = 'button';
  transBtnEl.className = 'am-toggle-pill hidden';

  const romaBtnEl = document.createElement('button');
  romaBtnEl.type = 'button';
  romaBtnEl.className = 'am-toggle-pill hidden';

  toggleGroupEl.append(transBtnEl, romaBtnEl);
  toolbarEl.append(badgeGroupEl, toggleGroupEl);

  // Scroll viewport
  const viewportEl = document.createElement('div');
  viewportEl.className = 'am-lyrics-viewport';

  const listEl = document.createElement('div');
  listEl.className = 'am-lyrics-list';
  viewportEl.appendChild(listEl);

  // Empty / loading / instrumental placeholder
  const emptyEl = document.createElement('div');
  emptyEl.className = 'am-lyrics-empty hidden';

  const emptyIconEl = document.createElement('mdui-icon');
  emptyIconEl.setAttribute('name', 'music_note--outlined');
  const emptyTitleEl = document.createElement('div');
  emptyTitleEl.className = 'am-lyrics-empty-title';
  const emptyDescEl = document.createElement('div');
  emptyDescEl.className = 'am-lyrics-empty-desc';
  emptyEl.append(emptyIconEl, emptyTitleEl, emptyDescEl);

  // Return-to-current floating pill
  const recenterBtnEl = document.createElement('button');
  recenterBtnEl.type = 'button';
  recenterBtnEl.className = 'am-recenter-btn hidden';
  const recenterIconEl = document.createElement('mdui-icon');
  recenterIconEl.setAttribute('name', 'my_location');
  const recenterTextEl = document.createElement('span');
  recenterBtnEl.append(recenterIconEl, recenterTextEl);

  // Interlude indicator element (re-anchored smoothly before target line)
  const interludeEl = document.createElement('div');
  interludeEl.className = 'am-interlude';
  const interludeDotsWrapEl = document.createElement('div');
  interludeDotsWrapEl.className = 'am-interlude-dots';
  const interludeDots = [0, 1, 2].map(() => {
    const dot = document.createElement('span');
    dot.className = 'am-interlude-dot';
    interludeDotsWrapEl.appendChild(dot);
    return dot;
  });
  interludeEl.appendChild(interludeDotsWrapEl);

  containerEl.append(toolbarEl, viewportEl, emptyEl, recenterBtnEl);

  const stageState = {
    doc: null,
    loading: false,
    playing: false,
    visible: false,
    showTranslation: loadBoolPref(PREF_KEYS.translation, true),
    showRomaji: loadBoolPref(PREF_KEYS.romaji, false),
    mediaProvider: null,
    lineRefs: [],
    prevActiveSet: new Set(),
    lastPrimaryIndex: -2,
    interludePhase: 'hidden',
    userBrowsingUntil: 0,
    browsingTimer: null,
    rafId: null,
  };

  interludeEl.addEventListener('animationend', (event) => {
    if (
      event.target === interludeEl &&
      event.animationName === 'amInterludeCollapse' &&
      stageState.interludePhase === 'exiting'
    ) {
      stageState.interludePhase = 'hidden';
      interludeEl.classList.remove('is-exiting');
    }
  });

  function syncToggleButtons() {
    transBtnEl.classList.toggle('is-on', stageState.showTranslation);
    romaBtnEl.classList.toggle('is-on', stageState.showRomaji);
    containerEl.classList.toggle('hide-translation', !stageState.showTranslation);
    containerEl.classList.toggle('hide-romaji', !stageState.showRomaji);
  }

  transBtnEl.addEventListener('click', () => {
    stageState.showTranslation = !stageState.showTranslation;
    localStorage.setItem(PREF_KEYS.translation, String(stageState.showTranslation));
    syncToggleButtons();
    recenterActiveView('auto');
  });

  romaBtnEl.addEventListener('click', () => {
    stageState.showRomaji = !stageState.showRomaji;
    localStorage.setItem(PREF_KEYS.romaji, String(stageState.showRomaji));
    syncToggleButtons();
    recenterActiveView('auto');
  });

  function clearBrowsingLock(scrollBack = false) {
    stageState.userBrowsingUntil = 0;
    viewportEl.classList.remove('is-browsing');
    recenterBtnEl.classList.add('hidden');
    if (stageState.browsingTimer) {
      clearTimeout(stageState.browsingTimer);
      stageState.browsingTimer = null;
    }
    if (scrollBack) {
      recenterActiveView('smooth');
    }
  }

  function markUserBrowsing() {
    if (!stageState.doc?.is_synced || stageState.lineRefs.length === 0) return;
    stageState.userBrowsingUntil = performance.now() + 3500;
    viewportEl.classList.add('is-browsing');
    recenterBtnEl.classList.remove('hidden');
    if (stageState.browsingTimer) {
      clearTimeout(stageState.browsingTimer);
    }
    stageState.browsingTimer = setTimeout(() => {
      clearBrowsingLock(true);
    }, 3500);
  }

  viewportEl.addEventListener('wheel', markUserBrowsing, { passive: true });
  viewportEl.addEventListener('touchstart', markUserBrowsing, { passive: true });
  recenterBtnEl.addEventListener('click', () => clearBrowsingLock(true));

  function scrollElementToCenter(el, behavior = 'smooth', { minHeight = 0, mainEl = null } = {}) {
    if (!el) return;
    const vpHeight = viewportEl.clientHeight;
    if (!vpHeight) return;
    const lineHeight = Math.max(minHeight, el.offsetHeight);
    const mainHeight = mainEl ? Math.max(minHeight, mainEl.offsetHeight) : lineHeight;
    const targetTop = computeLyricsScrollTarget({
      lineTop: el.offsetTop,
      lineHeight,
      mainHeight,
      viewportHeight: vpHeight,
      paddingTop: mainEl ? 8 : 0,
    });
    viewportEl.scrollTo({
      top: targetTop,
      behavior,
    });
  }

  function scrollLineToCenter(lineIdx, behavior = 'smooth') {
    const ref = stageState.lineRefs[lineIdx];
    if (!ref) return;
    scrollElementToCenter(ref.el, behavior, { mainEl: ref.mainEl });
  }

  function recenterActiveView(behavior = 'auto') {
    if (!stageState.doc?.is_synced || performance.now() < stageState.userBrowsingUntil) {
      return;
    }
    const action = resolveRecenterAction({
      isSynced: Boolean(stageState.doc?.is_synced),
      lineCount: stageState.lineRefs.length,
      primaryIndex: stageState.lastPrimaryIndex,
      hasActiveLine: stageState.prevActiveSet.size > 0,
      interludePhase: stageState.interludePhase,
      interludeAttached: interludeEl.parentNode === listEl,
      interludeAtTop: interludeEl.previousSibling === null,
    });
    if (action.type === 'line') {
      scrollLineToCenter(action.lineIndex, behavior);
    } else if (action.type === 'interlude') {
      scrollElementToCenter(interludeEl, behavior, { minHeight: 36 });
    } else if (action.type === 'top') {
      viewportEl.scrollTo({ top: 0, behavior });
    }
  }

  function createSyllableSpan(syl, extraClass = 'am-syl') {
    const span = document.createElement('span');
    span.className = extraClass;
    span.textContent = syl.text || '';
    span.style.setProperty('--p', '0%');
    span.style.setProperty('--lift', '0px');
    span.style.setProperty('--glow', '0');
    return span;
  }

  function syncStaticStageLabels() {
    plainChipEl.textContent = t('lyrics.plainChip');
    transBtnEl.textContent = t('lyrics.transPill');
    transBtnEl.title = t('lyrics.transTitle');
    transBtnEl.setAttribute('aria-label', t('lyrics.transAria'));
    romaBtnEl.textContent = t('lyrics.romajiPill');
    romaBtnEl.title = t('lyrics.romajiTitle');
    romaBtnEl.setAttribute('aria-label', t('lyrics.romajiAria'));
    recenterTextEl.textContent = t('lyrics.recenter');
  }

  function syncToolbarChips(doc) {
    const srcLabel = getSourceLabel(doc.source);
    const modeLabel = doc.is_syllable
      ? t('lyrics.modeSyllable')
      : doc.is_synced
        ? t('lyrics.modeLine')
        : t('lyrics.modePlain');
    sourceChipEl.textContent = `${srcLabel} · ${modeLabel}`;
    sourceChipEl.classList.remove('hidden');

    if (doc.is_synced && Number(doc.offset_ms || 0) !== 0) {
      offsetChipEl.textContent = t('lyrics.offsetChip', { offset: formatOffsetLabel(doc.offset_ms) });
      offsetChipEl.classList.remove('hidden');
    } else {
      offsetChipEl.classList.add('hidden');
    }
  }

  function syncNoticeTexts() {
    if (stageState.loading) {
      emptyIconEl.setAttribute('name', 'hourglass_empty');
      emptyTitleEl.textContent = t('lyrics.loadingTitle');
      emptyDescEl.textContent = t('lyrics.loadingDesc');
      return;
    }
    const isInst = stageState.doc?.status === 'instrumental';
    emptyIconEl.setAttribute('name', isInst ? 'piano' : 'lyrics--outlined');
    emptyTitleEl.textContent = isInst ? t('lyrics.instrumentalTitle') : t('lyrics.emptyTitle');
    emptyDescEl.textContent = isInst ? t('lyrics.instrumentalDesc') : t('lyrics.emptyDesc');
  }

  function renderLinesDom() {
    listEl.innerHTML = '';
    stageState.lineRefs = [];
    stageState.prevActiveSet.clear();
    stageState.lastPrimaryIndex = -2;
    stageState.interludePhase = 'hidden';
    interludeEl.classList.remove('is-visible', 'is-exiting', 'is-right', 'is-repositioning');

    const doc = stageState.doc;
    if (stageState.loading) {
      viewportEl.classList.add('hidden');
      emptyEl.classList.remove('hidden');
      syncNoticeTexts();
      sourceChipEl.classList.add('hidden');
      offsetChipEl.classList.add('hidden');
      plainChipEl.classList.add('hidden');
      transBtnEl.classList.add('hidden');
      romaBtnEl.classList.add('hidden');
      return;
    }

    const lines = Array.isArray(doc?.lines) ? doc.lines : [];
    const hasLyrics = doc && doc.status !== 'none' && lines.length > 0;

    if (!hasLyrics) {
      viewportEl.classList.add('hidden');
      emptyEl.classList.remove('hidden');
      syncNoticeTexts();
      sourceChipEl.classList.add('hidden');
      offsetChipEl.classList.add('hidden');
      plainChipEl.classList.add('hidden');
      transBtnEl.classList.add('hidden');
      romaBtnEl.classList.add('hidden');
      recenterBtnEl.classList.add('hidden');
      return;
    }

    emptyEl.classList.add('hidden');
    viewportEl.classList.remove('hidden');

    syncToolbarChips(doc);

    plainChipEl.classList.toggle('hidden', Boolean(doc.is_synced));
    transBtnEl.classList.toggle('hidden', !doc.has_translation);
    romaBtnEl.classList.toggle('hidden', !doc.has_romaji);

    viewportEl.classList.toggle('is-plain', !doc.is_synced);

    const frag = document.createDocumentFragment();

    lines.forEach((line, idx) => {
      const rowEl = document.createElement('div');
      rowEl.className = 'am-line';
      if (line.alignment === 'right') {
        rowEl.classList.add('is-right');
      }
      if (!doc.is_synced) {
        rowEl.classList.add('is-static');
      } else {
        rowEl.tabIndex = 0;
        rowEl.setAttribute('role', 'button');
        rowEl.addEventListener('click', () => {
          if (typeof line.start_ms === 'number' && onSeek) {
            clearBrowsingLock(false);
            onSeek(Math.max(0, (line.start_ms - Number(stageState.doc?.offset_ms || 0)) / 1000));
          }
        });
        rowEl.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            rowEl.click();
          }
        });
      }

      const mainEl = document.createElement('div');
      mainEl.className = 'am-line-main';

      const sylRefs = [];
      if (doc.is_syllable && Array.isArray(line.syllables) && line.syllables.length > 0) {
        line.syllables.forEach((syl) => {
          const span = createSyllableSpan(syl);
          mainEl.appendChild(span);
          sylRefs.push(span);
        });
      } else {
        mainEl.textContent = line.text || '';
      }
      rowEl.appendChild(mainEl);

      let romajiEl = null;
      if (line.romaji) {
        romajiEl = document.createElement('div');
        romajiEl.className = 'am-line-romaji';
        romajiEl.textContent = line.romaji;
        rowEl.appendChild(romajiEl);
      }

      let transEl = null;
      if (line.translation) {
        transEl = document.createElement('div');
        transEl.className = 'am-line-trans';
        transEl.textContent = line.translation;
        rowEl.appendChild(transEl);
      }

      const bgRefs = [];
      if (Array.isArray(line.bg_vocals) && line.bg_vocals.length > 0) {
        line.bg_vocals.forEach((bg) => {
          const bgEl = document.createElement('div');
          bgEl.className = 'am-line-bg';
          const bgSylRefs = [];
          if (Array.isArray(bg.syllables) && bg.syllables.length > 0) {
            bg.syllables.forEach((syl) => {
              const span = createSyllableSpan(syl, 'am-syl am-bg-syl');
              bgEl.appendChild(span);
              bgSylRefs.push(span);
            });
          } else {
            bgEl.textContent = bg.text || '';
          }
          rowEl.appendChild(bgEl);
          bgRefs.push({ el: bgEl, sylRefs: bgSylRefs, data: bg });
        });
      }

      frag.appendChild(rowEl);
      stageState.lineRefs.push({
        idx,
        el: rowEl,
        mainEl,
        sylRefs,
        bgRefs,
        data: line,
      });
    });

    listEl.appendChild(frag);
    viewportEl.scrollTop = 0;
  }

  function applySyllableVisuals(spans, sylDataList, effectiveMs, maxLiftPx) {
    const fallbackProgress = spans.length > 0 && sylDataList?.length ? null : 0;
    spans.forEach((span, sIdx) => {
      const sylData = sylDataList?.[sIdx];
      let progress = fallbackProgress ?? 0;
      if (sylData) {
        progress = computeSyllableProgress(
          effectiveMs,
          Number(sylData.start_ms ?? 0),
          Number(sylData.end_ms ?? 0),
        );
      }
      span.style.setProperty('--p', `${(progress * 100).toFixed(2)}%`);
      span.style.setProperty('--lift', `${(-maxLiftPx * computeSyllableLift(progress)).toFixed(2)}px`);
      span.style.setProperty('--glow', '0');
      span.classList.remove('is-word-active');
    });
  }

  function resetLineSyllables(ref, effectiveMs) {
    const start = Number(ref.data.start_ms ?? 0);
    const end = Math.max(start, Number(ref.data.end_ms ?? start));
    const fallbackProgress = effectiveMs >= end ? 1 : 0;

    if (ref.data.syllables?.length) {
      applySyllableVisuals(ref.sylRefs, ref.data.syllables, effectiveMs, 2.4);
    } else {
      ref.sylRefs.forEach((span) => {
        span.style.setProperty('--p', `${(fallbackProgress * 100).toFixed(2)}%`);
        span.style.setProperty('--lift', `${(-2.4 * fallbackProgress).toFixed(2)}px`);
        span.style.setProperty('--glow', '0');
        span.classList.remove('is-word-active');
      });
    }

    ref.bgRefs.forEach((bg) => {
      if (bg.data.syllables?.length) {
        applySyllableVisuals(bg.sylRefs, bg.data.syllables, effectiveMs, 1.6);
      } else {
        bg.sylRefs.forEach((span) => {
          span.style.setProperty('--p', `${(fallbackProgress * 100).toFixed(2)}%`);
          span.style.setProperty('--lift', `${(-1.6 * fallbackProgress).toFixed(2)}px`);
          span.style.setProperty('--glow', '0');
          span.classList.remove('is-word-active');
        });
      }
    });
  }

  function applyFrame(mediaTimeSec) {
    const doc = stageState.doc;
    if (!doc || doc.status === 'none' || stageState.lineRefs.length === 0) return;

    const frame = computeLyricsFrame(doc, mediaTimeSec);
    if (!frame.isSynced) return;

    const nextActiveSet = new Set(frame.activeIndices);

    // Update depth distance & active/past states without triggering reflow
    for (let i = 0; i < stageState.lineRefs.length; i += 1) {
      const ref = stageState.lineRefs[i];
      const isActive = nextActiveSet.has(i);
      const wasActive = stageState.prevActiveSet.has(i);
      const isPast = !isActive && frame.primaryIndex >= 0 && i < frame.primaryIndex;

      ref.el.classList.toggle('is-active', isActive);
      ref.el.classList.toggle('is-past', isPast);
      ref.el.dataset.dist = String(frame.distances[i] ?? 4);

      if (isActive) {
        const sylFrame = frame.activeSyllables.get(i);
        if (sylFrame) {
          sylFrame.syllables.forEach((st, sIdx) => {
            const span = ref.sylRefs[sIdx];
            if (!span) return;
            span.style.setProperty('--p', `${(st.progress * 100).toFixed(2)}%`);
            span.style.setProperty('--lift', `${(-2.4 * st.lift).toFixed(2)}px`);
            span.style.setProperty('--glow', st.glow.toFixed(3));
            span.classList.toggle('is-word-active', st.isActive);
          });
          sylFrame.bgVocals.forEach((bgState, bIdx) => {
            const bgRef = ref.bgRefs[bIdx];
            if (!bgRef) return;
            bgState.syllables.forEach((st, sIdx) => {
              const span = bgRef.sylRefs[sIdx];
              if (!span) return;
              span.style.setProperty('--p', `${(st.progress * 100).toFixed(2)}%`);
              span.style.setProperty('--lift', `${(-1.6 * st.lift).toFixed(2)}px`);
              span.style.setProperty('--glow', st.glow.toFixed(3));
              span.classList.toggle('is-word-active', st.isActive);
            });
          });
        }
      } else if (wasActive) {
        resetLineSyllables(ref, frame.effectiveMs);
      }
    }

    stageState.prevActiveSet = nextActiveSet;

    // Interlude breathing dots placement, smooth expand, wave & swell-then-shrink exit
    const shouldShowInterlude = frame.interlude.active && !frame.interlude.exiting;

    if (shouldShowInterlude) {
      const targetIdx = frame.interlude.anchorIndex < 0 ? 0 : frame.interlude.anchorIndex + 1;
      const anchorRef = stageState.lineRefs[targetIdx];
      if (anchorRef) {
        const needsMove = interludeEl.parentNode !== listEl || interludeEl.nextSibling !== anchorRef.el;
        if (needsMove) {
          interludeEl.classList.add('is-repositioning');
          interludeEl.classList.remove('is-visible', 'is-exiting');
          interludeEl.classList.toggle('is-right', anchorRef.el.classList.contains('is-right'));
          listEl.insertBefore(interludeEl, anchorRef.el);
          // Flush collapsed layout before toggling .is-visible so height/transform transition triggers cleanly.
          void interludeEl.offsetHeight;
          interludeEl.classList.remove('is-repositioning');
          stageState.interludePhase = 'hidden';
        }
        if (stageState.interludePhase !== 'visible') {
          stageState.interludePhase = 'visible';
          interludeEl.classList.remove('is-exiting');
          interludeEl.classList.add('is-visible');
          if (performance.now() >= stageState.userBrowsingUntil) {
            if (frame.interlude.anchorIndex < 0) {
              viewportEl.scrollTo({ top: 0, behavior: 'smooth' });
            } else {
              scrollElementToCenter(interludeEl, 'smooth', { minHeight: 36 });
            }
          }
        }
        const dotStates = computeInterludeDotStates(frame.interlude.progress, frame.effectiveMs);
        interludeDots.forEach((dot, idx) => {
          const st = dotStates[idx];
          if (!st) return;
          dot.style.opacity = st.opacity.toFixed(3);
          dot.style.transform = `translate3d(0, ${st.liftPx.toFixed(2)}px, 0) scale(${st.scale.toFixed(3)})`;
          dot.style.setProperty('--dot-glow', st.glow.toFixed(3));
        });
      }
    } else if (stageState.interludePhase === 'visible') {
      stageState.interludePhase = 'exiting';
      interludeEl.classList.remove('is-visible');
      interludeEl.classList.add('is-exiting');
    }

    // Center active line only when primaryIndex changes and user isn't browsing
    if (frame.primaryIndex !== stageState.lastPrimaryIndex) {
      stageState.lastPrimaryIndex = frame.primaryIndex;
      if (frame.primaryIndex >= 0 && performance.now() >= stageState.userBrowsingUntil) {
        scrollLineToCenter(frame.primaryIndex, 'smooth');
      }
    }
  }

  function stopLoop() {
    if (stageState.rafId !== null) {
      cancelAnimationFrame(stageState.rafId);
      stageState.rafId = null;
    }
  }

  function tick() {
    stageState.rafId = null;
    if (!stageState.visible || !stageState.playing || !stageState.doc?.is_synced || document.hidden) {
      return;
    }
    const media = stageState.mediaProvider?.();
    if (media) {
      applyFrame(media.currentTime || 0);
    }
    stageState.rafId = requestAnimationFrame(tick);
  }

  function ensureLoop() {
    if (
      stageState.visible &&
      stageState.playing &&
      stageState.doc?.is_synced &&
      !document.hidden &&
      stageState.rafId === null
    ) {
      stageState.rafId = requestAnimationFrame(tick);
    } else if (!stageState.visible || !stageState.playing || !stageState.doc?.is_synced || document.hidden) {
      stopLoop();
    }
  }

  const onVisibilityChange = () => {
    if (document.hidden) {
      stopLoop();
    } else {
      syncNow(stageState.mediaProvider?.()?.currentTime || 0);
      ensureLoop();
    }
  };
  document.addEventListener('visibilitychange', onVisibilityChange);

  function syncNow(mediaTimeSec) {
    // Re-sync every line cleanly after seek or track load
    if (!stageState.doc?.is_synced || stageState.lineRefs.length === 0) return;
    const frame = computeLyricsFrame(stageState.doc, mediaTimeSec);
    stageState.lineRefs.forEach((ref) => resetLineSyllables(ref, frame.effectiveMs));
    stageState.prevActiveSet.clear();
    stageState.lastPrimaryIndex = -2;
    applyFrame(mediaTimeSec);
  }

  function setLyrics(doc) {
    const nextDoc = doc || null;
    if (
      stageState.lineRefs.length > 0 &&
      !stageState.loading &&
      isSameLyricsContent(stageState.doc, nextDoc)
    ) {
      stageState.doc = nextDoc;
      syncToolbarChips(nextDoc);
      const media = stageState.mediaProvider?.();
      syncNow(media?.currentTime || 0);
      ensureLoop();
      return;
    }

    stageState.doc = nextDoc;
    stageState.loading = false;
    clearBrowsingLock(false);
    renderLinesDom();
    const media = stageState.mediaProvider?.();
    syncNow(media?.currentTime || 0);
    ensureLoop();
  }

  function setLoading(loading) {
    stageState.loading = Boolean(loading);
    if (loading) {
      stopLoop();
      renderLinesDom();
    }
  }

  function setPlaying(playing) {
    stageState.playing = Boolean(playing);
    ensureLoop();
  }

  function setVisible(visible) {
    stageState.visible = Boolean(visible);
    containerEl.setAttribute('aria-hidden', String(!stageState.visible));
    if (stageState.visible) {
      syncNow(stageState.mediaProvider?.()?.currentTime || 0);
    } else {
      clearBrowsingLock(false);
    }
    ensureLoop();
  }

  function setMediaProvider(fn) {
    stageState.mediaProvider = fn;
  }

  function refreshLocale() {
    syncStaticStageLabels();
    const doc = stageState.doc;
    const lines = Array.isArray(doc?.lines) ? doc.lines : [];
    const hasLyrics = Boolean(!stageState.loading && doc && doc.status !== 'none' && lines.length > 0);
    if (hasLyrics) {
      syncToolbarChips(doc);
    } else {
      syncNoticeTexts();
    }
  }

  function destroy() {
    stopLoop();
    clearBrowsingLock(false);
    document.removeEventListener('visibilitychange', onVisibilityChange);
  }

  syncStaticStageLabels();
  syncToggleButtons();

  return {
    setLyrics,
    setLoading,
    setPlaying,
    setVisible,
    setMediaProvider,
    syncNow,
    refreshLocale,
    destroy,
  };
}
