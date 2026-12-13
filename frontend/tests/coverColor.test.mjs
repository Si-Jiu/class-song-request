import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_FALLBACK_HEX,
  buildPaletteFromHex,
  extractPaletteFromPixels,
} from '../src/coverColor.js';

function makeSolidRgba(r, g, b, a = 255, pixelCount = 128) {
  const bytes = new Uint8ClampedArray(pixelCount * 4);
  for (let i = 0; i < bytes.length; i += 4) {
    bytes[i] = r;
    bytes[i + 1] = g;
    bytes[i + 2] = b;
    bytes[i + 3] = a;
  }
  return bytes;
}

describe('buildPaletteFromHex', () => {
  it('derives valid rgb tuples and ambient glass/glow tints from hex', () => {
    const palette = buildPaletteFromHex('#3366CC');
    assert.equal(palette.seedHex, '#3366cc');
    assert.equal(palette.isFallback, false);
    assert.match(palette.primaryRgb, /^\d+, \d+, \d+$/);
    assert.match(palette.secondaryRgb, /^\d+, \d+, \d+$/);
    assert.match(palette.glassTintRgb, /^\d+, \d+, \d+$/);
    assert.match(palette.glowRgb, /^\d+, \d+, \d+$/);

    const invalid = buildPaletteFromHex('not-a-color');
    assert.equal(invalid.seedHex, DEFAULT_FALLBACK_HEX);
  });
});

describe('extractPaletteFromPixels', () => {
  it('extracts vibrant primary hues from solid red and blue pixel buffers', () => {
    const redPalette = extractPaletteFromPixels(makeSolidRgba(218, 42, 42));
    assert.equal(redPalette.isFallback, false);
    const [rr, rg, rb] = redPalette.primaryRgb.split(',').map((n) => Number(n.trim()));
    assert.ok(rr > rg && rr > rb, `Expected warm/red dominant channel, got ${redPalette.primaryRgb}`);

    const bluePalette = extractPaletteFromPixels(makeSolidRgba(34, 112, 224));
    assert.equal(bluePalette.isFallback, false);
    const [br, bg, bb] = bluePalette.primaryRgb.split(',').map((n) => Number(n.trim()));
    assert.ok(bb > br && bb > bg, `Expected cool/blue dominant channel, got ${bluePalette.primaryRgb}`);
    assert.notEqual(redPalette.seedHex, bluePalette.seedHex);
  });

  it('falls back safely on transparent or low-chroma grayscale images', () => {
    const empty = extractPaletteFromPixels(new Uint8ClampedArray(0));
    assert.equal(empty.seedHex, DEFAULT_FALLBACK_HEX);
    assert.equal(empty.isFallback, true);

    const transparent = extractPaletteFromPixels(makeSolidRgba(255, 0, 0, 50));
    assert.equal(transparent.seedHex, DEFAULT_FALLBACK_HEX);
    assert.equal(transparent.isFallback, true);

    const gray = extractPaletteFromPixels(makeSolidRgba(128, 128, 128, 255));
    assert.equal(gray.seedHex, DEFAULT_FALLBACK_HEX);
    assert.equal(gray.isFallback, true);
  });
});
