'use strict';

// File layer: open documents, read images, save results. All file problems
// become AiError values with clear messages.

const fs = require('node:fs/promises');
const path = require('node:path');
const { AiError, fileTooBig, unsupportedFile } = require('../providers/errors');
const { readTextFile, writeTextFile } = require('./text');
const { readDocx, writeDocx } = require('./docx');
const { readPdf } = require('./pdf');
const { parseEmlBuffer, buildReplyEml } = require('./eml');

const DOCUMENT_EXTS = ['.docx', '.pdf', '.txt', '.md', '.eml'];
const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.gif'];
const WRITE_FORMATS = ['docx', 'txt', 'md', 'eml'];

const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

const IMAGE_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

const MIME_EXT = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

const DOCUMENT_FILTERS = [
  { name: 'Documents', extensions: ['docx', 'pdf', 'txt', 'md', 'eml'] },
  { name: 'Word documents', extensions: ['docx'] },
  { name: 'PDF files', extensions: ['pdf'] },
  { name: 'Text and Markdown', extensions: ['txt', 'md'] },
  { name: 'Email files', extensions: ['eml'] },
];

const IMAGE_FILTERS = [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }];

const ATTACHMENT_FILTERS = [
  { name: 'All supported files', extensions: ['docx', 'pdf', 'txt', 'md', 'eml', 'png', 'jpg', 'jpeg', 'webp', 'gif'] },
  { name: 'Documents', extensions: ['docx', 'pdf', 'txt', 'md', 'eml'] },
  { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] },
];

const DOCUMENT_EXT_LIST = 'docx, pdf, txt, md, eml';
const IMAGE_EXT_LIST = 'png, jpg, jpeg, webp, gif';
const ATTACHMENT_EXT_LIST = `${DOCUMENT_EXT_LIST}, ${IMAGE_EXT_LIST}`;

function extensionOf(filePath) {
  return path.extname(filePath).toLowerCase();
}

async function statFile(filePath) {
  const name = path.basename(filePath);
  try {
    return await fs.stat(filePath);
  } catch {
    throw new AiError('file_not_found', `The file "${name}" could not be opened. It may have been moved, renamed or deleted.`);
  }
}

/** Open a document and return its text. */
async function readDocument(filePath) {
  const ext = extensionOf(filePath);
  const name = path.basename(filePath);
  if (!DOCUMENT_EXTS.includes(ext)) {
    throw unsupportedFile(ext.replace('.', ''), DOCUMENT_EXT_LIST);
  }
  const stat = await statFile(filePath);
  if (!stat.isFile()) {
    throw new AiError('file_not_found', `"${name}" is not a file.`);
  }
  if (stat.size > MAX_DOCUMENT_BYTES) {
    throw fileTooBig(name, stat.size, MAX_DOCUMENT_BYTES);
  }

  const kind = ext.slice(1);
  const result = {
    path: filePath,
    name,
    ext: kind,
    kind,
    text: '',
    headers: null,
    body: '',
    warning: '',
    size: stat.size,
  };

  if (kind === 'docx') {
    result.text = await readDocx(filePath);
    if (!result.text) result.warning = 'This Word document contains no text.';
  } else if (kind === 'pdf') {
    const pdf = await readPdf(filePath);
    result.text = pdf.text;
    result.pageCount = pdf.pageCount;
    if (!result.text) {
      result.warning =
        'No text could be extracted from this PDF. It may be a scanned image or have no text layer. Nothing can be summarized or asked about.';
    }
  } else if (kind === 'txt' || kind === 'md') {
    result.text = (await readTextFile(filePath)).replace(/\r\n/g, '\n').trim();
    if (!result.text) result.warning = 'This file is empty.';
  } else if (kind === 'eml') {
    const parsed = await parseEmlBuffer(await fs.readFile(filePath));
    result.headers = parsed.headers;
    result.body = parsed.body;
    result.text = parsed.text;
    if (!parsed.body) result.warning = 'This email has no text body.';
  }
  return result;
}

/**
 * Write a result file. format is one of docx, txt, md, eml.
 * For eml, original must be { headers, body } (the opened email, or the document text as body).
 */
async function writeDocument(filePath, { format, text, original } = {}) {
  const fmt = String(format || '').toLowerCase();
  if (!WRITE_FORMATS.includes(fmt)) {
    throw unsupportedFile(fmt, 'docx, txt, md, eml');
  }
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  if (fmt === 'docx') {
    await writeDocx(filePath, text);
  } else if (fmt === 'eml') {
    const eml = buildReplyEml({ original: original || {}, replyText: text });
    await fs.writeFile(filePath, eml, 'utf8');
  } else {
    await writeTextFile(filePath, text);
  }
  const stat = await fs.stat(filePath);
  return { path: filePath, size: stat.size };
}

/** Read an image as base64 for preview and for the AI providers. */
async function readImage(filePath) {
  const ext = extensionOf(filePath);
  const name = path.basename(filePath);
  if (!IMAGE_EXTS.includes(ext)) {
    throw unsupportedFile(ext.replace('.', ''), IMAGE_EXT_LIST);
  }
  const stat = await statFile(filePath);
  if (!stat.isFile()) {
    throw new AiError('file_not_found', `"${name}" is not a file.`);
  }
  if (stat.size > MAX_IMAGE_BYTES) {
    throw fileTooBig(name, stat.size, MAX_IMAGE_BYTES);
  }
  const buffer = await fs.readFile(filePath);
  return {
    path: filePath,
    name,
    ext: ext.slice(1),
    kind: 'image',
    mimeType: IMAGE_MIME[ext] || 'image/png',
    data: buffer.toString('base64'),
    size: stat.size,
  };
}

function safeBaseName(value, fallback = 'file') {
  const cleaned = String(value || '')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 80);
  return cleaned || fallback;
}

function timestampForName(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

async function exists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/** Find a free file path in dir: name.ext, name-2.ext, name-3.ext ... */
async function uniquePath(dir, baseName, extension) {
  const base = safeBaseName(baseName);
  let candidate = path.join(dir, `${base}${extension}`);
  let counter = 2;
  while (await exists(candidate)) {
    candidate = path.join(dir, `${base}-${counter}${extension}`);
    counter += 1;
  }
  return candidate;
}

/** Save image bytes (base64) into dir without overwriting any file. */
async function saveImageBytes({ dir, baseName, data, mimeType }) {
  const ext = MIME_EXT[String(mimeType || '').toLowerCase()] || '.png';
  await fs.mkdir(dir, { recursive: true });
  const filePath = await uniquePath(dir, baseName, ext);
  const buffer = Buffer.from(data, 'base64');
  await fs.writeFile(filePath, buffer);
  return { path: filePath, size: buffer.length };
}

/** Read a file for the Ask section. Returns a document attachment or an image attachment. */
async function readAttachment(filePath) {
  const ext = extensionOf(filePath);
  if (IMAGE_EXTS.includes(ext)) {
    const image = await readImage(filePath);
    return { type: 'image', path: image.path, name: image.name, mimeType: image.mimeType, data: image.data };
  }
  if (DOCUMENT_EXTS.includes(ext)) {
    const doc = await readDocument(filePath);
    return { type: 'document', path: doc.path, name: doc.name, text: doc.text, warning: doc.warning };
  }
  throw unsupportedFile(ext.replace('.', ''), ATTACHMENT_EXT_LIST);
}

module.exports = {
  DOCUMENT_EXTS,
  IMAGE_EXTS,
  WRITE_FORMATS,
  MAX_DOCUMENT_BYTES,
  MAX_IMAGE_BYTES,
  DOCUMENT_FILTERS,
  IMAGE_FILTERS,
  ATTACHMENT_FILTERS,
  readDocument,
  writeDocument,
  readImage,
  saveImageBytes,
  readAttachment,
  safeBaseName,
  uniquePath,
  timestampForName,
};
