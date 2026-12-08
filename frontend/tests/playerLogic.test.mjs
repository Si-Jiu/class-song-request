import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  PLAY_MODES,
  filterAndSortSongs,
  isVideoSong,
  nextPlayMode,
  pickNextSong,
  pickPrevSong,
  removeSongFromList,
  resolvePlaybackList,
  upsertCompletedSong,
} from '../src/playerLogic.js';

const sampleSongs = [
  {
    id: 1,
    title: '晴天',
    artist: '周杰伦',
    requester: '小明',
    message: '午休放一下',
    platform: 'Bilibili',
    status: 'completed',
    format: 'mp3',
  },
  {
    id: 2,
    title: 'Never Gonna Give You Up',
    artist: 'Rick Astley',
    requester: '小红',
    message: '周五开心',
    platform: 'YouTube',
    status: 'completed',
    format: 'MP4',
  },
  {
    id: 3,
    title: '青花瓷',
    artist: '周杰伦',
    requester: '小刚',
    message: '',
    platform: 'Bilibili',
    status: 'pending',
    format: 'mp3',
  },
  {
    id: 4,
    title: '稻香',
    artist: '周杰伦',
    requester: '小李',
    message: '期末加油',
    platform: 'SoundCloud',
    status: 'completed',
    format: 'm4a',
  },
];

describe('isVideoSong', () => {
  it('detects mp4 case-insensitively', () => {
    assert.equal(isVideoSong({ format: 'mp4' }), true);
    assert.equal(isVideoSong({ format: 'MP4' }), true);
    assert.equal(isVideoSong({ format: 'mp3' }), false);
    assert.equal(isVideoSong({ format: 'm4a' }), false);
    assert.equal(isVideoSong(null), false);
  });
});

describe('filterAndSortSongs', () => {
  it('keeps only completed songs and defaults to newest first', () => {
    const res = filterAndSortSongs(sampleSongs);
    assert.deepEqual(
      res.map((s) => s.id),
      [4, 2, 1],
    );
  });

  it('filters by audio vs video media type', () => {
    const audioOnly = filterAndSortSongs(sampleSongs, { mediaFilter: 'audio' });
    assert.deepEqual(
      audioOnly.map((s) => s.id),
      [4, 1],
    );

    const videoOnly = filterAndSortSongs(sampleSongs, { mediaFilter: 'video' });
    assert.deepEqual(
      videoOnly.map((s) => s.id),
      [2],
    );
  });

  it('searches across title, artist, requester, message, and platform', () => {
    assert.deepEqual(
      filterAndSortSongs(sampleSongs, { query: 'rick' }).map((s) => s.id),
      [2],
    );
    assert.deepEqual(
      filterAndSortSongs(sampleSongs, { query: '午休' }).map((s) => s.id),
      [1],
    );
    assert.deepEqual(
      filterAndSortSongs(sampleSongs, { query: '小李' }).map((s) => s.id),
      [4],
    );
    assert.deepEqual(
      filterAndSortSongs(sampleSongs, { query: 'soundcloud' }).map((s) => s.id),
      [4],
    );
  });

  it('supports oldest and title sort orders', () => {
    const oldest = filterAndSortSongs(sampleSongs, { sortOrder: 'oldest' });
    assert.deepEqual(
      oldest.map((s) => s.id),
      [1, 2, 4],
    );

    const byTitle = filterAndSortSongs(sampleSongs, { sortOrder: 'title' });
    const titles = byTitle.map((s) => s.title);
    assert.equal(titles.length, 3);
    assert.ok(titles.includes('Never Gonna Give You Up'));
    assert.ok(titles.includes('晴天'));
    assert.ok(titles.includes('稻香'));
  });
});

describe('upsertCompletedSong and removeSongFromList', () => {
  it('prepends newly completed songs and updates existing ones', () => {
    const base = filterAndSortSongs(sampleSongs);
    const added = upsertCompletedSong(base, {
      id: 10,
      title: '七里香',
      status: 'completed',
      format: 'mp3',
    });
    assert.equal(added.isNewlyAdded, true);
    assert.equal(added.removed, false);
    assert.equal(added.songs[0].id, 10);

    const updated = upsertCompletedSong(added.songs, {
      id: 10,
      title: '七里香 (Remastered)',
      status: 'completed',
      format: 'mp3',
    });
    assert.equal(updated.isNewlyAdded, false);
    assert.equal(updated.removed, false);
    assert.equal(updated.songs[0].title, '七里香 (Remastered)');
  });

  it('removes a song when its status changes away from completed', () => {
    const base = filterAndSortSongs(sampleSongs);
    const res = upsertCompletedSong(base, {
      id: 2,
      title: 'Never Gonna Give You Up',
      status: 'failed',
    });
    assert.equal(res.isNewlyAdded, false);
    assert.equal(res.removed, true);
    assert.deepEqual(
      res.songs.map((s) => s.id),
      [4, 1],
    );
  });

  it('removes song by id cleanly', () => {
    const base = filterAndSortSongs(sampleSongs);
    assert.deepEqual(
      removeSongFromList(base, 4).map((s) => s.id),
      [2, 1],
    );
  });
});

describe('resolvePlaybackList', () => {
  const all = [
    { id: 4, title: 'D' },
    { id: 2, title: 'B' },
    { id: 1, title: 'A' },
  ];
  const visible = [{ id: 2, title: 'B' }];

  it('uses visible list when current song is inside visible list or unset', () => {
    assert.equal(resolvePlaybackList(visible, all, 2), visible);
    assert.equal(resolvePlaybackList(visible, all, null), visible);
  });

  it('falls back to all songs when current song is filtered out or visible is empty', () => {
    assert.equal(resolvePlaybackList(visible, all, 4), all);
    assert.equal(resolvePlaybackList([], all, 2), all);
  });
});

describe('pickNextSong', () => {
  const list = [{ id: 10 }, { id: 20 }, { id: 30 }];

  it('returns null for empty list', () => {
    assert.equal(pickNextSong([], 10, 'list'), null);
  });

  it('wraps around in list mode', () => {
    assert.equal(pickNextSong(list, 10, 'list').id, 20);
    assert.equal(pickNextSong(list, 30, 'list').id, 10);
    assert.equal(pickNextSong(list, 999, 'list').id, 10);
  });

  it('repeats current song only when autoEnded in single mode', () => {
    assert.equal(pickNextSong(list, 20, 'single', { autoEnded: true }).id, 20);
    assert.equal(pickNextSong(list, 20, 'single', { autoEnded: false }).id, 30);
  });

  it('excludes current song in shuffle mode when multiple items exist', () => {
    const picked = pickNextSong(list, 20, 'shuffle', { randomFn: () => 0 });
    assert.notEqual(picked.id, 20);
    assert.equal(picked.id, 10);

    const single = [{ id: 5 }];
    assert.equal(pickNextSong(single, 5, 'shuffle').id, 5);
  });
});

describe('pickPrevSong', () => {
  const list = [{ id: 10 }, { id: 20 }, { id: 30 }];

  it('handles empty list and wrap-around in sequential modes', () => {
    assert.deepEqual(pickPrevSong([], 10, 'list'), { song: null, history: [] });
    assert.equal(pickPrevSong(list, 10, 'list').song.id, 30);
    assert.equal(pickPrevSong(list, 20, 'list').song.id, 10);
  });

  it('pops shuffle history and skips deleted or duplicate IDs', () => {
    const res = pickPrevSong(list, 30, 'shuffle', [10, 999, 30]);
    assert.equal(res.song.id, 10);
    assert.deepEqual(res.history, []);
  });
});

describe('nextPlayMode', () => {
  it('cycles through list -> single -> shuffle -> list', () => {
    assert.deepEqual(PLAY_MODES, ['list', 'single', 'shuffle']);
    assert.equal(nextPlayMode('list'), 'single');
    assert.equal(nextPlayMode('single'), 'shuffle');
    assert.equal(nextPlayMode('shuffle'), 'list');
    assert.equal(nextPlayMode('unknown'), 'list');
  });
});
