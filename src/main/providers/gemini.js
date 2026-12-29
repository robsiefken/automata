'use strict';

// Google Gemini provider (main provider). Uses the documented REST API with plain fetch:
//   Chat / images / voice: POST https://generativelanguage.googleapis.com/v1beta/interactions
//   Test:                  GET  https://generativelanguage.googleapis.com/v1beta/models
// Requests use store: false, so Google does not keep the conversation for us.

const { AiError, missingKey } = require('./errors');
const { requestJson } = require('./http');
const { GUIDE_SYSTEM, frameLabel, buildGuidePrompt, parseGuidePlan } = require('./guide');
const {
  buildSystemPrompt,
  parseFunctionCalls,
  parseSearchQueries,
  parseSearchSources,
  buildStepsInput,
  historySteps,
  isUnsupportedToolError,
} = require('./search');
const { OFFICE_SYSTEM, buildOfficePrompt, parseOfficePlan } = require('../office/prompt');

const PROVIDER_NAME = 'Google Gemini';
const API_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const DEFAULT_CHAT_MODEL = 'gemini-3.8-flash';
const DEFAULT_IMAGE_MODEL = 'gemini-nano-banana-2.1';
const DEFAULT_TRANSCRIBE_MODEL = 'gemini-transcribe-1';
const CHAT_TIMEOUT_MS = 180000;
const IMAGE_TIMEOUT_MS = 300000;
const TRANSCRIBE_TIMEOUT_MS = 180000;
const GUIDE_TIMEOUT_MS = 300000;

// Language hint for transcription. "auto" or empty lets Gemini detect the language.
const TRANSCRIBE_LANGUAGES = { en: 'en-US', sv: 'sv-SE' };
const AUDIO_MIME_ALIASES = {
  'audio/mp4': 'audio/m4a',
  'audio/x-m4a': 'audio/m4a',
  'audio/mpeg': 'audio/mp3',
  'audio/x-wav': 'audio/wav',
  'audio/wave': 'audio/wav',
};

function normalizeAudioMime(mimeType) {
  const mime = String(mimeType || '').toLowerCase().split(';')[0].trim();
  if (AUDIO_MIME_ALIASES[mime]) return AUDIO_MIME_ALIASES[mime];
  return mime || 'audio/webm';
}

/** Build the Interactions API input parts from our simple message shape. */
function buildInput(messages) {
  const turns = (messages || []).filter((m) => m && ((m.text && m.text.trim()) || (m.images && m.images.length)));
  const parts = [];
  if (turns.length === 0) return parts;

  if (turns.length === 1 && turns[0].role !== 'assistant') {
    const only = turns[0];
    if (only.text && only.text.trim()) parts.push({ type: 'text', text: only.text });
    for (const image of only.images || []) {
      parts.push({ type: 'image', mime_type: image.mimeType || 'image/png', data: image.data });
    }
    return parts;
  }

  // More than one turn: send the conversation as text, then attach the images of the last user turn.
  const transcript = turns
    .map((m) => `${m.role === 'assistant' ? 'Assistant' : 'User'}: ${m.text || ''}`)
    .join('\n\n');
  parts.push({
    type: 'text',
    text: `${transcript}\n\nWrite only the next Assistant reply.`,
  });
  const last = turns[turns.length - 1];
  if (last.role !== 'assistant') {
    for (const image of last.images || []) {
      parts.push({ type: 'image', mime_type: image.mimeType || 'image/png', data: image.data });
    }
  }
  return parts;
}

/** Collect content items from an Interactions reply (new "steps" or older "outputs"). */
function contentItems(json) {
  const items = [];
  const steps = Array.isArray(json && json.steps)
    ? json.steps
    : Array.isArray(json && json.outputs)
      ? json.outputs
      : [];
  const skipTypes = new Set(['thought', 'function_call', 'function_result', 'tool_call', 'tool_result', 'error']);
  for (const step of steps) {
    if (!step || typeof step !== 'object') continue;
    const type = step.type;
    if (type && skipTypes.has(type)) continue;
    if (Array.isArray(step.content)) {
      for (const part of step.content) {
        if (part && typeof part === 'object') items.push(part);
      }
    } else if (type === 'text' || type === 'image' || type === 'output_text' || type === 'output_image') {
      items.push(step);
    }
  }
  return items;
}

/** Read answer text from an Interactions reply. */
function parseInteractionText(json) {
  if (typeof (json && json.output_text) === 'string' && json.output_text.trim()) {
    return json.output_text.trim();
  }
  const texts = contentItems(json)
    .filter((item) => typeof item.text === 'string' && (item.type === 'text' || item.type === 'output_text' || !item.type))
    .map((item) => item.text);
  return texts.join('\n').trim();
}

/** Read the first image from an Interactions reply. */
function parseInteractionImage(json) {
  for (const item of contentItems(json)) {
    const data = item.data || (item.inline_data && item.inline_data.data) || (item.inlineData && item.inlineData.data);
    const isImage = item.type === 'image' || item.type === 'output_image' || (!item.text && data);
    if (isImage && typeof data === 'string' && data) {
      const mime =
        item.mime_type ||
        item.mimeType ||
        (item.inline_data && item.inline_data.mimeType) ||
        (item.inlineData && item.inlineData.mimeType) ||
        'image/png';
      return { data, mimeType: mime };
    }
  }
  const top = json && json.output_image;
  if (top && typeof top.data === 'string' && top.data) {
    return { data: top.data, mimeType: top.mime_type || top.mimeType || 'image/png' };
  }
  return null;
}

/** Build the Interactions request body for a transcription. Exported for tests. */
function buildTranscribeBody({ model, data, mimeType, language }) {
  const body = {
    model,
    input: [{ type: 'audio', data, mime_type: normalizeAudioMime(mimeType) }],
    store: false,
  };
  const languageCode = TRANSCRIBE_LANGUAGES[String(language || '').toLowerCase()] || '';
  if (languageCode) {
    body.generation_config = { transcription_config: { language_codes: [languageCode] } };
  }
  return body;
}

function createGeminiProvider(config = {}, deps = {}) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const apiKey = String(config.apiKey || '').trim();
  const chatModel = String(config.chatModel || '').trim() || DEFAULT_CHAT_MODEL;
  const imageModel = String(config.imageModel || '').trim() || DEFAULT_IMAGE_MODEL;
  const transcribeModel = String(config.transcribeModel || '').trim() || DEFAULT_TRANSCRIBE_MODEL;

  function requireKey() {
    if (!apiKey) throw missingKey(PROVIDER_NAME);
  }

  function headers() {
    return { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' };
  }

  async function interact(body, { timeoutMs, model }) {
    return requestJson(
      fetchImpl,
      PROVIDER_NAME,
      `${API_BASE}/interactions`,
      { method: 'POST', headers: headers(), body: JSON.stringify(body) },
      { timeoutMs, model }
    );
  }

  async function chat({ system, messages = [], model } = {}) {
    requireKey();
    const useModel = String(model || '').trim() || chatModel;
    const body = { model: useModel, input: buildInput(messages), store: false };
    if (system && String(system).trim()) body.system_instruction = String(system);
    const json = await interact(body, { timeoutMs: CHAT_TIMEOUT_MS, model: useModel });
    const text = parseInteractionText(json);
    if (!text) throw new AiError('empty_answer', 'Google Gemini returned an empty answer. Try again.');
    return { text };
  }

  async function generateImage({ prompt, model } = {}) {
    requireKey();
    const useModel = String(model || '').trim() || imageModel;
    const body = {
      model: useModel,
      input: [{ type: 'text', text: String(prompt || '') }],
      response_format: [{ type: 'image' }],
      store: false,
    };
    const json = await interact(body, { timeoutMs: IMAGE_TIMEOUT_MS, model: useModel });
    const image = parseInteractionImage(json);
    if (!image) throw new AiError('no_image', 'Google Gemini did not return an image. Try a different instruction.');
    return image;
  }

  async function editImage({ prompt, image, model } = {}) {
    requireKey();
    if (!image || !image.data) {
      throw new AiError('unsupported_file', 'Open an image before you ask for an edit.');
    }
    const useModel = String(model || '').trim() || imageModel;
    const body = {
      model: useModel,
      input: [
        { type: 'image', mime_type: image.mimeType || 'image/png', data: image.data },
        { type: 'text', text: String(prompt || '') },
      ],
      response_format: [{ type: 'image' }],
      store: false,
    };
    const json = await interact(body, { timeoutMs: IMAGE_TIMEOUT_MS, model: useModel });
    const result = parseInteractionImage(json);
    if (!result) throw new AiError('no_image', 'Google Gemini did not return an image. Try a different instruction.');
    return result;
  }

  async function transcribe({ data, mimeType, language, model } = {}) {
    requireKey();
    if (!data || typeof data !== 'string') {
      throw new AiError('empty_audio', 'There is no audio to transcribe.');
    }
    const useModel = String(model || '').trim() || transcribeModel;
    const body = buildTranscribeBody({ model: useModel, data, mimeType, language });
    const json = await interact(body, { timeoutMs: TRANSCRIBE_TIMEOUT_MS, model: useModel });
    const text = parseInteractionText(json);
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
    const parts = [{ type: 'text', text: buildGuidePrompt(frames, language) }];
    for (const frame of frames) {
      parts.push({ type: 'text', text: frameLabel(frame) });
      parts.push({ type: 'image', mime_type: frame.mimeType || 'image/png', data: frame.imageData });
    }
    const body = { model: useModel, input: parts, store: false, system_instruction: GUIDE_SYSTEM };
    const json = await interact(body, { timeoutMs: GUIDE_TIMEOUT_MS, model: useModel });
    return parseGuidePlan(parseInteractionText(json), frames.length);
  }

  /**
   * Chat with tool use (function calling) and Google Search grounding.
   * tools: Interactions function declarations; executeTool(name, args) -> { ok, summary, result }.
   * Returns { text, sources, queries, toolRuns, searchUsed, searchAvailable, searchUnavailable }.
   * If the model or key refuses Google Search or function tools, the request is
   * tried again without them, so the user still gets an answer.
   */
  async function chatWithTools({ system, messages = [], tools = [], executeTool, search: searchEnabled = true, model } = {}) {
    requireKey();
    const useModel = String(model || '').trim() || chatModel;
    const wantSearch = searchEnabled === true;
    const functionTools = Array.isArray(tools) ? tools : [];
    const attempts = [];
    if (functionTools.length > 0 && wantSearch) attempts.push({ tools: [...functionTools, { type: 'google_search' }], search: true, functions: true });
    if (functionTools.length > 0) attempts.push({ tools: [...functionTools], search: false, functions: true });
    if (wantSearch) attempts.push({ tools: [{ type: 'google_search' }], search: true, functions: false });
    attempts.push({ tools: [], search: false, functions: false });

    let lastError = null;
    for (let index = 0; index < attempts.length; index += 1) {
      const attempt = attempts[index];
      const bodyBase = { model: useModel, store: false };
      if (system && String(system).trim()) {
        bodyBase.system_instruction = buildSystemPrompt(system, { search: attempt.search, tools: attempt.functions });
      }
      if (attempt.tools.length > 0) bodyBase.tools = attempt.tools;
      let inputSteps = buildStepsInput(messages);
      const toolRuns = [];
      try {
        for (let round = 0; round < 6; round += 1) {
          const body = { ...bodyBase, input: inputSteps };
          const json = await interact(body, { timeoutMs: CHAT_TIMEOUT_MS, model: useModel });
          const calls = attempt.functions ? parseFunctionCalls(json) : [];
          if (calls.length > 0 && typeof executeTool === 'function') {
            const results = [];
            for (const call of calls) {
              const run = await executeTool(call.name, call.arguments);
              toolRuns.push({
                name: call.name,
                args: call.arguments || {},
                ok: run.ok !== false,
                summary: run.summary || '',
                data: run.data || null,
              });
              const value = run.result && typeof run.result === 'object' ? run.result : { value: String(run.result === undefined ? '' : run.result) };
              results.push({ type: 'function_result', call_id: call.id, name: call.name, result: value });
            }
            inputSteps = [...inputSteps, ...historySteps(json), ...results];
            continue;
          }
          const text = parseInteractionText(json);
          if (!text) throw new AiError('empty_answer', 'Google Gemini returned an empty answer. Try again.');
          const sources = parseSearchSources(json);
          const queries = parseSearchQueries(json);
          return {
            text,
            sources,
            queries,
            toolRuns,
            searchUsed: queries.length > 0,
            searchAvailable: attempt.search,
            searchUnavailable: wantSearch && !attempt.search,
          };
        }
        throw new AiError('ai_failed', 'The assistant used too many tool steps without finishing. Ask again in a shorter way.');
      } catch (err) {
        lastError = err;
        if (index < attempts.length - 1 && isUnsupportedToolError(err)) continue;
        throw err;
      }
    }
    throw lastError || new AiError('ai_failed', 'The assistant could not answer.');
  }

  /** Plan an edit to a Word, Excel or PowerPoint file. Returns the parsed edit plan. */
  async function planOfficeEdit({ kind, fileName, previewText, instruction, model } = {}) {
    requireKey();
    const useModel = String(model || '').trim() || chatModel;
    const body = {
      model: useModel,
      store: false,
      system_instruction: OFFICE_SYSTEM,
      input: [{ type: 'text', text: buildOfficePrompt({ kind, fileName, previewText, instruction }) }],
    };
    const json = await interact(body, { timeoutMs: CHAT_TIMEOUT_MS, model: useModel });
    const text = parseInteractionText(json);
    if (!text) throw new AiError('ai_failed', 'Google Gemini returned an empty answer. Try again.');
    return parseOfficePlan(text, kind);
  }

  async function testConnection({ model } = {}) {
    requireKey();
    const json = await requestJson(
      fetchImpl,
      PROVIDER_NAME,
      `${API_BASE}/models?pageSize=1000`,
      { method: 'GET', headers: { 'x-goog-api-key': apiKey } },
      { timeoutMs: 30000 }
    );
    const ids = (json && Array.isArray(json.models) ? json.models : [])
      .map((m) => (m && m.name ? String(m.name).replace(/^models\//, '') : ''))
      .filter(Boolean);
    const wanted = String(model || '').trim() || chatModel;
    const modelNote =
      ids.length > 0 && wanted && !ids.includes(wanted)
        ? ` The model "${wanted}" is not in your model list. Check the model name in Settings.`
        : '';
    const count = ids.length > 0 ? ` (${ids.length} models available)` : '';
    return { ok: true, message: `Connected to Google Gemini. The API key works${count}.${modelNote}` };
  }

  return { name: PROVIDER_NAME, chat, chatWithTools, generateImage, editImage, transcribe, planGuide, planOfficeEdit, testConnection };
}

module.exports = {
  createGeminiProvider,
  buildInput,
  buildTranscribeBody,
  parseInteractionText,
  parseInteractionImage,
  normalizeAudioMime,
  TRANSCRIBE_LANGUAGES,
  DEFAULT_CHAT_MODEL,
  DEFAULT_IMAGE_MODEL,
  DEFAULT_TRANSCRIBE_MODEL,
};
