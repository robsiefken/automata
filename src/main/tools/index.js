'use strict';

// Tools the assistant can use in Ask (Gemini function calling):
//   calculate          local math with steps
//   search_files       find files by name or content in Rob's indexed folders
//   read_office_file   read a Word, Excel or PowerPoint file (or a text file)
//   create_office_file make a new .docx, .xlsx or .pptx in the output folder
//
// No tool ever writes to an existing file. New files get a new name in the
// output folder (uniquePath), so nothing is overwritten.

const fs = require('node:fs/promises');
const path = require('node:path');
const calc = require('./calc');
const office = require('../office');
const { AiError } = require('../providers/errors');

const MAX_READ_CHARS = 12000;

const TOOL_DECLARATIONS = [
  {
    type: 'function',
    name: 'calculate',
    description:
      'Do exact math with the local calculator: arithmetic, percentages (for example "18% of 4200"), powers, roots, rounding, parentheses. Use this for every calculation question instead of doing the math yourself. Do not use it for other things.',
    parameters: {
      type: 'object',
      properties: {
        expression: {
          type: 'string',
          description: 'The math expression, for example "18% of 4200" or "(1200 + 350) * 1.25" or "sqrt(144)".',
        },
      },
      required: ['expression'],
    },
  },
  {
    type: 'function',
    name: 'search_files',
    description:
      "Search the files on Rob's computer by file name or by words inside the file (.txt, .md, .csv, .docx). Use this when Rob asks to find a file or asks about something that may be in his own documents. Returns file paths and snippets.",
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Words from the file name or the file content, for example "budget" or "last month budget".',
        },
        scope: {
          type: 'string',
          description: 'Where to look: "all" (default), "name" or "content".',
          enum: ['all', 'name', 'content'],
        },
      },
      required: ['query'],
    },
  },
  {
    type: 'function',
    name: 'read_office_file',
    description:
      'Read the content of a Word (.docx), Excel (.xlsx) or PowerPoint (.pptx) file, or a text file (.txt, .md, .csv). Use the full path from search_files or from Rob. Returns the text of the file.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'The full path of the file, for example "C:\\\\Users\\\\Rob\\\\Documents\\\\budget.docx".',
        },
      },
      required: ['path'],
    },
  },
  {
    type: 'function',
    name: 'create_office_file',
    description:
      'Create a NEW Word (.docx), Excel (.xlsx) or PowerPoint (.pptx) file in the output folder. It never changes an existing file. Use this when Rob asks to make a document, a spreadsheet or a presentation.',
    parameters: {
      type: 'object',
      properties: {
        type: {
          type: 'string',
          description: 'The file type: "docx" for Word, "xlsx" for Excel, "pptx" for PowerPoint.',
          enum: ['docx', 'xlsx', 'pptx'],
        },
        title: {
          type: 'string',
          description: 'A short file name without extension, for example "Travel budget".',
        },
        content: {
          type: 'string',
          description:
            'The content of the file as plain text. Word: normal lines, "# " for headings, "- " for bullets. Excel: one row per line, cells separated by commas or tabs, numbers as numbers, formulas like =SUM(B2:B4). PowerPoint: "# Slide title" starts a new slide, "- " lines are bullets.',
        },
      },
      required: ['type', 'title', 'content'],
    },
  },
];

const TEXT_EXTS = ['.txt', '.md', '.csv'];

function clipText(text, max = MAX_READ_CHARS) {
  const value = String(text === null || text === undefined ? '' : text);
  return value.length > max ? `${value.slice(0, max)}\n... (shortened)` : value;
}

/**
 * Create a tool runner.
 * deps: { indexer, getOutputDir, readOfficeImpl, createOfficeImpl }
 */
function createToolRunner(deps = {}) {
  const getOutputDir = deps.getOutputDir || (async () => '');
  const readOfficeImpl = deps.readOfficeImpl || office.readOffice;
  const createOfficeImpl = deps.createOfficeImpl || office.createOfficeFromContent;

  async function runCalculate(args) {
    const expression = String((args && args.expression) || '').trim();
    const result = calc.calculate(expression);
    return {
      ok: true,
      summary: `${result.expression} = ${result.formatted}`,
      result: {
        expression: result.expression,
        value: result.value,
        formatted: result.formatted,
        steps: result.steps,
        note: 'Show these steps in your answer.',
      },
    };
  }

  async function runSearchFiles(args) {
    const query = String((args && args.query) || '').trim();
    if (!query) throw new AiError('empty_query', 'Write a word or a name to search for first.');
    if (!deps.indexer) throw new AiError('index_empty', 'The file index is not ready. Open Files in the sidebar and build the index first.');
    const scope = ['all', 'name', 'content'].includes(args && args.scope) ? args.scope : 'all';
    const found = await deps.indexer.search(query, { scope, limit: 8 });
    const files = found.results.map((item) => ({
      name: item.name,
      path: item.path,
      folder: item.dir,
      type: item.ext,
      size: item.size,
      modified: item.modified,
      matched: item.matchedIn,
      snippet: item.snippet,
    }));
    return {
      ok: true,
      summary: found.total === 0 ? `No files found for "${query}"` : `Found ${found.total} ${found.total === 1 ? 'file' : 'files'} for "${query}"`,
      result: { query, total: found.total, files, indexedFolders: found.folders, indexOld: found.stale },
      data: { total: found.total, files, stale: found.stale, builtAt: found.builtAt },
    };
  }

  async function runReadOfficeFile(args) {
    const filePath = String((args && args.path) || '').trim();
    if (!filePath) throw new AiError('file_not_found', 'No file path was given.');
    const ext = path.extname(filePath).toLowerCase();
    if (TEXT_EXTS.includes(ext)) {
      let stat;
      try {
        stat = await fs.stat(filePath);
      } catch {
        throw new AiError('file_not_found', `The file "${path.basename(filePath)}" could not be opened. It may have been moved, renamed or deleted.`);
      }
      if (stat.size > office.MAX_OFFICE_BYTES) throw new AiError('file_too_big', `The file "${path.basename(filePath)}" is too big to read. The limit is 50 MB.`);
      const text = await fs.readFile(filePath, 'utf8');
      return {
        ok: true,
        summary: `Read ${path.basename(filePath)}`,
        result: { path: filePath, kind: ext.slice(1), text: clipText(text) },
      };
    }
    const loaded = await readOfficeImpl(filePath);
    let text;
    if (loaded.kind === 'docx') text = clipText(loaded.preview.text || '');
    else text = clipText(office.promptTextFor(loaded.kind, loaded.preview));
    return {
      ok: true,
      summary: `Read ${loaded.name} (${loaded.kind})`,
      result: { path: loaded.path, kind: loaded.kind, text },
    };
  }

  async function runCreateOfficeFile(args) {
    const outputDir = await getOutputDir();
    const created = await createOfficeImpl({
      type: String((args && args.type) || '').trim(),
      title: String((args && args.title) || '').trim(),
      content: String((args && args.content) || ''),
      outputDir,
    });
    return {
      ok: true,
      summary: `Created "${created.name}" in the output folder`,
      result: { path: created.path, kind: created.kind, name: created.name },
      data: { path: created.path, kind: created.kind, name: created.name, title: args && args.title },
    };
  }

  const HANDLERS = {
    calculate: runCalculate,
    search_files: runSearchFiles,
    read_office_file: runReadOfficeFile,
    create_office_file: runCreateOfficeFile,
  };

  /**
   * Run one tool call. Never throws: problems become { ok: false } with a plain line,
   * so the assistant can tell the user what went wrong.
   * Returns { name, ok, summary, result, data? }.
   */
  async function run(name, args) {
    const tool = String(name || '');
    const handler = HANDLERS[tool];
    let input = args;
    if (typeof input === 'string') {
      try {
        input = JSON.parse(input);
      } catch {
        input = {};
      }
    }
    if (!input || typeof input !== 'object') input = {};
    if (!handler) {
      return { name: tool, ok: false, summary: `Unknown tool: ${tool}`, result: { error: `There is no tool named "${tool}".` } };
    }
    try {
      const output = await handler(input);
      return { name: tool, ...output };
    } catch (err) {
      const message = (err && err.message) || 'The tool failed.';
      const code = (err && err.code) || 'error';
      return { name: tool, ok: false, summary: message, result: { error: message, code } };
    }
  }

  return { run, names: Object.keys(HANDLERS) };
}

module.exports = { TOOL_DECLARATIONS, createToolRunner, MAX_READ_CHARS };
