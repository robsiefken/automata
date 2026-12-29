'use strict';

// Settings for Automata. Saved as JSON in the portable data folder.

const fs = require('node:fs/promises');
const path = require('node:path');

const PROVIDERS = ['openai', 'gemini'];
const LANGUAGES = ['en', 'sv', 'auto'];
const CAPTURE_WIDTHS = [640, 960, 1280, 1920];
const MAX_FRAMES_RANGE = { min: 5, max: 300, defaultValue: 60 };

const DEFAULT_SETTINGS = Object.freeze({
  // Google Gemini is the main provider.
  provider: 'gemini',
  openai: {
    apiKey: '',
    chatModel: 'gpt-6.2-sol',
    imageModel: 'gpt-image-2.6-flare',
    transcribeModel: 'gpt-transcribe',
  },
  gemini: {
    apiKey: '',
    chatModel: 'gemini-3.8-flash',
    imageModel: 'gemini-nano-banana-2.1',
    transcribeModel: 'gemini-transcribe-1',
  },
  outputDir: '',
  voice: {
    micDeviceId: '',
    readAloud: false,
    narrationVoice: '',
    rate: 1,
    keepRecordings: false,
    language: 'en',
  },
  capture: {
    frameWidth: 1280,
    maxFrames: 60,
  },
  // Let Ask search the internet with Google Search grounding (default on).
  search: {
    enabled: true,
  },
});

function cleanString(value, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback;
}

function normalizeProviderSettings(raw, defaults) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    apiKey: cleanString(source.apiKey, defaults.apiKey),
    chatModel: cleanString(source.chatModel, '') || defaults.chatModel,
    imageModel: cleanString(source.imageModel, '') || defaults.imageModel,
    transcribeModel: cleanString(source.transcribeModel, '') || defaults.transcribeModel,
  };
}

function normalizeRate(value) {
  const number = typeof value === 'number' ? value : Number.parseFloat(value);
  if (!Number.isFinite(number)) return DEFAULT_SETTINGS.voice.rate;
  return Math.round(Math.min(2, Math.max(0.5, number)) * 100) / 100;
}

function normalizeCaptureSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const width = Number(source.frameWidth);
  const maxFrames = Number.parseInt(source.maxFrames, 10);
  return {
    frameWidth: CAPTURE_WIDTHS.includes(width) ? width : DEFAULT_SETTINGS.capture.frameWidth,
    maxFrames: Number.isFinite(maxFrames)
      ? Math.min(MAX_FRAMES_RANGE.max, Math.max(MAX_FRAMES_RANGE.min, maxFrames))
      : MAX_FRAMES_RANGE.defaultValue,
  };
}

function normalizeSearchSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return { enabled: source.enabled !== false };
}

function normalizeVoiceSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    micDeviceId: cleanString(source.micDeviceId, ''),
    readAloud: source.readAloud === true,
    narrationVoice: cleanString(source.narrationVoice, ''),
    rate: normalizeRate(source.rate),
    keepRecordings: source.keepRecordings === true,
    language: LANGUAGES.includes(source.language) ? source.language : DEFAULT_SETTINGS.voice.language,
  };
}

/** Return a complete, valid settings object built from any input. */
function normalizeSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const provider = PROVIDERS.includes(source.provider) ? source.provider : DEFAULT_SETTINGS.provider;
  return {
    provider,
    openai: normalizeProviderSettings(source.openai, DEFAULT_SETTINGS.openai),
    gemini: normalizeProviderSettings(source.gemini, DEFAULT_SETTINGS.gemini),
    outputDir: cleanString(source.outputDir, ''),
    voice: normalizeVoiceSettings(source.voice),
    capture: normalizeCaptureSettings(source.capture),
    search: normalizeSearchSettings(source.search),
  };
}

/** Load settings. A missing or broken file gives the defaults. */
async function loadSettings(file) {
  try {
    const text = await fs.readFile(file, 'utf8');
    return normalizeSettings(JSON.parse(text));
  } catch {
    return normalizeSettings(null);
  }
}

/** Save settings safely: write a temp file, then rename it into place. */
async function saveSettings(file, settings) {
  const normalized = normalizeSettings(settings);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(normalized, null, 2), 'utf8');
  await fs.rename(tmp, file);
  return normalized;
}

/** The folder where output files go by default. */
function resolveOutputDir(settings, dirs) {
  const configured = cleanString(settings && settings.outputDir);
  return configured || dirs.defaultOutputDir;
}

module.exports = {
  DEFAULT_SETTINGS,
  PROVIDERS,
  LANGUAGES,
  CAPTURE_WIDTHS,
  normalizeSettings,
  normalizeVoiceSettings,
  normalizeCaptureSettings,
  normalizeSearchSettings,
  loadSettings,
  saveSettings,
  resolveOutputDir,
};
