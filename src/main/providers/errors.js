'use strict';

// One error type for the AI layer. Each error has a short code and a clear message
// that the user can act on.

class AiError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'AiError';
    this.code = code;
  }
}

const MB = 1024 * 1024;

function megabytes(bytes) {
  return `${(bytes / MB).toFixed(1)} MB`;
}

function missingKey(providerName) {
  return new AiError('missing_key', `No API key is set for ${providerName}. Open Settings and add your API key.`);
}

function fileTooBig(name, size, limit) {
  return new AiError('file_too_big', `The file "${name}" is too big (${megabytes(size)}). The limit is ${Math.round(limit / MB)} MB.`);
}

function unsupportedFile(ext, supported) {
  const shown = ext || 'unknown';
  return new AiError('unsupported_file', `The file type ".${shown}" is not supported. Supported types: ${supported}.`);
}

function notImplemented(feature) {
  return new AiError('not_implemented', `${feature} is not available yet.`);
}

module.exports = { AiError, megabytes, missingKey, fileTooBig, unsupportedFile, notImplemented };
