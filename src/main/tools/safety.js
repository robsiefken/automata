'use strict';

// Write safety for Office files: Automata never overwrites an existing
// file without a clear yes from the user. All writes go through these helpers.

const path = require('node:path');
const { AiError } = require('../providers/errors');

const OVERWRITE_MESSAGE = 'Automata will not replace an existing file without your yes. Save it as a new file, or confirm that the original may be replaced.';

/**
 * Decide where an edit result is saved.
 * - Default: a new file in outputDir: "<name>-edited.<ext>" (or -2, -3 ... when it exists).
 * - replaceOriginal === true: the original file itself.
 * Never returns the original path unless replaceOriginal is exactly true.
 */
function chooseEditTarget({ sourcePath, outputDir, replaceOriginal = false, suffix = '-edited' }) {
  const original = path.resolve(String(sourcePath || ''));
  if (replaceOriginal === true) return original;
  const ext = path.extname(original);
  const base = path.basename(original, ext);
  const dir = outputDir ? path.resolve(String(outputDir)) : path.dirname(original);
  // The new file must never land on the original path.
  let candidate = path.join(dir, `${base}${suffix}${ext}`);
  if (candidate.toLowerCase() === original.toLowerCase()) {
    candidate = path.join(dir, `${base}-edited${ext}`);
  }
  return candidate;
}

/**
 * Check a write target before writing. Throws unless:
 * - the target is not the original file, or
 * - replaceOriginal === true and confirmed === true.
 */
function assertWriteAllowed({ targetPath, originalPath, replaceOriginal = false, confirmed = false }) {
  const target = path.resolve(String(targetPath || ''));
  if (!target) throw new AiError('error', 'No file name was given for the result.');
  const original = originalPath ? path.resolve(String(originalPath)) : '';
  if (original && target.toLowerCase() === original.toLowerCase() && !(replaceOriginal === true && confirmed === true)) {
    throw new AiError('overwrite_needs_yes', OVERWRITE_MESSAGE);
  }
  return target;
}

/** True when the user said yes to replacing the original file. */
function canReplaceOriginal({ replaceOriginal, confirmed }) {
  return replaceOriginal === true && confirmed === true;
}

module.exports = { OVERWRITE_MESSAGE, chooseEditTarget, assertWriteAllowed, canReplaceOriginal };
