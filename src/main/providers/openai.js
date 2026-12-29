'use strict';

// OpenAI provider (optional; Google Gemini is the main provider).
// Uses the documented REST API with plain fetch:
//   Chat:          POST https://api.openai.com/v1/chat/completions
//   Image:         POST https://api.openai.com/v1/images/generations
//                  POST https://api.openai.com/v1/images/edits
//   Transcription: POST https://api.openai.com/v1/audio/transcriptions
//   Test:          GET  https://api.openai.com/v1/models

const { AiError, missingKey } = require('./errors');
const { request, requestJson } = require('./http');
const { GUIDE_SYSTEM, frameLabel, buildGuidePrompt, parseGuidePlan } = require('./guide');
const { buildSystemPrompt } = require('./search');
const { OFFICE_SYSTEM, buildOfficePrompt, parseOfficePlan } = require('../office/prompt');

const PROVIDER_NAME = 'OpenAI';
const API_BASE = 'https://api.openai.com/v1';
const DEFAULT_CHAT_MODEL = 'gpt-6.2-sol';
const DEFAULT_IMAGE_MODEL = 'gpt-image-2.6-flare';
const DEFAULT_TRANSCRIBE_MODEL = 'gpt-transcribe';
const CHAT_TIMEOUT_MS = 180000;
const IMAGE_TIMEOUT_MS = 300000;
const TRANSCRIBE_TIMEOUT_MS = 180000;
const GUIDE_TIMEOUT_MS = 300000;

const MIME_EXTENSIONS = {
  'image/png': 'image.png',
  'image/jpeg': 'image.jpg',
  'image/webp': 'image.webp',
  'image/gif': 'image.gif',
};

const AUDIO_EXTENSIONS = {
  'audio/mp3': '.mp3',
  'audio/mpeg': '.mp3',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/m4a': '.m4a',
  'audio/mp4': '.m4a',
  'audio/webm': '.webm',
  'audio/ogg': '.ogg',
};

function normalizeAudioMime(mimeType) {
  const mime = String(mimeType || '').toLowerCase().split(';')[0].trim();
  if (mime === 'audio/x-wav') return 'audio/wav';
  if (mime === 'audio/mp4') return 'audio/m4a';
  return mime || 'audio/webm';
}

/** Build the Chat Completions message list from our simple message shape. */
function buildMessages(system, messages) {
  const result = [];
  if (system && String(system).trim()) {
    result.push({ role: 'system', content: String(system) });
  }
  for (const message of messages || []) {
    if (!message) continue;
    const role = message.role === 'assistant' ? 'assistant' : 'user';
    const text = typeof message.text === 'string' ? message.text : '';
    const images = Array.isArray(message.images) ? message.images : [];
    if (role === 'user' && images.length > 0) {
      const parts = [];
      if (text.trim()) parts.push({ type: 'text', text });
      for (const image of images) {
        parts.push({
          type: 'image_url',
          image_url: { url: `data:${image.mimeType || 'image/png'};base64,${image.data}` },
        });
      }
      result.push({ role, content: parts });
    } else {
      result.push({ role, content: text });
    }
  }
  return result;
}

/** Read the answer text from a Chat Completions reply. */
function extractChatText(json) {
  const message = json && json.choices && json.choices[0] && json.choices[0].message;
  if (!message) return '';
  if (message.refusal) {
    throw new AiError('provider_error', `OpenAI refused to answer: ${message.refusal}`);
  }
  if (typeof message.content === 'string') return message.content.trim();
  if (Array.isArray(message.content)) {
    return message.content
      .map((part) => (typeof part === 'string' ? part : (part && (part.text || part.content)) || ''))
      .join('')
      .trim();
  }
  return '';
}

function createOpenAiProvider(config = {}, deps = {}) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const apiKey = String(config.apiKey || '').trim();
  const chatModel = String(config.chatModel || '').trim() || DEFAULT_CHAT_MODEL;
  const imageModel = String(config.imageModel || '').trim() || DEFAULT_IMAGE_MODEL;
  const transcribeModel = String(config.transcribeModel || '').trim() || DEFAULT_TRANSCRIBE_MODEL;

  function requireKey() {
    if (!apiKey) throw missingKey(PROVIDER_NAME);
  }

  async function imageFromReply(json, model) {
    const item = json && Array.isArray(json.data) ? json.data[0] : null;
    if (item && item.b64_json) {
      return { data: item.b64_json, mimeType: 'image/png' };
    }
    if (item && item.url) {
      const res = await request(fetchImpl, PROVIDER_NAME, item.url, { method: 'GET' }, { timeoutMs: 120000, model });
      const buffer = Buffer.from(await res.arrayBuffer());
      const mimeType = (res.headers && res.headers.get && res.headers.get('content-type')) || 'image/png';
      return { data: buffer.toString('base64'), mimeType: mimeType.split(';')[0].trim() || 'image/png' };
    }
    throw new AiError('no_image', 'OpenAI did not return an image. Try a different instruction.');
  }

  async function chat({ system, messages = [], model } = {}) {
    requireKey();
    const useModel = String(model || '').trim() || chatModel;
    const body = { model: useModel, messages: buildMessages(system, messages) };
    const json = await requestJson(
      fetchImpl,
      PROVIDER_NAME,
      `${API_BASE}/chat/completions`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      { timeoutMs: CHAT_TIMEOUT_MS, model: useModel }
    );
    const text = extractChatText(json);
    if (!text) throw new AiError('empty_answer', 'OpenAI returned an empty answer. Try again.');
    return { text };
  }

  async function generateImage({ prompt, model } = {}) {
    requireKey();
    const useModel = String(model || '').trim() || imageModel;
    const body = { model: useModel, prompt: String(prompt || ''), size: '1024x1024' };
    const json = await requestJson(
      fetchImpl,
      PROVIDER_NAME,
      `${API_BASE}/images/generations`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      { timeoutMs: IMAGE_TIMEOUT_MS, model: useModel }
    );
    return imageFromReply(json, useModel);
  }

  async function editImage({ prompt, image, model } = {}) {
    requireKey();
    if (!image || !image.data) {
      throw new AiError('unsupported_file', 'Open an image before you ask for an edit.');
    }
    const useModel = String(model || '').trim() || imageModel;
    const form = new FormData();
    form.append('model', useModel);
    form.append('prompt', String(prompt || ''));
    const mimeType = image.mimeType || 'image/png';
    const bytes = Buffer.from(image.data, 'base64');
    form.append('image', new Blob([bytes], { type: mimeType }), MIME_EXTENSIONS[mimeType] || 'image.png');
    const json = await requestJson(
      fetchImpl,
      PROVIDER_NAME,
      `${API_BASE}/images/edits`,
      { method: 'POST', headers: { Authorization: `Bearer ${apiKey}` }, body: form },
      { timeoutMs: IMAGE_TIMEOUT_MS, model: useModel }
    );
    return imageFromReply(json, useModel);
  }

  async function transcribe({ data, mimeType, language, model } = {}) {
    requireKey();
    if (!data || typeof data !== 'string') {
      throw new AiError('empty_audio', 'There is no audio to transcribe.');
    }
    const useModel = String(model || '').trim() || transcribeModel;
    const mime = normalizeAudioMime(mimeType);
    const form = new FormData();
    form.append('model', useModel);
    form.append('file', new Blob([Buffer.from(data, 'base64')], { type: mime }), `audio${AUDIO_EXTENSIONS[mime] || '.webm'}`);
    if (/^[a-z]{2}$/.test(String(language || ''))) form.append('language', String(language));
    const json = await requestJson(
      fetchImpl,
      PROVIDER_NAME,
      `${API_BASE}/audio/transcriptions`,
      { method: 'POST', headers: { Authorization: `Bearer ${apiKey}` }, body: form },
      { timeoutMs: TRANSCRIBE_TIMEOUT_MS, model: useModel }
    );
    const text = typeof (json && json.text) === 'string' ? json.text.trim() : '';
    if (!text) throw new AiError('empty_transcript', 'No speech was found in the clip. Try again.');
    return { text };
  }

  /** Build guide steps from kept frames with vision. Returns { title, intro, steps: [{ frame, title, instruction }] }. */
  async function planGuide({ frames = [], language = 'en', model } = {}) {
    requireKey();
    if (!Array.isArray(frames) || frames.length === 0) {
      throw new AiError('ai_failed', 'There are no frames to build steps from.');
    }
    const useModel = String(model || '').trim() || chatModel;
    const content = [{ type: 'text', text: buildGuidePrompt(frames, language) }];
    for (const frame of frames) {
      content.push({ type: 'text', text: frameLabel(frame) });
      content.push({ type: 'image_url', image_url: { url: `data:${frame.mimeType || 'image/png'};base64,${frame.imageData}` } });
    }
    const json = await requestJson(
      fetchImpl,
      PROVIDER_NAME,
      `${API_BASE}/chat/completions`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: useModel, messages: [{ role: 'system', content: GUIDE_SYSTEM }, { role: 'user', content }] }),
      },
      { timeoutMs: GUIDE_TIMEOUT_MS, model: useModel }
    );
    return parseGuidePlan(extractChatText(json), frames.length);
  }

  /**
   * OpenAI is the optional provider. Ask tools (calculator, file search, Office)
   * and web search use Google Gemini, so this gives a plain chat answer.
   */
  async function chatWithTools({ system, messages = [] } = {}) {
    const result = await chat({ system: buildSystemPrompt(system, { search: false, tools: false }), messages });
    return { text: result.text, sources: [], queries: [], toolRuns: [], searchUsed: false, searchAvailable: false, searchUnavailable: false, toolsUnavailable: true };
  }

  /** Plan an edit to a Word, Excel or PowerPoint file. Returns the parsed edit plan. */
  async function planOfficeEdit({ kind, fileName, previewText, instruction, model } = {}) {
    requireKey();
    const useModel = String(model || '').trim() || chatModel;
    const json = await requestJson(
      fetchImpl,
      PROVIDER_NAME,
      `${API_BASE}/chat/completions`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: useModel,
          messages: [
            { role: 'system', content: OFFICE_SYSTEM },
            { role: 'user', content: buildOfficePrompt({ kind, fileName, previewText, instruction }) },
          ],
        }),
      },
      { timeoutMs: CHAT_TIMEOUT_MS, model: useModel }
    );
    const text = extractChatText(json);
    if (!text) throw new AiError('ai_failed', 'OpenAI returned an empty answer. Try again.');
    return parseOfficePlan(text, kind);
  }

  async function testConnection({ model } = {}) {
    requireKey();
    const json = await requestJson(
      fetchImpl,
      PROVIDER_NAME,
      `${API_BASE}/models`,
      { method: 'GET', headers: { Authorization: `Bearer ${apiKey}` } },
      { timeoutMs: 30000 }
    );
    const ids = json && Array.isArray(json.data) ? json.data.map((m) => m && m.id).filter(Boolean) : [];
    const wanted = String(model || '').trim() || chatModel;
    const modelNote =
      ids.length > 0 && wanted && !ids.includes(wanted)
        ? ` The model "${wanted}" is not in your model list. Check the model name in Settings.`
        : '';
    const count = ids.length > 0 ? ` (${ids.length} models available)` : '';
    return { ok: true, message: `Connected to OpenAI. The API key works${count}.${modelNote}` };
  }

  return { name: PROVIDER_NAME, chat, chatWithTools, generateImage, editImage, transcribe, planGuide, planOfficeEdit, testConnection };
}

module.exports = {
  createOpenAiProvider,
  buildMessages,
  extractChatText,
  normalizeAudioMime,
  DEFAULT_CHAT_MODEL,
  DEFAULT_IMAGE_MODEL,
  DEFAULT_TRANSCRIBE_MODEL,
};
