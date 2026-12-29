'use strict';

// Voice clips: read audio files, save recordings in the portable data folder,
// send them to the AI provider for transcription, and delete them afterwards
// unless the user asked to keep recordings.

const fs = require('node:fs/promises');
const path = require('node:path');
const { AiError, fileTooBig, unsupportedFile } = require('./providers/errors');
const { safeBaseName, timestampForName, uniquePath } = require('./files');

const AUDIO_MIME_BY_EXT = {
  '.mp3': 'audio/mp3',
  '.wav': 'audio/wav',
  '.m4a': 'audio/m4a',
  '.webm': 'audio/webm',
};

const AUDIO_EXTS = Object.keys(AUDIO_MIME_BY_EXT);
const AUDIO_EXT_LIST = 'mp3, wav, m4a, webm';
const AUDIO_FILTERS = [{ name: 'Audio files', extensions: ['mp3', 'wav', 'm4a', 'webm'] }];

const EXT_BY_MIME = {
  'audio/mp3': '.mp3',
  'audio/mpeg': '.mp3',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/wave': '.wav',
  'audio/m4a': '.m4a',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/webm': '.webm',
  'audio/ogg': '.ogg',
};

const MIME_BY_EXT = {
  '.mp3': 'audio/mp3',
  '.wav': 'audio/wav',
  '.m4a': 'audio/m4a',
  '.webm': 'audio/webm',
  '.ogg': 'audio/ogg',
};

const MAX_AUDIO_BYTES = 20 * 1024 * 1024;
const MAX_RECORD_SECONDS = 300;

/** Pick the MIME type the provider expects, from an extension or a recorded MIME type. */
function normalizeAudioMime(mimeType, ext) {
  const mime = String(mimeType || '').toLowerCase().split(';')[0].trim();
  if (!mime) {
    const suffix = `.${String(ext || '').toLowerCase().replace(/^\./, '')}`;
    return MIME_BY_EXT[suffix] || 'audio/webm';
  }
  if (mime === 'audio/mp4') return 'audio/m4a';
  if (mime === 'audio/x-wav' || mime === 'audio/wave') return 'audio/wav';
  if (mime === 'audio/mpeg') return 'audio/mp3';
  if (EXT_BY_MIME[mime]) return mime;
  return MIME_BY_EXT[String(ext || '').toLowerCase()] || 'audio/webm';
}

function normalizeAudioExt(mimeType, ext) {
  const fromExt = String(ext || '').toLowerCase().replace(/^\./, '');
  if (AUDIO_EXTS.includes(`.${fromExt}`)) return fromExt;
  const mime = String(mimeType || '').toLowerCase().split(';')[0].trim();
  const suffix = EXT_BY_MIME[mime] || '.webm';
  return suffix.slice(1);
}

/** Read an audio file chosen by the user. The file stays where it is. */
async function readAudioFile(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const name = path.basename(filePath);
  if (!AUDIO_EXTS.includes(ext)) {
    throw unsupportedFile(ext.replace('.', ''), AUDIO_EXT_LIST);
  }
  let stat;
  try {
    stat = await fs.stat(filePath);
  } catch {
    throw new AiError('file_not_found', `The file "${name}" could not be opened. It may have been moved, renamed or deleted.`);
  }
  if (!stat.isFile()) throw new AiError('file_not_found', `"${name}" is not a file.`);
  if (stat.size > MAX_AUDIO_BYTES) throw fileTooBig(name, stat.size, MAX_AUDIO_BYTES);
  const buffer = await fs.readFile(filePath);
  return { path: filePath, name, ext: ext.slice(1), mimeType: AUDIO_MIME_BY_EXT[ext], data: buffer.toString('base64'), size: stat.size };
}

/**
 * Transcribe a clip.
 * - source 'recording': the clip is saved in recordingsDir first. After a successful
 *   transcription it is deleted, unless keep is true. On failure it is kept.
 * - source 'file': a file the user chose. It is never copied, changed or deleted.
 *
 * Returns { text, savedPath, kept }.
 */
async function transcribeClip({ provider, recordingsDir, data, mimeType, ext, source, name, keep, language }) {
  if (!data || typeof data !== 'string') {
    throw new AiError('empty_audio', 'There is no audio to transcribe.');
  }
  const audioMime = normalizeAudioMime(mimeType, ext);
  const audioExt = normalizeAudioExt(mimeType, ext);
  const isRecording = source !== 'file';

  let savedPath = '';
  if (isRecording) {
    const bytes = Buffer.from(data, 'base64');
    if (bytes.length > MAX_AUDIO_BYTES) {
      throw new AiError('clip_too_long', 'The recording is too long. Record a shorter clip (about 20 MB at most).');
    }
    await fs.mkdir(recordingsDir, { recursive: true });
    savedPath = await uniquePath(recordingsDir, `recording-${timestampForName()}`, `.${audioExt}`);
    await fs.writeFile(savedPath, bytes);
  }

  const keepNote = () => (isRecording && savedPath ? ` The recording was kept in the Recordings folder: ${savedPath}` : '');

  let result;
  try {
    result = await provider.transcribe({ data, mimeType: audioMime, language: language || '' });
  } catch (err) {
    const error = err instanceof AiError ? err : new AiError('transcription_failed', 'Transcription failed. Try again.');
    error.message = `${error.message}${keepNote()}`;
    throw error;
  }

  const text = String((result && result.text) || '').trim();
  if (!text) {
    throw new AiError('empty_transcript', `No speech was found in the clip. Try again.${keepNote()}`);
  }

  if (isRecording && !keep) {
    await fs.rm(savedPath, { force: true });
    return { text, savedPath: '', kept: false };
  }
  return { text, savedPath, kept: Boolean(savedPath) };
}

module.exports = {
  AUDIO_EXTS,
  AUDIO_FILTERS,
  AUDIO_MIME_BY_EXT,
  MAX_AUDIO_BYTES,
  MAX_RECORD_SECONDS,
  normalizeAudioMime,
  normalizeAudioExt,
  readAudioFile,
  transcribeClip,
  safeBaseName,
};
