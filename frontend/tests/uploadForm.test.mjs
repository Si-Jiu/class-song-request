import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  AUDIO_UPLOAD_ACCEPT,
  shouldRefreshUploadTab,
  validateUploadForm,
} from '../src/uploadForm.js';

describe('validateUploadForm', () => {
  const valid = { fileName: 'song.mp3', fileSize: 1024, title: '晴天', maxSizeMb: 150 };

  it('returns null for valid input and allows exact size limit', () => {
    assert.equal(validateUploadForm(valid), null);
    assert.equal(
      validateUploadForm({ ...valid, fileSize: 150 * 1024 * 1024, maxSizeMb: 150 }),
      null,
    );
  });

  it('requires a selected file', () => {
    assert.equal(validateUploadForm({ ...valid, fileName: '' }), 'fileRequired');
  });

  it('rejects files over the limit', () => {
    assert.equal(
      validateUploadForm({ ...valid, fileSize: 150 * 1024 * 1024 + 1, maxSizeMb: 150 }),
      'tooLarge',
    );
  });

  it('requires a non-blank title', () => {
    assert.equal(validateUploadForm({ ...valid, title: '   ' }), 'titleRequired');
  });

  it('exposes audio accept list including mp3 and flac', () => {
    assert.ok(AUDIO_UPLOAD_ACCEPT.includes('.mp3'));
    assert.ok(AUDIO_UPLOAD_ACCEPT.includes('.flac'));
  });
});

describe('shouldRefreshUploadTab', () => {
  it('refreshes only while the upload tab is active and its body is connected', () => {
    assert.equal(shouldRefreshUploadTab('upload', true), true);
    assert.equal(shouldRefreshUploadTab('manage', true), false);
    assert.equal(shouldRefreshUploadTab('settings', true), false);
    assert.equal(shouldRefreshUploadTab('upload', false), false);
  });
});
