'use strict';

// Office files: Word (.docx), Excel (.xlsx) and PowerPoint (.pptx).
// Read previews, create new files from text, and edit files with an AI plan.
// Every edit is saved as a NEW file unless the user clearly said yes to
// replacing the original (see tools/safety.js).

const fs = require('node:fs/promises');
const path = require('node:path');
const { AiError, fileTooBig, unsupportedFile } = require('../providers/errors');
const files = require('../files');
const { buildDocxBuffer } = require('../files/docx');
const docx = require('./docxOffice');
const xlsx = require('./xlsxOffice');
const pptx = require('./pptxOffice');
const prompt = require('./prompt');
const safety = require('../tools/safety');

const OFFICE_EXTS = ['.docx', '.xlsx', '.pptx'];
const OFFICE_EXT_LIST = 'docx, xlsx, pptx';
const MAX_OFFICE_BYTES = 50 * 1024 * 1024;
const OFFICE_FILTERS = [
  { name: 'Office files', extensions: ['docx', 'xlsx', 'pptx'] },
  { name: 'Word documents', extensions: ['docx'] },
  { name: 'Excel workbooks', extensions: ['xlsx'] },
  { name: 'PowerPoint presentations', extensions: ['pptx'] },
];
const LOCK_MESSAGE = (name) => `The file "${name}" is open in Office or locked. Close it in Word, Excel or PowerPoint and try again.`;

function officeKind(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  if (ext === '.docx') return 'docx';
  if (ext === '.xlsx') return 'xlsx';
  if (ext === '.pptx') return 'pptx';
  throw unsupportedFile(ext.replace('.', ''), OFFICE_EXT_LIST);
}

function lockCandidates(filePath) {
  const dir = path.dirname(filePath);
  const name = path.basename(filePath);
  const list = [path.join(dir, `~$${name}`)];
  // Word sometimes drops the first two letters of long names in its lock file.
  if (name.length > 2) list.push(path.join(dir, `~$${name.slice(2)}`));
  return list;
}

async function exists(target) {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

/** Throws a plain error when Office has the file open (a ~$ lock file sits next to it). */
async function assertNotLocked(filePath) {
  for (const candidate of lockCandidates(filePath)) {
    if (await exists(candidate)) {
      throw new AiError('file_locked', LOCK_MESSAGE(path.basename(filePath)));
    }
  }
}

function isLockError(err) {
  return Boolean(err && ['EBUSY', 'EPERM', 'EACCES'].includes(err.code));
}

async function checkOfficeFile(filePath) {
  const name = path.basename(String(filePath || ''));
  const kind = officeKind(filePath);
  let stat;
  try {
    stat = await fs.stat(filePath);
  } catch {
    throw new AiError('file_not_found', `The file "${name}" could not be opened. It may have been moved, renamed or deleted.`);
  }
  if (!stat.isFile()) throw new AiError('file_not_found', `"${name}" is not a file.`);
  if (stat.size > MAX_OFFICE_BYTES) throw fileTooBig(name, stat.size, MAX_OFFICE_BYTES);
  return { kind, name, size: stat.size, mtime: stat.mtime.toISOString() };
}

async function readPreview(kind, filePath) {
  if (kind === 'docx') {
    const result = await docx.readDocxOffice(filePath);
    return { paragraphs: result.paragraphs, tables: result.tables, text: result.text };
  }
  if (kind === 'xlsx') return xlsx.readXlsxOffice(filePath);
  return pptx.readPptxOffice(filePath);
}

/** Open an Office file and return a preview. */
async function readOffice(filePath) {
  const info = await checkOfficeFile(filePath);
  const preview = await readPreview(info.kind, filePath);
  return { kind: info.kind, name: info.name, path: filePath, size: info.size, modified: info.mtime, preview };
}

/** The compact text view of a preview that goes to the AI prompt. */
function promptTextFor(kind, preview) {
  if (kind === 'docx') return prompt.docxPromptText(preview);
  if (kind === 'xlsx') return xlsx.workbookPromptText(preview);
  return pptx.pptxPromptText(preview);
}

async function writeBuffer(targetPath, buffer, originalName) {
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  const tmp = `${targetPath}.tmp-${Date.now()}`;
  try {
    await fs.writeFile(tmp, buffer);
    await fs.rename(tmp, targetPath);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    if (isLockError(err)) throw new AiError('file_locked', LOCK_MESSAGE(originalName || path.basename(targetPath)));
    throw new AiError('error', `The file could not be saved: ${path.basename(targetPath)}. ${err.code || ''}`.trim());
  }
}

/**
 * Apply an edit plan to an Office file.
 * replaceOriginal === true needs confirmed === true, otherwise the write is refused.
 * Returns { path, kind, name, replacedOriginal, summary, applied, warnings, preview }.
 */
async function applyOfficeEdit({ filePath, plan, replaceOriginal = false, confirmed = false, outputDir } = {}) {
  const info = await checkOfficeFile(filePath);
  if (!plan || typeof plan !== 'object') {
    throw new AiError('ai_failed', 'There is no edit to apply.');
  }
  const replace = replaceOriginal === true;
  if (replace) {
    safety.assertWriteAllowed({ targetPath: filePath, originalPath: filePath, replaceOriginal: true, confirmed: confirmed === true });
    await assertNotLocked(filePath);
  }

  // Build the new file in memory first, so a failure never touches the disk.
  let buffer;
  let result;
  if (info.kind === 'docx') {
    result = await docx.buildEditedDocx(filePath, plan);
    buffer = result.buffer;
  } else if (info.kind === 'xlsx') {
    const workbook = await xlsx.loadWorkbook(filePath);
    result = xlsx.applyXlsxPlan(workbook, plan);
    buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  } else {
    result = await pptx.buildEditedPptx(filePath, plan);
    buffer = result.buffer;
  }
  if (!result || (Array.isArray(result.applied) && result.applied.length === 0)) {
    const why = result && result.warnings && result.warnings.length ? ` ${result.warnings.join(' ')}` : '';
    throw new AiError('ai_failed', `The edit did not match anything in the file, so nothing was changed.${why}`);
  }

  let targetPath;
  if (replace) {
    targetPath = filePath;
  } else {
    const dir = outputDir ? path.resolve(String(outputDir)) : path.dirname(filePath);
    const base = path.basename(filePath, path.extname(filePath));
    targetPath = await files.uniquePath(dir, `${base}-edited`, path.extname(filePath));
  }
  // Final check: never write to the original without a yes.
  safety.assertWriteAllowed({ targetPath, originalPath: filePath, replaceOriginal: replace, confirmed: confirmed === true });

  await writeBuffer(targetPath, buffer, path.basename(filePath));
  const preview = await readPreview(info.kind, targetPath);
  let size = buffer.length;
  try {
    size = (await fs.stat(targetPath)).size;
  } catch {
    // Keep the buffer size.
  }
  return {
    path: targetPath,
    kind: info.kind,
    name: path.basename(targetPath),
    size,
    replacedOriginal: replace,
    summary: typeof plan.summary === 'string' ? plan.summary : '',
    applied: result.applied || [],
    warnings: result.warnings || [],
    preview,
  };
}

/**
 * Create a new Office file in outputDir from a text content.
 * type: 'docx' | 'xlsx' | 'pptx'.
 * docx: plain text, "# " headings and "- " bullets.
 * xlsx: rows as CSV or tab separated text; numbers become numbers, =... become formulas.
 * pptx: "# Slide title" starts a slide, "- line" is a bullet line.
 */
async function createOfficeFromContent({ type, title = '', content = '', outputDir } = {}) {
  const kind = String(type || '').toLowerCase().replace(/^\./, '');
  if (!['docx', 'xlsx', 'pptx'].includes(kind)) {
    throw unsupportedFile(kind || 'unknown', 'docx, xlsx, pptx');
  }
  const text = String(content === null || content === undefined ? '' : content).replace(/\r\n/g, '\n').trim();
  if (!text) throw new AiError('empty_content', 'There is nothing to put in the file yet. Write some content first.');
  if (!outputDir) throw new AiError('error', 'No output folder is set. Open Settings and choose an output folder.');
  const dir = path.resolve(String(outputDir));
  const fallback = kind === 'docx' ? 'document' : kind === 'xlsx' ? 'spreadsheet' : 'presentation';
  const base = files.safeBaseName(title || fallback, fallback);
  await fs.mkdir(dir, { recursive: true });
  const targetPath = await files.uniquePath(dir, base, `.${kind}`);

  let buffer;
  let applied;
  if (kind === 'docx') {
    buffer = await buildDocxBuffer(text);
    applied = [{ kind: 'create', format: 'docx' }];
  } else if (kind === 'xlsx') {
    const rows = xlsx.parseTableText(text);
    if (rows.length === 0) throw new AiError('empty_content', 'There are no rows to put in the spreadsheet. Write one row per line.');
    const sheetName = files.safeBaseName(title || 'Sheet1', 'Sheet1').slice(0, 31);
    buffer = await xlsx.buildXlsxBuffer({ sheetName, rows });
    applied = [{ kind: 'create', format: 'xlsx', rows: rows.length }];
  } else {
    const slides = pptx.parseSlidesText(text, title || 'Presentation');
    if (slides.length === 0) throw new AiError('empty_content', 'There is nothing to put in the presentation. Write some text first.');
    buffer = await pptx.buildPptxBuffer({ title: title || 'Presentation', slides });
    applied = [{ kind: 'create', format: 'pptx', slides: slides.length }];
  }
  await writeBuffer(targetPath, Buffer.from(buffer), base);
  const preview = await readPreview(kind, targetPath);
  return { path: targetPath, kind, name: path.basename(targetPath), size: buffer.length, applied, warnings: [], preview, created: true };
}

module.exports = {
  OFFICE_EXTS,
  OFFICE_EXT_LIST,
  OFFICE_FILTERS,
  MAX_OFFICE_BYTES,
  officeKind,
  checkOfficeFile,
  assertNotLocked,
  readOffice,
  readPreview,
  promptTextFor,
  applyOfficeEdit,
  createOfficeFromContent,
  LOCK_MESSAGE,
};
