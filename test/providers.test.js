'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createProvider } = require('../src/main/providers');
const { buildMessages, extractChatText } = require('../src/main/providers/openai');
const { buildInput, parseInteractionText, parseInteractionImage } = require('../src/main/providers/gemini');
const { mapHttpError, networkError } = require('../src/main/providers/http');

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    arrayBuffer: async () => Buffer.from(JSON.stringify(body)),
  };
}

function fakeFetch(handler) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    return handler(url, init, calls.length);
  };
  impl.calls = calls;
  return impl;
}

const OPENAI_SETTINGS = {
  provider: 'openai',
  openai: { apiKey: 'sk-test', chatModel: 'gpt-6.2-sol', imageModel: 'gpt-image-2.6-flare' },
  gemini: { apiKey: '' },
};

const GEMINI_SETTINGS = {
  provider: 'gemini',
  openai: { apiKey: '' },
  gemini: { apiKey: 'gm-test', chatModel: 'gemini-3.8-flash', imageModel: 'gemini-nano-banana-2.1' },
};

// ---------------- OpenAI ----------------

test('openai: buildMessages keeps text, images as data URLs and the system prompt', () => {
  const messages = buildMessages('Be short.', [
    { role: 'user', text: 'What is this?', images: [{ data: 'AAAA', mimeType: 'image/png' }] },
    { role: 'assistant', text: 'A cat.' },
    { role: 'user', text: 'And now?' },
  ]);
  assert.equal(messages.length, 4);
  assert.deepEqual(messages[0], { role: 'system', content: 'Be short.' });
  assert.equal(messages[1].role, 'user');
  assert.equal(messages[1].content[0].text, 'What is this?');
  assert.equal(messages[1].content[1].type, 'image_url');
  assert.equal(messages[1].content[1].image_url.url, 'data:image/png;base64,AAAA');
  assert.deepEqual(messages[2], { role: 'assistant', content: 'A cat.' });
  assert.deepEqual(messages[3], { role: 'user', content: 'And now?' });
});

test('openai: extractChatText handles string, parts and refusal', () => {
  assert.equal(extractChatText({ choices: [{ message: { content: '  Hello  ' } }] }), 'Hello');
  assert.equal(extractChatText({ choices: [{ message: { content: [{ type: 'text', text: 'A' }, { type: 'text', text: 'B' }] } }] }), 'AB');
  assert.equal(extractChatText({}), '');
  assert.throws(() => extractChatText({ choices: [{ message: { refusal: 'No.' } }] }), /refused/);
});

test('openai: chat calls chat/completions with bearer key and returns text', async () => {
  const fetchImpl = fakeFetch(() =>
    jsonResponse({ choices: [{ message: { role: 'assistant', content: 'The answer.' } }] })
  );
  const provider = createProvider(OPENAI_SETTINGS, { fetchImpl });
  const result = await provider.chat({
    system: 'System',
    messages: [{ role: 'user', text: 'Question?', images: [{ data: 'BBBB', mimeType: 'image/jpeg' }] }],
  });
  assert.equal(result.text, 'The answer.');
  const call = fetchImpl.calls[0];
  assert.equal(call.url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(call.init.method, 'POST');
  assert.equal(call.init.headers.Authorization, 'Bearer sk-test');
  const body = JSON.parse(call.init.body);
  assert.equal(body.model, 'gpt-6.2-sol');
  assert.equal(body.messages[0].role, 'system');
  assert.equal(body.messages[1].content[1].image_url.url, 'data:image/jpeg;base64,BBBB');
});

test('openai: generateImage posts JSON and decodes b64_json', async () => {
  const fetchImpl = fakeFetch(() => jsonResponse({ data: [{ b64_json: 'SU1BR0U=' }] }));
  const provider = createProvider(OPENAI_SETTINGS, { fetchImpl });
  const image = await provider.generateImage({ prompt: 'A red fox' });
  assert.deepEqual(image, { data: 'SU1BR0U=', mimeType: 'image/png' });
  const call = fetchImpl.calls[0];
  assert.equal(call.url, 'https://api.openai.com/v1/images/generations');
  const body = JSON.parse(call.init.body);
  assert.equal(body.model, 'gpt-image-2.6-flare');
  assert.equal(body.prompt, 'A red fox');
});

test('openai: editImage posts multipart form with model, prompt and image', async () => {
  const fetchImpl = fakeFetch(() => jsonResponse({ data: [{ b64_json: 'RURJVA==' }] }));
  const provider = createProvider(OPENAI_SETTINGS, { fetchImpl });
  const image = await provider.editImage({ prompt: 'Make it blue', image: { data: 'AAAA', mimeType: 'image/png' } });
  assert.equal(image.data, 'RURJVA==');
  const call = fetchImpl.calls[0];
  assert.equal(call.url, 'https://api.openai.com/v1/images/edits');
  assert.ok(call.init.body instanceof FormData);
  assert.equal(call.init.body.get('model'), 'gpt-image-2.6-flare');
  assert.equal(call.init.body.get('prompt'), 'Make it blue');
  assert.ok(call.init.body.get('image'));
  assert.equal(call.init.headers.Authorization, 'Bearer sk-test');
});

test('openai: testConnection lists models and warns about an unknown model', async () => {
  const fetchImpl = fakeFetch(() => jsonResponse({ data: [{ id: 'gpt-6.2-sol' }, { id: 'gpt-image-2.6-flare' }] }));
  const provider = createProvider(OPENAI_SETTINGS, { fetchImpl });
  const ok = await provider.testConnection();
  assert.equal(ok.ok, true);
  assert.match(ok.message, /Connected to OpenAI/);
  assert.doesNotMatch(ok.message, /not in your model list/);
  const wrong = await provider.testConnection({ model: 'no-such-model' });
  assert.match(wrong.message, /not in your model list/);
  assert.equal(fetchImpl.calls[0].url, 'https://api.openai.com/v1/models');
});

test('providers: a missing key gives a clear error before any network call', async () => {
  const fetchImpl = fakeFetch(() => {
    throw new Error('should not be called');
  });
  const openai = createProvider({ provider: 'openai', openai: { apiKey: '' } }, { fetchImpl });
  await assert.rejects(openai.chat({ messages: [{ role: 'user', text: 'Hi' }] }), (err) => {
    assert.equal(err.code, 'missing_key');
    assert.match(err.message, /No API key is set for OpenAI/);
    return true;
  });
  const gemini = createProvider({ provider: 'gemini', gemini: { apiKey: '' } }, { fetchImpl });
  await assert.rejects(gemini.testConnection(), (err) => err.code === 'missing_key' && /Google Gemini/.test(err.message));
  assert.equal(fetchImpl.calls.length, 0);
});

// ---------------- Gemini ----------------

test('gemini: buildInput sends one user turn with text and image parts', () => {
  const parts = buildInput([{ role: 'user', text: 'What is this?', images: [{ data: 'CCCC', mimeType: 'image/png' }] }]);
  assert.equal(parts.length, 2);
  assert.deepEqual(parts[0], { type: 'text', text: 'What is this?' });
  assert.deepEqual(parts[1], { type: 'image', mime_type: 'image/png', data: 'CCCC' });
});

test('gemini: buildInput turns a multi-turn chat into a transcript plus the last images', () => {
  const parts = buildInput([
    { role: 'user', text: 'Hi, I am Rob.' },
    { role: 'assistant', text: 'Hello Rob.' },
    { role: 'user', text: 'Who am I?', images: [{ data: 'DDDD', mimeType: 'image/jpeg' }] },
  ]);
  assert.equal(parts.length, 2);
  assert.match(parts[0].text, /User: Hi, I am Rob\./);
  assert.match(parts[0].text, /Assistant: Hello Rob\./);
  assert.match(parts[0].text, /User: Who am I\?/);
  assert.equal(parts[1].type, 'image');
  assert.equal(parts[1].mime_type, 'image/jpeg');
});

test('gemini: parseInteractionText and parseInteractionImage read new steps and legacy outputs', () => {
  const stepsReply = {
    id: 'int_1',
    steps: [
      { type: 'thought', signature: 'abc' },
      { type: 'model_output', content: [{ type: 'text', text: 'Answer text.' }] },
    ],
  };
  assert.equal(parseInteractionText(stepsReply), 'Answer text.');
  assert.equal(parseInteractionImage(stepsReply), null);

  const legacyReply = { outputs: [{ type: 'text', text: 'Legacy text.' }] };
  assert.equal(parseInteractionText(legacyReply), 'Legacy text.');

  const imageReply = {
    steps: [
      { type: 'model_output', content: [{ type: 'text', text: 'Here you go' }, { type: 'image', data: 'SU1H', mime_type: 'image/png' }] },
    ],
  };
  assert.deepEqual(parseInteractionImage(imageReply), { data: 'SU1H', mimeType: 'image/png' });
  assert.deepEqual(parseInteractionImage({ outputs: [{ type: 'image', data: 'T0xE', mime_type: 'image/jpeg' }] }), {
    data: 'T0xE',
    mimeType: 'image/jpeg',
  });
  assert.deepEqual(parseInteractionImage({ output_image: { data: 'VE9Q', mime_type: 'image/webp' } }), {
    data: 'VE9Q',
    mimeType: 'image/webp',
  });
});

test('gemini: chat posts to interactions with x-goog-api-key, store false and system instruction', async () => {
  const fetchImpl = fakeFetch(() =>
    jsonResponse({ steps: [{ type: 'model_output', content: [{ type: 'text', text: 'Svar.' }] }] })
  );
  const provider = createProvider(GEMINI_SETTINGS, { fetchImpl });
  const result = await provider.chat({ system: 'System text', messages: [{ role: 'user', text: 'Hej' }] });
  assert.equal(result.text, 'Svar.');
  const call = fetchImpl.calls[0];
  assert.equal(call.url, 'https://generativelanguage.googleapis.com/v1beta/interactions');
  assert.equal(call.init.headers['x-goog-api-key'], 'gm-test');
  const body = JSON.parse(call.init.body);
  assert.equal(body.model, 'gemini-3.8-flash');
  assert.equal(body.store, false);
  assert.equal(body.system_instruction, 'System text');
  assert.deepEqual(body.input, [{ type: 'text', text: 'Hej' }]);
});

test('gemini: generateImage and editImage request an image and return it', async () => {
  const reply = { steps: [{ type: 'model_output', content: [{ type: 'image', data: 'R0VN', mime_type: 'image/png' }] }] };
  const fetchImpl = fakeFetch(() => jsonResponse(reply));
  const provider = createProvider(GEMINI_SETTINGS, { fetchImpl });

  const generated = await provider.generateImage({ prompt: 'A blue chair' });
  assert.deepEqual(generated, { data: 'R0VN', mimeType: 'image/png' });
  const genBody = JSON.parse(fetchImpl.calls[0].init.body);
  assert.equal(genBody.model, 'gemini-nano-banana-2.1');
  assert.deepEqual(genBody.input, [{ type: 'text', text: 'A blue chair' }]);
  assert.deepEqual(genBody.response_format, [{ type: 'image' }]);

  const edited = await provider.editImage({ prompt: 'Make it red', image: { data: 'T1JJ', mimeType: 'image/jpeg' } });
  assert.equal(edited.data, 'R0VN');
  const editBody = JSON.parse(fetchImpl.calls[1].init.body);
  assert.deepEqual(editBody.input[0], { type: 'image', mime_type: 'image/jpeg', data: 'T1JJ' });
  assert.equal(editBody.input[1].text, 'Make it red');
});

test('gemini: testConnection lists models and checks the chat model name', async () => {
  const fetchImpl = fakeFetch(() =>
    jsonResponse({ models: [{ name: 'models/gemini-3.8-flash' }, { name: 'models/gemini-nano-banana-2.1' }] })
  );
  const provider = createProvider(GEMINI_SETTINGS, { fetchImpl });
  const result = await provider.testConnection();
  assert.equal(result.ok, true);
  assert.match(result.message, /Connected to Google Gemini/);
  assert.doesNotMatch(result.message, /not in your model list/);
  const wrong = await provider.testConnection({ model: 'gemini-unknown' });
  assert.match(wrong.message, /not in your model list/);
  assert.equal(fetchImpl.calls[0].url, 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000');
});

// ---------------- Errors ----------------

test('errors: HTTP problems become clear messages', () => {
  assert.equal(mapHttpError({ status: 401, bodyText: '{}', providerName: 'OpenAI' }).code, 'bad_key');
  assert.match(mapHttpError({ status: 401, bodyText: '{}', providerName: 'OpenAI' }).message, /rejected by OpenAI/);
  assert.equal(
    mapHttpError({ status: 400, bodyText: JSON.stringify({ error: { message: 'API key not valid. Please pass a valid API key.' } }), providerName: 'Google Gemini' }).code,
    'bad_key'
  );
  assert.equal(mapHttpError({ status: 429, bodyText: '{}', providerName: 'OpenAI' }).code, 'rate_limit');
  assert.equal(mapHttpError({ status: 413, bodyText: '', providerName: 'OpenAI' }).code, 'file_too_big');
  const notFound = mapHttpError({ status: 404, bodyText: JSON.stringify({ error: { message: 'model not found' } }), providerName: 'OpenAI', model: 'bad-model' });
  assert.equal(notFound.code, 'model_not_found');
  assert.match(notFound.message, /bad-model/);
  const generic = mapHttpError({ status: 500, bodyText: 'oops', providerName: 'OpenAI' });
  assert.equal(generic.code, 'provider_error');
  assert.match(generic.message, /OpenAI returned an error \(500\): oops/);
});

test('errors: network failures and timeouts become clear messages', () => {
  const offline = networkError(new TypeError('fetch failed'), 'OpenAI');
  assert.equal(offline.code, 'no_internet');
  assert.match(offline.message, /Cannot reach OpenAI/);
  const timeout = networkError(Object.assign(new Error('timeout'), { name: 'TimeoutError' }), 'Google Gemini');
  assert.equal(timeout.code, 'timeout');
});

test('errors: provider throws mapped error for a bad key and for offline', async () => {
  const badKeyFetch = fakeFetch(() => jsonResponse({ error: { message: 'Incorrect API key provided.' } }, 401));
  const openai = createProvider(OPENAI_SETTINGS, { fetchImpl: badKeyFetch });
  await assert.rejects(openai.chat({ messages: [{ role: 'user', text: 'Hi' }] }), (err) => err.code === 'bad_key');
  await assert.rejects(openai.generateImage({ prompt: 'x' }), (err) => err.code === 'bad_key');

  const offlineFetch = fakeFetch(() => {
    throw new TypeError('fetch failed');
  });
  const gemini = createProvider(GEMINI_SETTINGS, { fetchImpl: offlineFetch });
  await assert.rejects(gemini.chat({ messages: [{ role: 'user', text: 'Hi' }] }), (err) => err.code === 'no_internet');

  const badKeyGemini = createProvider(GEMINI_SETTINGS, {
    fetchImpl: fakeFetch(() => jsonResponse({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } }, 400)),
  });
  await assert.rejects(badKeyGemini.testConnection(), (err) => err.code === 'bad_key' && /Google Gemini/.test(err.message));
});

test('errors: no image in reply and missing image are clear', async () => {
  const provider = createProvider(GEMINI_SETTINGS, { fetchImpl: fakeFetch(() => jsonResponse({ steps: [{ type: 'model_output', content: [{ type: 'text', text: 'Sorry' }] }] })) });
  await assert.rejects(provider.generateImage({ prompt: 'x' }), (err) => err.code === 'no_image');
  await assert.rejects(provider.editImage({ prompt: 'x' }), (err) => err.code === 'unsupported_file');
});


// ---------------- Voice / transcription ----------------

const { buildTranscribeBody } = require('../src/main/providers/gemini');

test('gemini: transcribe sends inline audio to gemini-transcribe-1 with a language hint', async () => {
  const fetchImpl = fakeFetch(() =>
    jsonResponse({ steps: [{ type: 'model_output', content: [{ type: 'text', text: 'Hello there.' }] }] })
  );
  const provider = createProvider(GEMINI_SETTINGS, { fetchImpl });
  const result = await provider.transcribe({ data: 'QUJD', mimeType: 'audio/webm;codecs=opus', language: 'en' });
  assert.equal(result.text, 'Hello there.');

  const call = fetchImpl.calls[0];
  assert.equal(call.url, 'https://generativelanguage.googleapis.com/v1beta/interactions');
  assert.equal(call.init.headers['x-goog-api-key'], 'gm-test');
  const body = JSON.parse(call.init.body);
  assert.equal(body.model, 'gemini-transcribe-1');
  assert.equal(body.store, false);
  assert.deepEqual(body.input, [{ type: 'audio', data: 'QUJD', mime_type: 'audio/webm' }]);
  assert.deepEqual(body.generation_config, { transcription_config: { language_codes: ['en-US'] } });
});

test('gemini: transcribe body maps languages and audio types, and omits the hint for automatic', () => {
  const en = buildTranscribeBody({ model: 'gemini-transcribe-1', data: 'AA==', mimeType: 'audio/mp4', language: 'en' });
  assert.equal(en.input[0].mime_type, 'audio/m4a');
  assert.deepEqual(en.generation_config.transcription_config.language_codes, ['en-US']);

  const sv = buildTranscribeBody({ model: 'gemini-transcribe-1', data: 'AA==', mimeType: 'audio/mpeg', language: 'sv' });
  assert.equal(sv.input[0].mime_type, 'audio/mp3');
  assert.deepEqual(sv.generation_config.transcription_config.language_codes, ['sv-SE']);

  const auto = buildTranscribeBody({ model: 'gemini-transcribe-1', data: 'AA==', mimeType: 'audio/wav', language: 'auto' });
  assert.equal('generation_config' in auto, false);
  assert.equal(auto.input[0].mime_type, 'audio/wav');

  const custom = buildTranscribeBody({ model: 'my-voice-model', data: 'AA==', mimeType: 'audio/webm', language: '' });
  assert.equal(custom.model, 'my-voice-model');
});

test('gemini: custom transcribe model from settings is used', async () => {
  const fetchImpl = fakeFetch(() => jsonResponse({ output_text: 'Custom.' }));
  const provider = createProvider(
    { provider: 'gemini', gemini: { apiKey: 'gm-test', transcribeModel: 'gemini-transcribe-custom' } },
    { fetchImpl }
  );
  await provider.transcribe({ data: 'QUJD', mimeType: 'audio/webm', language: 'en' });
  assert.equal(JSON.parse(fetchImpl.calls[0].init.body).model, 'gemini-transcribe-custom');
});

test('gemini: transcribe errors are clear (no speech, no audio, missing key)', async () => {
  const empty = createProvider(GEMINI_SETTINGS, {
    fetchImpl: fakeFetch(() => jsonResponse({ steps: [{ type: 'model_output', content: [{ type: 'text', text: '  ' }] }] })),
  });
  await assert.rejects(empty.transcribe({ data: 'QUJD', mimeType: 'audio/webm' }), (err) => err.code === 'empty_transcript' && /No speech was found/.test(err.message));

  const noCall = fakeFetch(() => jsonResponse({}));
  const provider = createProvider(GEMINI_SETTINGS, { fetchImpl: noCall });
  await assert.rejects(provider.transcribe({ data: '', mimeType: 'audio/webm' }), (err) => err.code === 'empty_audio');
  assert.equal(noCall.calls.length, 0);

  const noKey = createProvider({ provider: 'gemini', gemini: { apiKey: '' } }, { fetchImpl: noCall });
  await assert.rejects(noKey.transcribe({ data: 'QUJD', mimeType: 'audio/webm' }), (err) => err.code === 'missing_key' && /Google Gemini/.test(err.message));
});

test('openai: transcribe posts multipart audio to /v1/audio/transcriptions', async () => {
  const fetchImpl = fakeFetch(() => jsonResponse({ text: ' Hej från filen. ' }));
  const provider = createProvider(OPENAI_SETTINGS, { fetchImpl });
  const result = await provider.transcribe({ data: 'QUJD', mimeType: 'audio/webm', language: 'sv' });
  assert.equal(result.text, 'Hej från filen.');
  const call = fetchImpl.calls[0];
  assert.equal(call.url, 'https://api.openai.com/v1/audio/transcriptions');
  assert.equal(call.init.headers.Authorization, 'Bearer sk-test');
  assert.ok(call.init.body instanceof FormData);
  assert.equal(call.init.body.get('model'), 'gpt-transcribe');
  assert.equal(call.init.body.get('language'), 'sv');
  const file = call.init.body.get('file');
  assert.ok(file);
  assert.equal(file.type, 'audio/webm');

  await provider.transcribe({ data: 'QUJD', mimeType: 'audio/mp4', language: 'auto' });
  const second = fetchImpl.calls[1].init.body;
  assert.equal(second.get('language'), null);
  assert.equal(second.get('file').type, 'audio/m4a');
});

test('errors: a billing or plan problem on 403 is not reported as a bad key', () => {
  const body = JSON.stringify({
    error: {
      message: 'The Gemini API free tier is not available for this project. To use the Gemini API, please set up billing to upgrade to the paid tier.',
      code: 'permission_denied',
    },
  });
  const err = mapHttpError({ status: 403, bodyText: body, providerName: 'Google Gemini', model: 'gemini-transcribe-1' });
  assert.equal(err.code, 'rate_limit');
  assert.match(err.message, /billing/i);
  assert.equal(err.code === 'bad_key', false);
});
