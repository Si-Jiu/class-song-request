import { FALLBACK_COVER } from '../utils.js';

/**
 * Dual-layer blurred album cover ambient backdrop without Canvas CORS tainting.
 */
export function createLyricsBackdrop(containerEl) {
  containerEl.innerHTML = '';
  containerEl.classList.add('am-backdrop');

  const baseEl = document.createElement('div');
  baseEl.className = 'am-backdrop-base';

  const layerA = document.createElement('img');
  layerA.className = 'am-backdrop-layer am-backdrop-layer-a';
  layerA.alt = '';
  layerA.setAttribute('aria-hidden', 'true');
  layerA.referrerPolicy = 'no-referrer';

  const layerB = document.createElement('img');
  layerB.className = 'am-backdrop-layer am-backdrop-layer-b';
  layerB.alt = '';
  layerB.setAttribute('aria-hidden', 'true');
  layerB.referrerPolicy = 'no-referrer';

  const scrimEl = document.createElement('div');
  scrimEl.className = 'am-backdrop-scrim';

  containerEl.append(baseEl, layerA, layerB, scrimEl);

  const layers = [layerA, layerB];
  let activeSlot = 0;
  let currentUrl = '';

  function setCover(url, fallbackUrl = '') {
    const target = (url || '').trim() || (fallbackUrl || '').trim() || FALLBACK_COVER;
    if (target === currentUrl) return;
    currentUrl = target;

    const nextSlot = activeSlot === 0 ? 1 : 0;
    const nextImg = layers[nextSlot];
    const prevImg = layers[activeSlot];
    const secondary = (fallbackUrl || '').trim();
    let triedSecondary = false;

    nextImg.onerror = () => {
      if (!triedSecondary && secondary && secondary !== nextImg.src) {
        triedSecondary = true;
        nextImg.src = secondary;
        return;
      }
      if (nextImg.src !== FALLBACK_COVER) {
        nextImg.src = FALLBACK_COVER;
      }
    };
    nextImg.onload = () => {
      nextImg.classList.add('is-visible');
      prevImg.classList.remove('is-visible');
      activeSlot = nextSlot;
    };
    nextImg.src = target;
  }

  function setActive(enabled) {
    containerEl.classList.toggle('is-active', Boolean(enabled));
  }

  function setPlaying(playing) {
    containerEl.classList.toggle('is-playing', Boolean(playing));
  }

  return {
    setCover,
    setActive,
    setPlaying,
  };
}
