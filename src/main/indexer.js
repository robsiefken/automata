'use strict';

// Local file index for the Files section and the "search_files" tool.
// Rob picks one or more folders (default: Documents, never the whole disk).
// The index stores file names, sizes, dates and types, plus the text of
// .txt, .md, .csv and .docx files for content search. It lives in the portable
// data folder as AutomataData/index/files-index.json.

const fs = require('node:fs/promises');
const path = require('node:path');
const { AiError } = require('./providers/errors');
const { readDocxBuffer } = require('./files/docx');

const INDEX_VERSION = 1;
const CONTENT_EXTS = ['.txt', '.md', '.csv', '.docx'];
const CONTENT_EXT_LIST = 'txt, md, csv, docx';
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.svn',
  '.hg',
  '$recycle.bin',
  'system volume information',
  'appdata',
  'windows',
  'program files',
  'program files (x86)',
  'programdata',
  'onedrivetemp',
]);
const MAX_FILES = 20000;
const MAX_TEXT_CHARS = 20000;
const MAX_CONTENT_BYTES = 10 * 1024 * 1024; // bigger files are indexed by name only
const MAX_DEPTH = 12;
const STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
const SEARCH_LIMIT = 30;

function isContentFile(ext) {
  return CONTENT_EXTS.includes(String(ext || '').toLowerCase());
}

function cleanFolders(folders) {
  const list = Array.isArray(folders) ? folders : [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const value = String(raw || '').trim();
    if (!value) continue;
    const resolved = path.resolve(value);
    const key = resolved.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(resolved);
  }
  return out;
}

/** Turn a buffer of a text file into searchable text, or '' when it looks binary. */
function textFromBuffer(ext, buffer) {
  const lower = String(ext || '').toLowerCase();
  if (lower === '.txt' || lower === '.md' || lower === '.csv') {
    const head = buffer.subarray(0, 8000);
    if (head.includes(0)) return ''; // binary, even with a text name
    return buffer.toString('utf8').replace(/\r\n/g, '\n').trim().slice(0, MAX_TEXT_CHARS);
  }
  return '';
}

async function readContentText(filePath, ext) {
  let stat;
  try {
    stat = await fs.stat(filePath);
  } catch {
    return '';
  }
  if (!stat.isFile() || stat.size > MAX_CONTENT_BYTES || stat.size === 0) return '';
  try {
    const lower = String(ext || '').toLowerCase();
    if (lower === '.docx') {
      const buffer = await fs.readFile(filePath);
      const text = await readDocxBuffer(buffer);
      return String(text || '').replace(/\r\n/g, '\n').trim().slice(0, MAX_TEXT_CHARS);
    }
    return textFromBuffer(lower, await fs.readFile(filePath));
  } catch {
    return ''; // damaged or locked file: index it by name only
  }
}

/**
 * Walk a folder and collect files. Skips hidden folders, system folders,
 * symlinks and node_modules. Problems with single files are ignored.
 */
async function walkFolder(folder, { onFile, limit = MAX_FILES, readText = true, skipSystem = true } = {}) {
  const files = [];
  const visited = new Set();
  async function walk(dir, depth) {
    if (depth > MAX_DEPTH || files.length >= limit) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return; // no access, or gone
    }
    for (const entry of entries) {
      if (files.length >= limit) return;
      const name = entry.name;
      const full = path.join(dir, name);
      let key;
      try {
        key = full.toLowerCase();
      } catch {
        key = full;
      }
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        const lower = name.toLowerCase();
        if (name.startsWith('.') || name.startsWith('~$')) continue;
        // node_modules is always skipped; other system folders only when walking a whole default folder.
        if (lower === 'node_modules' || (skipSystem && SKIP_DIRS.has(lower))) continue;
        if (visited.has(key)) continue;
        visited.add(key);
        await walk(full, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      // Office lock/temp files are not useful in search results.
      if (name.startsWith('~$') || name.startsWith('.~')) continue;
      let stat;
      try {
        stat = await fs.stat(full);
      } catch {
        continue; // locked or deleted while indexing
      }
      const ext = path.extname(name).toLowerCase();
      const record = {
        path: full,
        name,
        dir,
        ext: ext.replace('.', ''),
        size: stat.size,
        modified: stat.mtime.toISOString(),
        text: '',
        hasText: false,
      };
      if (readText && isContentFile(ext)) {
        record.text = await readContentText(full, ext);
        record.hasText = Boolean(record.text);
      }
      files.push(record);
      if (typeof onFile === 'function') onFile(record);
    }
  }
  await walk(folder, 0);
  return files;
}

// ---------- Search------------

function tokenizeQuery(query) {
  const text = String(query === null || query === undefined ? '' : query).trim().toLowerCase();
  const phrases = [];
  const rest = text.replace(/"([^"]+)"/g, (_, phrase) => {
    if (phrase.trim()) phrases.push(phrase.trim());
    return ' ';
  });
  const words = rest.split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 0);
  return { words: Array.from(new Set(words)), phrases, text };
}

function countOccurrences(haystack, needle) {
  if (!needle) return 0;
  let count = 0;
  let from = 0;
  while (count < 50) {
    const at = haystack.indexOf(needle, from);
    if (at < 0) break;
    count += 1;
    from = at + needle.length;
  }
  return count;
}

/** Make a short snippet around the first match in the file text. */
function makeSnippet(text, needles, radius = 70) {
  const lower = text.toLowerCase();
  let at = -1;
  for (const needle of needles) {
    const found = lower.indexOf(needle);
    if (found >= 0 && (at < 0 || found < at)) at = found;
  }
  if (at < 0) at = 0;
  const start = Math.max(0, at - radius);
  const end = Math.min(text.length, at + radius + 60);
  const piece = text.slice(start, end).replace(/\s+/g, ' ').trim();
  return `${start > 0 ? '...' : ''}${piece}${end < text.length ? '...' : ''}`;
}

/**
 * Search the indexed files. scope: 'all' | 'name' | 'content'.
 * Returns { query, results: [{ path, name, dir, ext, size, modified, snippet, matchedIn, score }], total, folders, builtAt, stale }.
 */
function searchInFiles(files, query, { scope = 'all', limit = SEARCH_LIMIT } = {}) {
  const { words, phrases, text } = tokenizeQuery(query);
  if (words.length === 0 && phrases.length === 0) {
    throw new AiError('empty_query', 'Write a word or a name to search for first.');
  }
  const needles = [...phrases, ...words];
  const results = [];
  for (const file of files || []) {
    const nameLower = String(file.name || '').toLowerCase();
    const contentLower = String(file.text || '').toLowerCase();
    const nameMatch = scope !== 'content' && needles.every((needle) => nameLower.includes(needle));
    let contentMatch = false;
    let contentHits = 0;
    if (scope !== 'name' && contentLower) {
      contentMatch = needles.every((needle) => contentLower.includes(needle));
      if (contentMatch) {
        for (const needle of needles) contentHits += Math.min(5, countOccurrences(contentLower, needle));
      }
    }
    if (!nameMatch && !contentMatch) continue;
    let score = 0;
    if (nameMatch) {
      score += 20;
      if (nameLower === text) score += 20;
      if (words.length > 0 && nameLower.startsWith(words[0])) score += 6;
      if (contentMatch) score += 2;
    }
    if (contentMatch) score += 5 + contentHits;
    results.push({
      path: file.path,
      name: file.name,
      dir: file.dir,
      ext: file.ext,
      size: file.size,
      modified: file.modified,
      matchedIn: nameMatch && contentMatch ? 'name and content' : nameMatch ? 'name' : 'content',
      snippet: contentMatch ? makeSnippet(file.text, needles) : '',
      score,
    });
  }
  results.sort((a, b) => b.score - a.score || String(b.modified).localeCompare(String(a.modified)));
  return { query: String(query), total: results.length, results: results.slice(0, limit) };
}

// ---------- Store ----------

function createIndexer({ indexFile, defaultFolders = [], now = () => new Date(), readTextImpl } = {}) {
  let state = null;
  let building = false;

  function emptyState(folders) {
    return { version: INDEX_VERSION, folders: cleanFolders(folders), files: [], builtAt: '', updatedAt: '' };
  }

  async function load() {
    if (state) return state;
    let raw = null;
    try {
      raw = JSON.parse(await fs.readFile(indexFile, 'utf8'));
    } catch {
      raw = null;
    }
    if (raw && typeof raw === 'object' && Array.isArray(raw.files) && Array.isArray(raw.folders)) {
      state = {
        version: INDEX_VERSION,
        folders: cleanFolders(raw.folders),
        files: raw.files
          .filter((file) => file && typeof file.path === 'string' && typeof file.name === 'string')
          .map((file) => ({
            path: file.path,
            name: file.name,
            dir: typeof file.dir === 'string' ? file.dir : path.dirname(file.path),
            ext: typeof file.ext === 'string' ? file.ext.replace('.', '').toLowerCase() : '',
            size: Number(file.size) || 0,
            modified: typeof file.modified === 'string' ? file.modified : '',
            text: typeof file.text === 'string' ? file.text : '',
            hasText: Boolean(file.hasText || (typeof file.text === 'string' && file.text)),
          })),
        builtAt: typeof raw.builtAt === 'string' ? raw.builtAt : '',
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
      };
      if (state.folders.length === 0 && state.files.length === 0) state.folders = cleanFolders(defaultFolders);
      return state;
    }
    state = emptyState(defaultFolders);
    return state;
  }

  async function persist() {
    await fs.mkdir(path.dirname(indexFile), { recursive: true });
    const tmp = `${indexFile}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(state), 'utf8');
    await fs.rename(tmp, indexFile);
  }

  async function status() {
    const current = await load();
    const builtMs = current.builtAt ? Date.parse(current.builtAt) : NaN;
    const ageMs = Number.isFinite(builtMs) ? now().getTime() - builtMs : NaN;
    return {
      folders: current.folders.slice(),
      fileCount: current.files.length,
      textCount: current.files.filter((file) => file.hasText).length,
      builtAt: current.builtAt,
      ageMs: Number.isFinite(ageMs) ? ageMs : null,
      stale: Number.isFinite(ageMs) ? ageMs > STALE_AFTER_MS : current.files.length > 0,
      building,
      contentExts: CONTENT_EXT_LIST,
    };
  }

  /** Set the folders to search. A changed folder list clears the old index. */
  async function setFolders(folders) {
    const current = await load();
    const next = cleanFolders(folders);
    const same = next.length === current.folders.length && next.every((folder, i) => folder.toLowerCase() === current.folders[i].toLowerCase());
    if (!same) {
      state = { ...emptyState(next), builtAt: '', files: [] };
      await persist();
    }
    return status();
  }

  /** Rebuild the index from the picked folders. */
  async function rebuild() {
    const current = await load();
    if (current.folders.length === 0) {
      throw new AiError('no_folder', 'No folder is picked. Choose a folder to search first.');
    }
    if (building) throw new AiError('error', 'The index is being rebuilt already. Wait a moment.');
    building = true;
    try {
      for (const folder of current.folders) {
        try {
          const stat = await fs.stat(folder);
          if (!stat.isDirectory()) {
            throw new AiError('no_folder', `The folder "${folder}" no longer exists. Pick it again.`);
          }
        } catch (err) {
          if (err instanceof AiError) throw err;
          throw new AiError('no_folder', `The folder "${folder}" could not be opened. Pick it again.`);
        }
      }
      const files = [];
      for (const folder of current.folders) {
        if (files.length >= MAX_FILES) break;
        const found = await walkFolder(folder, { limit: MAX_FILES - files.length, readText: false, skipSystem: false });
        for (const file of found) files.push(file);
      }
      // Read the content of the text files in small parallel batches.
      let cursor = 0;
      const workers = new Array(Math.min(8, files.length)).fill(0).map(async () => {
        while (cursor < files.length) {
          const index = cursor;
          cursor += 1;
          const file = files[index];
          if (!isContentFile(`.${file.ext}`)) continue;
          const text = readTextImpl
            ? await readTextImpl(file.path, `.${file.ext}`)
            : await readContentText(file.path, `.${file.ext}`);
          file.text = typeof text === 'string' ? text.slice(0, MAX_TEXT_CHARS) : '';
          file.hasText = Boolean(file.text);
        }
      });
      await Promise.all(workers);
      const stamp = now().toISOString();
      state = {
        version: INDEX_VERSION,
        folders: current.folders.slice(),
        files,
        builtAt: stamp,
        updatedAt: stamp,
      };
      await persist();
      return status();
    } finally {
      building = false;
    }
  }

  async function search(query, options = {}) {
    const tokens = tokenizeQuery(query);
    if (tokens.words.length === 0 && tokens.phrases.length === 0) {
      throw new AiError('empty_query', 'Write a word or a name to search for first.');
    }
    const current = await load();
    if (current.folders.length === 0) {
      throw new AiError('no_folder', 'No folder is picked. Open Files and choose a folder to search.');
    }
    if (current.files.length === 0) {
      throw new AiError('index_empty', 'The file index is empty. Open Files and press Re-index to build it.');
    }
    const result = searchInFiles(current.files, query, options);
    const st = await status();
    return { ...result, folders: st.folders, builtAt: st.builtAt, stale: st.stale };
  }

  return { load, status, setFolders, rebuild, search, indexFile, contentText: readContentText };
}

module.exports = {
  createIndexer,
  walkFolder,
  readContentText,
  textFromBuffer,
  searchInFiles,
  tokenizeQuery,
  makeSnippet,
  isContentFile,
  CONTENT_EXTS,
  CONTENT_EXT_LIST,
  SKIP_DIRS,
  MAX_FILES,
  MAX_TEXT_CHARS,
  STALE_AFTER_MS,
  INDEX_VERSION,
};
