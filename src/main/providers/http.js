'use strict';

// Small fetch helper shared by all AI providers. It turns network and HTTP
// problems into AiError values with clear text.

const { AiError } = require('./errors');

function clip(text, max = 300) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}...` : flat;
}

function providerMessageFromBody(bodyText) {
  if (!bodyText) return '';
  try {
    const json = JSON.parse(bodyText);
    const error = json && json.error;
    let msg = '';
    if (error) {
      if (typeof error === 'string') msg = error;
      else msg = error.message || error.status || error.code || '';
    } else if (json && json.message) {
      msg = json.message;
    }
    if (typeof msg === 'string' && msg.trim()) return msg;
  } catch {
    // Body is not JSON. Use the raw text.
  }
  return clip(bodyText, 300);
}

function mapHttpError({ status, bodyText, providerName, model }) {
  const detail = providerMessageFromBody(bodyText);
  const lower = detail.toLowerCase();

  // A billing or plan problem is not a bad key, even when the provider answers 403.
  if (
    lower.includes('billing') ||
    lower.includes('free tier') ||
    lower.includes('quota') ||
    lower.includes('exceeded your current') ||
    lower.includes('insufficient_quota') ||
    lower.includes('spend limit')
  ) {
    return new AiError(
      'rate_limit',
      `${providerName} says the account cannot make this request: ${clip(detail)} Check billing or quota in the ${providerName} account, or use another API key.`
    );
  }

  const keyProblem =
    status === 401 ||
    status === 403 ||
    lower.includes('api key not valid') ||
    lower.includes('incorrect api key') ||
    lower.includes('api_key_invalid') ||
    lower.includes('unauthenticated') ||
    lower.includes('permission_denied') ||
    lower.includes('invalid authentication');

  if (keyProblem) {
    return new AiError('bad_key', `The API key was rejected by ${providerName}. Check the key in Settings.`);
  }
  if (status === 429) {
    return new AiError('rate_limit', `${providerName} is busy or the account limit was reached. Wait a moment and try again.`);
  }
  if (status === 413) {
    return new AiError('file_too_big', 'The file is too big for the AI provider. Use a smaller file.');
  }
  if (status === 404) {
    const which = model
      ? `The model "${model}" was not found or is not available for this API key.`
      : 'The requested item was not found.';
    return new AiError('model_not_found', `${which} Check the model name in Settings.${detail ? ` (${clip(detail, 200)})` : ''}`);
  }
  if (
    lower.includes('too large') ||
    lower.includes('too big') ||
    lower.includes('maximum size') ||
    lower.includes('image size') ||
    lower.includes('file size')
  ) {
    return new AiError('file_too_big', `The file is too big for ${providerName}: ${clip(detail)}`);
  }
  return new AiError('provider_error', `${providerName} returned an error (${status})${detail ? `: ${clip(detail)}` : '.'}`);
}

function networkError(err, providerName) {
  if (err instanceof AiError) return err;
  const name = (err && err.name) || '';
  if (name === 'TimeoutError' || name === 'AbortError') {
    return new AiError('timeout', `The request to ${providerName} took too long. Check the internet connection and try again.`);
  }
  return new AiError('no_internet', `Cannot reach ${providerName}. Check the internet connection and try again.`);
}

/** Do a fetch and throw AiError on network or HTTP failure. */
async function request(fetchImpl, providerName, url, init = {}, { timeoutMs = 180000, model } = {}) {
  let res;
  try {
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined;
    res = await fetchImpl(url, { ...init, signal });
  } catch (err) {
    throw networkError(err, providerName);
  }
  if (!res.ok) {
    let bodyText = '';
    try {
      bodyText = await res.text();
    } catch {
      // Ignore body read errors.
    }
    throw mapHttpError({ status: res.status, bodyText, providerName, model });
  }
  return res;
}

/** Do a request and read a JSON reply. */
async function requestJson(fetchImpl, providerName, url, init = {}, opts = {}) {
  const res = await request(fetchImpl, providerName, url, init, opts);
  let text = '';
  try {
    text = await res.text();
  } catch {
    throw new AiError('provider_error', `${providerName} sent a reply that could not be read. Try again.`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new AiError('provider_error', `${providerName} sent a reply that could not be read. Try again.`);
  }
}

module.exports = { request, requestJson, mapHttpError, networkError, providerMessageFromBody };
