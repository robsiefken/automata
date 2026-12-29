'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { DEFAULT_SETTINGS, normalizeSettings, loadSettings, saveSettings, resolveOutputDir } = require('../src/main/settings');
const { getAppDirs, resolvePortableDir } = require('../src/main/paths');
const { capText } = require('../src/main/ipc');

test('portable dir: USB portable exe uses PORTABLE_EXECUTABLE_DIR', () => {
  const dir = resolvePortableDir({
    isPackaged: true,
    execPath: 'C:\\Users\\Rob\\AppData\\Local\\Temp\\abc\\Automata.exe',
    env: { PORTABLE_EXECUTABLE_DIR: 'E:\\Automata' },
    devRoot: '/dev/root',
  });
  assert.equal(dir, 'E:\\Automata');
});

test('portable dir: unpacked build uses the exe folder, dev uses the project folder', () => {
  assert.equal(
    resolvePortableDir({ isPackaged: true, execPath: '/usb/Automata/Automata.exe', env: {}, devRoot: '/dev/root' }),
    path.normalize('/usb/Automata')
  );
  assert.equal(resolvePortableDir({ isPackaged: false, execPath: '/usr/bin/electron', env: {}, devRoot: '/dev/root' }), '/dev/root');
});

test('portable dirs: data folder, settings file, output and recordings folders sit beside the app', () => {
  const dirs = getAppDirs({ isPackaged: true, execPath: '/usb/Automata/Automata.exe', env: {}, devRoot: '/dev/root' });
  assert.equal(dirs.dataDir, path.join('/usb/Automata', 'AutomataData'));
  assert.equal(dirs.settingsFile, path.join('/usb/Automata', 'AutomataData', 'settings.json'));
  assert.equal(dirs.defaultOutputDir, path.join('/usb/Automata', 'AutomataData', 'Output'));
  assert.equal(dirs.recordingsDir, path.join('/usb/Automata', 'AutomataData', 'Recordings'));
  assert.ok(!dirs.dataDir.toLowerCase().includes('appdata'));
});

test('settings: Google Gemini is the default provider with current model defaults', () => {
  const defaults = normalizeSettings(null);
  assert.equal(defaults.provider, 'gemini');
  assert.equal(defaults.gemini.chatModel, 'gemini-3.8-flash');
  assert.equal(defaults.gemini.imageModel, 'gemini-nano-banana-2.1');
  assert.equal(defaults.gemini.transcribeModel, 'gemini-transcribe-1');
  assert.equal(defaults.gemini.apiKey, '');
  assert.equal(defaults.openai.chatModel, 'gpt-6.2-sol');
  assert.equal(defaults.openai.imageModel, 'gpt-image-2.6-flare');
  assert.equal(defaults.openai.transcribeModel, 'gpt-transcribe');
  assert.equal(defaults.openai.apiKey, '');
  assert.equal(defaults.outputDir, '');
});

test('settings: voice defaults and normalisation', () => {
  const defaults = normalizeSettings(null);
  assert.deepEqual(defaults.voice, {
    micDeviceId: '',
    readAloud: false,
    narrationVoice: '',
    rate: 1,
    keepRecordings: false,
    language: 'en',
  });

  const custom = normalizeSettings({
    voice: { micDeviceId: ' mic-1 ', readAloud: true, narrationVoice: 'Microsoft Zira', rate: 5, keepRecordings: true, language: 'sv' },
  });
  assert.deepEqual(custom.voice, {
    micDeviceId: 'mic-1',
    readAloud: true,
    narrationVoice: 'Microsoft Zira',
    rate: 2,
    keepRecordings: true,
    language: 'sv',
  });

  assert.equal(normalizeSettings({ voice: { rate: 0.1, language: 'xx', readAloud: 'yes' } }).voice.rate, 0.5);
  assert.equal(normalizeSettings({ voice: { rate: 'fast' } }).voice.rate, 1);
  assert.equal(normalizeSettings({ voice: { language: 'xx' } }).voice.language, 'en');
  assert.equal(normalizeSettings({ voice: { readAloud: 'yes', keepRecordings: 1 } }).voice.readAloud, false);
  assert.equal(normalizeSettings({ voice: { keepRecordings: 1 } }).voice.keepRecordings, false);
  assert.equal(normalizeSettings({ voice: { language: 'auto' } }).voice.language, 'auto');
});

test('settings: normalization and provider fallback', () => {
  const defaults = normalizeSettings(null);

  const custom = normalizeSettings({
    provider: 'gemini',
    openai: { apiKey: '  sk-1  ', chatModel: '' },
    gemini: { apiKey: 'gm-1', chatModel: ' my-model ', imageModel: 'my-image' },
    outputDir: '  D:\\Out  ',
    extraField: 'ignored',
  });
  assert.equal(custom.provider, 'gemini');
  assert.equal(custom.openai.apiKey, 'sk-1');
  assert.equal(custom.openai.chatModel, DEFAULT_SETTINGS.openai.chatModel);
  assert.equal(custom.gemini.chatModel, 'my-model');
  assert.equal(custom.gemini.imageModel, 'my-image');
  assert.equal(custom.outputDir, 'D:\\Out');
  assert.equal('extraField' in custom, false);

  assert.equal(normalizeSettings({ provider: 'something-else' }).provider, 'gemini');
  assert.equal(normalizeSettings({ provider: 'openai' }).provider, 'openai');
  assert.equal(normalizeSettings({ gemini: { transcribeModel: '  my-voice-model  ' } }).gemini.transcribeModel, 'my-voice-model');
});

test('settings: save and load round trip, broken file gives defaults', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'desk-settings-'));
  try {
    const file = path.join(dir, 'AutomataData', 'settings.json');
    await saveSettings(file, {
      provider: 'gemini',
      openai: { apiKey: 'sk-secret', chatModel: 'gpt-6.2-sol', imageModel: 'gpt-image-2.6-flare' },
      gemini: { apiKey: 'gm-secret', chatModel: 'gemini-3.8-flash', imageModel: 'gemini-nano-banana-2.1' },
      outputDir: '',
    });
    const loaded = await loadSettings(file);
    assert.equal(loaded.provider, 'gemini');
    assert.equal(loaded.openai.apiKey, 'sk-secret');
    assert.equal(loaded.gemini.apiKey, 'gm-secret');

    await fs.writeFile(file, '{ this is not json', 'utf8');
    const fallback = await loadSettings(file);
    assert.equal(fallback.provider, 'gemini');
    assert.equal(fallback.openai.apiKey, '');
    assert.equal(fallback.voice.language, 'en');

    const missing = await loadSettings(path.join(dir, 'nope', 'settings.json'));
    assert.equal(missing.gemini.imageModel, 'gemini-nano-banana-2.1');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('settings: output folder falls back to the portable Output folder', () => {
  const dirs = { defaultOutputDir: path.join('E:\\Automata', 'AutomataData', 'Output') };
  assert.equal(resolveOutputDir({ outputDir: '' }, dirs), dirs.defaultOutputDir);
  assert.equal(resolveOutputDir({ outputDir: 'D:\\Reports' }, dirs), 'D:\\Reports');
});

test('ipc: capText shortens very long text with a note', () => {
  assert.equal(capText('short'), 'short');
  const long = capText('a'.repeat(300050));
  assert.ok(long.length < 300100);
  assert.match(long, /shortened because it is very long/);
});
