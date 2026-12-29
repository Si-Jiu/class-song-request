import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { filterAdminTasks } from '../src/taskFilters.js';

const songs = [
  { id: 1, status: 'pending', title: 'Pending', requester: 'A' },
  { id: 2, status: 'queued', title: 'Queued Track', requester: 'B', artist: 'Singer One' },
  { id: 3, status: 'downloading', title: 'Downloading', requester: 'C' },
  { id: 4, status: 'completed', title: 'Done With Lyrics', requester: 'D', lyrics_status: 'found' },
  { id: 5, status: 'completed', title: 'Done No Lyrics', requester: 'E', lyrics_status: 'none' },
  { id: 6, status: 'failed', title: 'Failed One', requester: 'F', message: 'sad song' },
  { id: 7, status: 'rejected', title: 'Rejected One', requester: 'G' },
];

describe('filterAdminTasks', () => {
  it('excludes pending songs and applies the all filter by default', () => {
    const result = filterAdminTasks(songs, {});
    assert.deepEqual(
      result.map((s) => s.id),
      [2, 3, 4, 5, 6, 7],
    );
  });

  it('filters by active, completed, failed, rejected and missing lyrics', () => {
    assert.deepEqual(
      filterAdminTasks(songs, { filter: 'active' }).map((s) => s.id),
      [2, 3],
    );
    assert.deepEqual(
      filterAdminTasks(songs, { filter: 'completed' }).map((s) => s.id),
      [4, 5],
    );
    assert.deepEqual(
      filterAdminTasks(songs, { filter: 'failed' }).map((s) => s.id),
      [6],
    );
    assert.deepEqual(
      filterAdminTasks(songs, { filter: 'rejected' }).map((s) => s.id),
      [7],
    );
    assert.deepEqual(
      filterAdminTasks(songs, { filter: 'missing_lyrics' }).map((s) => s.id),
      [5],
    );
  });

  it('matches query across title, artist, requester and message case-insensitively', () => {
    assert.deepEqual(
      filterAdminTasks(songs, { query: 'singer one' }).map((s) => s.id),
      [2],
    );
    assert.deepEqual(
      filterAdminTasks(songs, { query: 'SAD' }).map((s) => s.id),
      [6],
    );
    assert.deepEqual(
      filterAdminTasks(songs, { query: 'e', filter: 'completed' }).map((s) => s.id),
      [4, 5],
    );
  });
});
