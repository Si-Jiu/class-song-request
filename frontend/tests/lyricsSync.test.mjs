import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { formatOffsetLabel } from '../src/lyrics/lyricsSync.js';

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
