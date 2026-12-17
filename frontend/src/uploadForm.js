export const AUDIO_UPLOAD_ACCEPT =
  '.mp3,.m4a,.flac,.wav,.ogg,.oga,.opus,.aac,.ape,.wma,.aiff,.aif,audio/*';

export function validateUploadForm({ fileName, fileSize, title, maxSizeMb }) {
  if (!fileName) return 'fileRequired';
  if (
    Number.isFinite(maxSizeMb) &&
    maxSizeMb > 0 &&
    Number(fileSize || 0) > maxSizeMb * 1024 * 1024
  ) {
    return 'tooLarge';
  }
  if (!String(title || '').trim()) return 'titleRequired';
  return null;
}

export function shouldRefreshUploadTab(activeAdminTab, isConnected) {
  return activeAdminTab === 'upload' && Boolean(isConnected);
}
