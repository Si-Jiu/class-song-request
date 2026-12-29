import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { FALLBACK_COVER, songCoverUrl } from '../src/utils.js';

describe('songCoverUrl', () => {
  it('uses the local cached cover endpoint when id and thumbnail exist', () => {
    assert.equal(
      songCoverUrl({ id: 7, thumbnail: 'https://example.com/a.jpg' }),
      '/api/songs/7/cover',
    );
  });

  it('falls back when id or thumbnail is missing', () => {
    assert.equal(songCoverUrl({ id: 7, thumbnail: '' }), FALLBACK_COVER);
    assert.equal(songCoverUrl({ thumbnail: 'https://example.com/a.jpg' }), FALLBACK_COVER);
    assert.equal(songCoverUrl(null), FALLBACK_COVER);
  });
});
