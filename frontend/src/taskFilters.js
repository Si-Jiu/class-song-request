export function matchesAdminTaskFilter(song, filter = 'all') {
  switch (filter) {
    case 'active':
      return song.status === 'queued' || song.status === 'downloading';
    case 'completed':
      return song.status === 'completed';
    case 'failed':
      return song.status === 'failed';
    case 'rejected':
      return song.status === 'rejected';
    case 'missing_lyrics':
      return song.status === 'completed' && (song.lyrics_status || 'none') === 'none';
    default:
      return true;
  }
}

export function filterAdminTasks(songs, { query = '', filter = 'all' } = {}) {
  const needle = String(query || '').trim().toLowerCase();
  return (songs || [])
    .filter((song) => song.status !== 'pending')
    .filter((song) => matchesAdminTaskFilter(song, filter || 'all'))
    .filter((song) => {
      if (!needle) return true;
      return [song.title, song.artist, song.requester, song.message, song.platform]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(needle));
    });
}
