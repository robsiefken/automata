'use strict';

// Excel (.xlsx) reading and editing with ExcelJS. Cell values and formulas are
// read, and edits keep the other formulas working.

const ExcelJS = require('exceljs');
const { AiError } = require('../providers/errors');

const PREVIEW_ROWS = 20;
const PREVIEW_COLS = 12;
const PROMPT_ROWS = 40;
const PROMPT_COLS = 12;
const MAX_SHEETS = 20;

const CELL_RE = /^[A-Za-z]{1,3}[1-9][0-9]{0,6}$/;
const SHEET_NAME_MAX = 31;

function columnLetter(col) {
  let n = col;
  let out = '';
  while (n > 0) {
    const rest = (n - 1) % 26;
    out = String.fromCharCode(65 + rest) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function cellAddress(row, col) {
  return `${columnLetter(col)}${row}`;
}

function damaged() {
  return new AiError('damaged_file', 'The Excel file is damaged or is not a real .xlsx file. Open it in Excel and save it again.');
}

function formatCellValue(value) {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') return value;
  if (typeof value === 'object') {
    if (Array.isArray(value.richText)) return value.richText.map((part) => part.text || '').join('');
    if (typeof value.formula === 'string' || typeof value.sharedFormula === 'string') {
      return value.result !== undefined && value.result !== null ? value.result : '';
    }
    if (value.text !== undefined) return value.text;
    if (value.error !== undefined) return String(value.error);
  }
  return String(value);
}

function cellFormula(cell) {
  const value = cell && cell.value;
  if (!value || typeof value !== 'object') return '';
  if (typeof value.formula === 'string') return `=${value.formula}`;
  if (typeof value.sharedFormula === 'string') return `=${value.sharedFormula}`;
  return '';
}

/** Describe a sheet for preview and for the AI prompt. */
function sheetSummary(worksheet, { maxRows = PREVIEW_ROWS, maxCols = PREVIEW_COLS } = {}) {
  const rowCount = Math.max(worksheet.actualRowCount || 0, worksheet.rowCount || 0, 0);
  const columnCount = Math.min(Math.max(worksheet.actualColumnCount || 0, worksheet.columnCount || 0, 0), 16384);
  const cols = Math.min(columnCount || maxCols, maxCols);
  const rows = [];
  const lastRow = Math.min(rowCount || maxRows, maxRows);
  for (let r = 1; r <= lastRow; r += 1) {
    const row = worksheet.getRow(r);
    const cells = [];
    for (let c = 1; c <= cols; c += 1) {
      const cell = row.getCell(c);
      const formula = cellFormula(cell);
      const value = formatCellValue(cell.value);
      const text = formula || (value === '' ? '' : String(value));
      cells.push({ address: cellAddress(r, c), text, formula, value });
    }
    // Drop empty rows at the very end of the preview.
    rows.push(cells);
  }
  while (rows.length > 0 && rows[rows.length - 1].every((cell) => cell.text === '')) rows.pop();
  return {
    name: worksheet.name,
    rowCount,
    columnCount,
    columns: Array.from({ length: cols }, (_, i) => columnLetter(i + 1)),
    rows: rows.map((cells) => cells.map((cell) => cell.text)),
    cells: rows,
  };
}

async function loadWorkbook(filePath) {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.readFile(filePath);
  } catch (err) {
    if (err && (err.code === 'EBUSY' || err.code === 'EPERM' || err.code === 'EACCES')) {
      throw new AiError('file_locked', `The Excel file "${filePath.split(/[\\/]/).pop()}" is open in Excel or locked. Close it in Excel and try again.`);
    }
    if (err && err.code === 'ENOENT') {
      throw new AiError('file_not_found', `The Excel file could not be opened. It may have been moved or deleted.`);
    }
    throw damaged();
  }
  if (!workbook.worksheets || workbook.worksheets.length === 0) throw damaged();
  return workbook;
}

/** Read an .xlsx file: sheets, cell values, formulas and a preview table. */
async function readXlsxOffice(filePath) {
  const workbook = await loadWorkbook(filePath);
  const all = workbook.worksheets.map((ws) => sheetSummary(ws, { maxRows: PREVIEW_ROWS, maxCols: PREVIEW_COLS }));
  const sheets = all.slice(0, MAX_SHEETS);
  const formulas = [];
  for (const ws of workbook.worksheets) {
    for (let r = 1; r <= Math.min(ws.rowCount || 0, 200); r += 1) {
      const row = ws.getRow(r);
      for (let c = 1; c <= Math.min(ws.columnCount || 0, 50); c += 1) {
        const formula = cellFormula(row.getCell(c));
        if (formula) formulas.push({ sheet: ws.name, cell: cellAddress(r, c), formula });
      }
    }
  }
  return { sheets, formulas: formulas.slice(0, 200) };
}

/** Make a workbook summary that is small enough to send to the AI. */
function workbookPromptText(preview) {
  const out = [];
  for (const sheet of preview.sheets || []) {
    const limited = { ...sheet, cells: undefined };
    const ws = sheet;
    out.push(`Sheet "${ws.name}" (${ws.rowCount} rows, ${ws.columnCount} columns)`);
    const rows = (ws.cells || []).slice(0, PROMPT_ROWS).map((cells) => cells.slice(0, PROMPT_COLS).map((cell) => ({ cell: cell.address, text: cell.text })).filter((cell) => cell.text !== ''));
    for (const row of rows) {
      if (row.length === 0) continue;
      out.push(row.map((cell) => `${cell.cell}: ${String(cell.text).slice(0, 120)}`).join(' | '));
    }
  }
  return out.join('\n');
}

/** Check a formula for obvious problems and give a plain message. */
function validateFormula(formula) {
  const raw = String(formula || '').trim();
  const body = raw.startsWith('=') ? raw.slice(1) : raw;
  if (!body.trim()) throw new AiError('bad_formula', 'A formula cannot be empty.');
  // Allowed: letters, digits, cell/range addresses, operators, comparison, parentheses, comma, quotes, sheet names in single quotes.
  if (/[^A-Za-z0-9\s+\-*/^&()%.,:!$'"<>=_[\]{};#@]/.test(body)) {
    throw new AiError('bad_formula', `The formula "${raw}" has a character that is not allowed. Check the numbers and cell addresses.`);
  }
  if (/[+\-*/^&:,]\s*$/.test(body)) {
    throw new AiError('bad_formula', `The formula "${raw}" is not complete. It ends with an operator. Check the numbers and cell addresses.`);
  }
  if (/[+\-*/^&]\s*[+\-*/^&]/.test(body.replace(/^\s*-\s*/, ''))) {
    throw new AiError('bad_formula', `The formula "${raw}" has two operators in a row. Check the numbers and cell addresses.`);
  }
  let depth = 0;
  let inString = false;
  for (const ch of body) {
    if (ch === '"') inString = !inString;
    else if (!inString && ch === '(') depth += 1;
    else if (!inString && ch === ')') {
      depth -= 1;
      if (depth < 0) throw new AiError('bad_formula', `The formula "${raw}" has an extra closing parenthesis ).`);
    }
  }
  if (inString) throw new AiError('bad_formula', `The formula "${raw}" has a quote mark that is not closed.`);
  if (depth !== 0) throw new AiError('bad_formula', `The formula "${raw}" is missing a closing parenthesis ).`);
  return `=${body}`;
}

/** Turn a raw input value (string from the AI, number, boolean) into a cell value. */
function toCellValue(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) throw new AiError('bad_number', 'A number in the edit is not valid.');
    return raw;
  }
  if (typeof raw === 'boolean') return raw;
  const text = String(raw);
  if (text.trim().startsWith('=')) return { formula: validateFormula(text).slice(1) };
  const trimmed = text.trim();
  // A number with a broken digit group ("1,2,3" or "12.3.4") is a bad number, not text to store silently.
  if (/^[-+]?[\d.,]+$/.test(trimmed) && /[.,]/.test(trimmed) && !/^[-+]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(trimmed) && !/^[-+]?\d+(\.\d+)?$/.test(trimmed)) {
    throw new AiError('bad_number', `"${trimmed}" is not a valid number. Check the numbers in the edit.`);
  }
  if (/^[-+]?(\d+(\.\d+)?|\.\d+)$/.test(trimmed)) return Number(trimmed);
  if (/^[-+]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(trimmed)) return Number(trimmed.replace(/,/g, ''));
  return text;
}

function findSheet(workbook, name) {
  const wanted = String(name || '').trim().toLowerCase();
  if (wanted) {
    const found = workbook.worksheets.find((ws) => ws.name.toLowerCase() === wanted);
    if (found) return found;
  }
  return workbook.worksheets[0];
}

/**
 * Apply an edit plan to a workbook.
 * plan: { changes: [{ sheet, cell, value, formula }], addRows: [{ sheet, rows: [[...]] }] }
 * Returns { applied, warnings }.
 */
function applyXlsxPlan(workbook, plan = {}) {
  const applied = [];
  const warnings = [];

  for (const change of Array.isArray(plan.changes) ? plan.changes : []) {
    if (!change || typeof change !== 'object') continue;
    const sheetName = String(change.sheet || '').trim();
    const sheet = findSheet(workbook, sheetName);
    if (!sheet) {
      warnings.push(`Sheet "${sheetName}" was not found.`);
      continue;
    }
    const address = String(change.cell || '').trim().toUpperCase();
    if (!CELL_RE.test(address)) {
      warnings.push(`The cell address "${change.cell}" is not valid and was skipped.`);
      continue;
    }
    let value;
    try {
      if (typeof change.formula === 'string' && change.formula.trim()) {
        value = { formula: validateFormula(change.formula).slice(1) };
      } else if (change.value !== undefined) {
        value = toCellValue(change.value);
      } else {
        continue;
      }
    } catch (err) {
      throw err;
    }
    sheet.getCell(address).value = value;
    applied.push({ sheet: sheet.name, cell: address, value: value && typeof value === 'object' && value.formula ? `=${value.formula}` : value });
  }

  for (const add of Array.isArray(plan.addRows) ? plan.addRows : []) {
    if (!add || typeof add !== 'object') continue;
    const sheetName = String(add.sheet || '').trim();
    const sheet = findSheet(workbook, sheetName);
    if (!sheet) {
      warnings.push(`Sheet "${sheetName}" was not found.`);
      continue;
    }
    const rows = Array.isArray(add.rows) ? add.rows : Array.isArray(add.row) ? [add.row] : [];
    let last = sheet.rowCount || 0;
    // Skip a trailing row that only contains an empty string.
    for (const rawRow of rows) {
      const cells = Array.isArray(rawRow) ? rawRow : [rawRow];
      last += 1;
      let written = 0;
      for (let c = 0; c < cells.length; c += 1) {
        const raw = cells[c];
        if (raw === null || raw === undefined || raw === '') continue;
        const value = toCellValue(raw);
        sheet.getCell(cellAddress(last, c + 1)).value = value;
        written += 1;
      }
      applied.push({ sheet: sheet.name, row: last, cells: written });
    }
  }
  return { applied, warnings };
}

/** Build a new workbook from a content text (CSV or tab separated rows). */
function parseTableText(content) {
  const text = String(content === null || content === undefined ? '' : content).replace(/\r\n/g, '\n').trim();
  if (!text) return [];
  const lines = text.split('\n').filter((line) => line.trim() !== '');
  const delimiter = lines.some((line) => line.includes('\t')) ? '\t' : ',';
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else inQuotes = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"' && cell === '') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.trim());
      if (row.some((value) => value !== '')) rows.push(row);
      row = [];
      cell = '';
    } else if (ch !== '\r') {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((value) => value !== '')) rows.push(row);
  return rows;
}

function safeSheetName(name) {
  const cleaned = String(name || 'Sheet1')
    .replace(/[\\/?*[\]:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, SHEET_NAME_MAX);
  return cleaned || 'Sheet1';
}

/** Create a new .xlsx buffer from rows (first row is used as-is; strings starting with = become formulas). */
async function buildXlsxBuffer({ sheetName = 'Sheet1', rows = [] } = {}) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Automata';
  workbook.created = new Date();
  const sheet = workbook.addWorksheet(safeSheetName(sheetName));
  rows.forEach((row, r) => {
    (Array.isArray(row) ? row : [row]).forEach((raw, c) => {
      if (raw === null || raw === undefined || raw === '') return;
      sheet.getCell(r + 1, c + 1).value = toCellValue(raw);
    });
  });
  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

module.exports = {
  readXlsxOffice,
  loadWorkbook,
  applyXlsxPlan,
  workbookPromptText,
  validateFormula,
  toCellValue,
  parseTableText,
  buildXlsxBuffer,
  sheetSummary,
  columnLetter,
  cellAddress,
  formatCellValue,
  cellFormula,
  safeSheetName,
  CELL_RE,
  PREVIEW_ROWS,
  PREVIEW_COLS,
};
