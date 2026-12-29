'use strict';

// The one AI module. Every provider has the same interface, so the rest of the
// app never needs to know which provider is in use.
//
// createProvider(settings, deps) -> provider
//   provider.name                                  display name
//   provider.chat({ system, messages })            -> { text }
//        messages: [{ role: 'user' | 'assistant', text, images?: [{ data, mimeType }] }]
//   provider.generateImage({ prompt })             -> { data, mimeType }   (data is base64)
//   provider.editImage({ prompt, image })          -> { data, mimeType }
//        image: { data, mimeType }   (data is base64)
//   provider.transcribe({ data, mimeType, language }) -> { text }
//        data is base64 audio (webm, wav, mp3, m4a, ogg, flac); language is 'en', 'sv' or ''
//   provider.planGuide({ frames, language })       -> { title, intro, steps: [{ frame, title, instruction }] }
//        frames: [{ index, windowTitle, imageData, mimeType }]; frame in a step is a 0-based index
//   provider.testConnection({ model })             -> { ok, message }
//
// To add a provider: write a new file with this interface and add it to the map below.

const { AiError } = require('./errors');
const { createOpenAiProvider } = require('./openai');
const { createGeminiProvider } = require('./gemini');

const FACTORIES = {
  openai: createOpenAiProvider,
  gemini: createGeminiProvider,
};

const PROVIDER_NAMES = {
  openai: 'OpenAI',
  gemini: 'Google Gemini',
};

// Google Gemini is the main provider. Anything else falls back to it.
function normalizeProviderId(value) {
  return value === 'openai' ? 'openai' : 'gemini';
}

/**
 * @param {object} settings  full settings object, or { provider, apiKey, chatModel, imageModel, transcribeModel }
 * @param {object} [deps]    { fetchImpl } for tests
 */
function createProvider(settings = {}, deps = {}) {
  const providerId = normalizeProviderId(settings.provider);
  const config = settings[providerId] || settings;
  return FACTORIES[providerId](config, deps);
}

module.exports = { createProvider, normalizeProviderId, PROVIDER_NAMES, AiError };
