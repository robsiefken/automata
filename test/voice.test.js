'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const voice = require('../src/main/voice');
const { AiError } = require('../src/main/providers/errors');

const CLIP_DATA = Buffer.from('fake-audio-bytes').toString('base64');

function fakeProvider(result) {
  const calls = [];
  return {
    calls,
    async transcribe(options) {
      calls.push(options);
      if (result instanceof Error) throw result;
      return result;
    },
  };
}

let tmpDir;

test.before(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'desk-voice-test-'));
});

test.after(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

async function freshDir(name) {
  const dir = path.join(tmpDir, name);
  await fs.rm(dir, { recursive: true, force: true });
  return dir;
}

test('delete-after-transcribe: recording is deleted after success when keep is off', async () => {
  const dir = await freshDir('recordings-default');
  const provider = fakeProvider({ text: 'Hello from the microphone.' });
  const result = await voice.transcribeClip({
    provider,
    recordingsDir: dir,
    data: CLIP_DATA,
    mimeType: 'audio/webm',
    ext: 'webm',
    source: 'recording',
    keep: false,
    language: 'en',
  });
  assert.equal(result.text, 'Hello from the microphone.');
  assert.equal(result.kept, false);
  assert.equal(result.savedPath, '');
  const files = await fs.readdir(dir);
  assert.deepEqual(files, []);
  assert.equal(provider.calls.length, 1);
  assert.equal(provider.calls[0].mimeType, 'audio/webm');
  assert.equal(provider.calls[0].data, CLIP_DATA);
  assert.equal(provider.calls[0].language, 'en');
});

test('keep-recordings: recording stays when keep is on', async () => {
  const dir = await freshDir('recordings-keep');
  const provider = fakeProvider({ text: 'Kept text.' });
  const result = await voice.transcribeClip({
    provider,
    recordingsDir: dir,
    data: CLIP_DATA,
    mimeType: 'audio/webm;codecs=opus',
    ext: 'webm',
    source: 'recording',
    keep: true,
    language: 'sv',
  });
  assert.equal(result.text, 'Kept text.');
  assert.equal(result.kept, true);
  assert.match(path.basename(result.savedPath), /^recording-\d{8}-\d{6}\.webm$/);
  const files = await fs.readdir(dir);
  assert.equal(files.length, 1);
  assert.deepEqual(await fs.readFile(result.savedPath), Buffer.from(CLIP_DATA, 'base64'));
});

test('failed transcription keeps the recording and says where it is', async () => {
  const dir = await freshDir('recordings-fail');
  const provider = fakeProvider(new Error('boom'));
  await assert.rejects(
    voice.transcribeClip({ provider, recordingsDir: dir, data: CLIP_DATA, mimeType: 'audio/webm', ext: 'webm', source: 'recording', keep: false }),
    (err) => {
      assert.equal(err.code, 'transcription_failed');
      assert.match(err.message, /Transcription failed/);
      assert.match(err.message, /kept in the Recordings folder/);
      return true;
    }
  );
  assert.equal((await fs.readdir(dir)).length, 1);
});

test('provider errors pass through with the keep note, and empty speech keeps the clip', async () => {
  const dir = await freshDir('recordings-errors');
  const offline = new AiError('no_internet', 'Cannot reach Google Gemini. Check the internet connection and try again.');
  await assert.rejects(
    voice.transcribeClip({ provider: fakeProvider(offline), recordingsDir: dir, data: CLIP_DATA, mimeType: 'audio/webm', ext: 'webm', source: 'recording', keep: false }),
    (err) => err.code === 'no_internet' && /kept in the Recordings folder/.test(err.message)
  );
  assert.equal((await fs.readdir(dir)).length, 1);

  const emptyDir = await freshDir('recordings-empty');
  await assert.rejects(
    voice.transcribeClip({ provider: fakeProvider({ text: '   ' }), recordingsDir: emptyDir, data: CLIP_DATA, mimeType: 'audio/webm', ext: 'webm', source: 'recording', keep: false }),
    (err) => err.code === 'empty_transcript' && /No speech was found/.test(err.message)
  );
  assert.equal((await fs.readdir(emptyDir)).length, 1);
});

test('audio file transcription does not copy or delete the user file', async () => {
  const dir = await freshDir('recordings-file');
  const provider = fakeProvider({ text: 'From a file.' });
  const result = await voice.transcribeClip({
    provider,
    recordingsDir: dir,
    data: CLIP_DATA,
    mimeType: 'audio/mp4',
    ext: 'm4a',
    source: 'file',
    name: 'meeting.m4a',
    keep: true,
    language: 'auto',
  });
  assert.equal(result.text, 'From a file.');
  assert.equal(result.kept, false);
  assert.equal(result.savedPath, '');
  await assert.rejects(fs.access(dir));
  assert.equal(provider.calls[0].mimeType, 'audio/m4a');
});

test('transcribeClip rejects an empty clip before calling the provider', async () => {
  const provider = fakeProvider({ text: 'never' });
  await assert.rejects(
    voice.transcribeClip({ provider, recordingsDir: await freshDir('recordings-none'), data: '', mimeType: 'audio/webm', source: 'recording' }),
    (err) => err.code === 'empty_audio'
  );
  assert.equal(provider.calls.length, 0);
});

test('audio mime and extension normalisation', () => {
  assert.equal(voice.normalizeAudioMime('audio/webm;codecs=opus', 'webm'), 'audio/webm');
  assert.equal(voice.normalizeAudioMime('audio/mp4', 'm4a'), 'audio/m4a');
  assert.equal(voice.normalizeAudioMime('audio/mpeg', 'mp3'), 'audio/mp3');
  assert.equal(voice.normalizeAudioMime('audio/x-wav', 'wav'), 'audio/wav');
  assert.equal(voice.normalizeAudioMime('', 'wav'), 'audio/wav');
  assert.equal(voice.normalizeAudioExt('audio/webm', ''), 'webm');
  assert.equal(voice.normalizeAudioExt('audio/mp4', ''), 'm4a');
  assert.equal(voice.normalizeAudioExt('', 'wav'), 'wav');
  assert.equal(voice.MAX_RECORD_SECONDS, 300);
});

test('readAudioFile: reads mp3/wav/m4a/webm and rejects other types and big files', async () => {
  const wav = path.join(tmpDir, 'clip.wav');
  await fs.writeFile(wav, Buffer.from('RIFF....WAVE'));
  const file = await voice.readAudioFile(wav);
  assert.equal(file.mimeType, 'audio/wav');
  assert.equal(file.ext, 'wav');
  assert.equal(file.name, 'clip.wav');
  assert.equal(Buffer.from(file.data, 'base64').toString(), 'RIFF....WAVE');

  await assert.rejects(voice.readAudioFile(path.join(tmpDir, 'notes.txt')), (err) => err.code === 'unsupported_file' && /mp3, wav, m4a, webm/.test(err.message));
  await assert.rejects(voice.readAudioFile(path.join(tmpDir, 'missing.mp3')), (err) => err.code === 'file_not_found');

  const big = path.join(tmpDir, 'big.wav');
  const handle = await fs.open(big, 'w');
  await handle.truncate(voice.MAX_AUDIO_BYTES + 10);
  await handle.close();
  await assert.rejects(voice.readAudioFile(big), (err) => err.code === 'file_too_big' && /too big/.test(err.message));
});
