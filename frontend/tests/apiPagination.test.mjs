import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { fetchAllSongs } from '../src/api.js';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('fetchAllSongs', () => {
  it('pages through results until total is reached and preserves counts', async () => {
    const calls = [];
    const pages = [
      {
        items: [{ id: 3 }, { id: 2 }],
        total: 3,
        counts: { all: 3, pending: 0, completed: 3 },
      },
      {
        items: [{ id: 1 }],
        total: 3,
        counts: { all: 3, pending: 0, completed: 3 },
      },
    ];
    globalThis.fetch = async (url) => {
      calls.push(String(url));
      const page = pages[calls.length - 1] || { items: [], total: 3, counts: null };
      return new Response(JSON.stringify(page), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const result = await fetchAllSongs();

    assert.deepEqual(
      result.items.map((s) => s.id),
      [3, 2, 1],
    );
    assert.deepEqual(result.counts, { all: 3, pending: 0, completed: 3 });
    assert.equal(calls.length, 2);
    assert.match(calls[0], /limit=500/);
    assert.match(calls[0], /offset=0/);
    assert.match(calls[1], /offset=2/);
  });
});
