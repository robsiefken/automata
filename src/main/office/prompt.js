'use strict';

// Shared prompt and answer parser for Office edits. The model gets a compact
// text view of the file and Rob's instruction, and answers with a JSON edit plan.

const { AiError } = require('../providers/errors');

const OFFICE_SYSTEM =
  'You edit Word, Excel and PowerPoint files for a colleague. Change only what the instruction asks for. ' +
  'Keep all other text, numbers and formulas as they are. Answer with JSON only, with no text around it.';

function clip(text, max = 400) {
  const flat = String(text === null || text === undefined ? '' : text).replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}...` : flat;
}

/** Describe a Word preview for the prompt: every paragraph with its index. */
function docxPromptText(preview) {
  const paragraphs = Array.isArray(preview && preview.paragraphs) ? preview.paragraphs : [];
  const lines = [];
  const limit = 200;
  paragraphs.slice(0, limit).forEach((p) => {
    const where = p.inTable ? ' [in table]' : p.heading ? ` [heading ${p.level || ''}]` : '';
    lines.push(`[${p.index}]${where} ${clip(p.text, 300) || '(empty paragraph)'}`);
  });
  if (paragraphs.length > limit) lines.push(`... and ${paragraphs.length - limit} more paragraphs.`);
  const tables = Array.isArray(preview && preview.tables) ? preview.tables : [];
  if (tables.length > 0) {
    lines.push('');
    lines.push(`Tables: ${tables.length}. The words in table cells are also listed above, marked [in table].`);
  }
  return lines.join('\n');
}

/**
 * Build the prompt for an Office edit.
 * kind: 'docx' | 'xlsx' | 'pptx'; previewText is the compact text view of the file.
 */
function buildOfficePrompt({ kind, fileName, previewText, instruction }) {
  const lines = [];
  lines.push(`File: ${fileName} (${kind === 'docx' ? 'Word document' : kind === 'xlsx' ? 'Excel workbook' : 'PowerPoint presentation'})`);
  lines.push('');
  lines.push('Current content:');
  lines.push(String(previewText || '').slice(0, 18000));
  lines.push('');
  lines.push(`Instruction from the user: ${String(instruction || '').trim()}`);
  lines.push('');
  if (kind === 'docx') {
    lines.push('Answer with JSON only in this shape:');
    lines.push('{"summary": "One short sentence about what you changed.", "changes": [{"paragraph": 3, "text": "The full new text of paragraph 3."}], "addParagraphs": [{"after": 5, "text": "A new paragraph placed right after paragraph 5."}], "append": ["A new paragraph at the end of the document."]}');
    lines.push('Rules:');
    lines.push('- "paragraph" is the number in square brackets above.');
    lines.push('- A change replaces the whole text of that paragraph. Copy the unchanged words too.');
    lines.push('- Use addParagraphs for new lines next to a paragraph, or append for new lines at the end.');
    lines.push('- Use empty arrays when you do not need them.');
  } else if (kind === 'xlsx') {
    lines.push('Answer with JSON only in this shape:');
    lines.push('{"summary": "One short sentence about what you changed.", "changes": [{"sheet": "Sheet1", "cell": "B5", "value": "Total"}], "addRows": [{"sheet": "Sheet1", "rows": [["Total", "=SUM(B2:B4)"]]}]}');
    lines.push('Rules:');
    lines.push('- "sheet" is a sheet name shown above. "cell" is a cell address like B5.');
    lines.push('- For a number use a JSON number or a number as text. For words use text.');
    lines.push('- To put a formula in a cell, use "formula": "=SUM(B2:B4)" (a text starting with =). Never replace a formula with a typed value unless the instruction says so.');
    lines.push('- addRows adds rows at the bottom of the sheet, each row as a list of cell values in column order.');
    lines.push('- Use empty arrays when you do not need them.');
  } else {
    lines.push('Answer with JSON only in this shape:');
    lines.push('{"summary": "One short sentence about what you changed.", "changes": [{"slide": 1, "paragraph": 2, "text": "The full new text of that text box paragraph."}], "addSlides": [{"title": "Slide title", "bullets": ["First point", "Second point"]}]}');
    lines.push('Rules:');
    lines.push('- "slide" is the slide number shown above. "paragraph" is the number in square brackets for that slide.');
    lines.push('- A change replaces the whole text of that paragraph. Copy the unchanged words too.');
    lines.push('- addSlides adds new slides at the end of the presentation.');
    lines.push('- Use empty arrays when you do not need them.');
  }
  return lines.join('\n');
}

/** Read the JSON object from a model answer (tolerates code fences). */
function extractJson(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  let jsonText = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
  const first = jsonText.indexOf('{');
  const last = jsonText.lastIndexOf('}');
  if (first >= 0 && last > first) jsonText = jsonText.slice(first, last + 1);
  try {
    const data = JSON.parse(jsonText);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

function toIndex(value, min = 0) {
  const n = Number(value);
  return Number.isInteger(n) && n >= min ? n : null;
}

/**
 * Parse the model answer into an edit plan for the file kind.
 * Throws AiError('ai_failed', ...) when the answer cannot be used or changes nothing.
 */
function parseOfficePlan(text, kind) {
  const data = extractJson(text);
  if (!data) {
    throw new AiError('ai_failed', 'The AI answer could not be read as an edit. Try again, or write the instruction in another way.');
  }
  const summary = typeof data.summary === 'string' && data.summary.trim() ? data.summary.trim().slice(0, 300) : '';
  const plan = { summary, changes: [], addParagraphs: [], append: [], addRows: [], addSlides: [] };

  if (kind === 'docx') {
    for (const item of Array.isArray(data.changes) ? data.changes : []) {
      const paragraph = toIndex(item && item.paragraph);
      if (paragraph === null || typeof item.text !== 'string') continue;
      plan.changes.push({ paragraph, text: item.text });
    }
    for (const item of Array.isArray(data.addParagraphs) ? data.addParagraphs : []) {
      const after = toIndex(item && item.after);
      if (after === null || typeof item.text !== 'string' || !item.text.trim()) continue;
      plan.addParagraphs.push({ after, text: item.text });
    }
    for (const line of Array.isArray(data.append) ? data.append : []) {
      if (typeof line === 'string' && line.trim()) plan.append.push(line);
    }
    if (plan.changes.length + plan.addParagraphs.length + plan.append.length === 0) {
      throw new AiError('ai_failed', 'The AI did not suggest any change to the document. Try again, or write the instruction in another way.');
    }
  } else if (kind === 'xlsx') {
    for (const item of Array.isArray(data.changes) ? data.changes : []) {
      if (!item || typeof item !== 'object') continue;
      const cell = String(item.cell || '').trim();
      if (!cell) continue;
      const change = { sheet: typeof item.sheet === 'string' ? item.sheet.trim() : '', cell };
      if (typeof item.formula === 'string' && item.formula.trim()) change.formula = item.formula.trim();
      else if (item.value !== undefined && item.value !== null) change.value = item.value;
      else continue;
      plan.changes.push(change);
    }
    for (const item of Array.isArray(data.addRows) ? data.addRows : []) {
      if (!item || typeof item !== 'object') continue;
      const rows = Array.isArray(item.rows) ? item.rows : Array.isArray(item.row) ? [item.row] : [];
      const cleanRows = rows.filter((row) => Array.isArray(row) || typeof row === 'string' || typeof row === 'number').map((row) => (Array.isArray(row) ? row : [row]));
      if (cleanRows.length === 0) continue;
      plan.addRows.push({ sheet: typeof item.sheet === 'string' ? item.sheet.trim() : '', rows: cleanRows });
    }
    if (plan.changes.length + plan.addRows.length === 0) {
      throw new AiError('ai_failed', 'The AI did not suggest any change to the workbook. Try again, or write the instruction in another way.');
    }
  } else if (kind === 'pptx') {
    for (const item of Array.isArray(data.changes) ? data.changes : []) {
      const slide = toIndex(item && item.slide, 1);
      const paragraph = toIndex(item && item.paragraph, 0);
      if (slide === null || paragraph === null || typeof item.text !== 'string') continue;
      plan.changes.push({ slide, paragraph, text: item.text });
    }
    for (const item of Array.isArray(data.addSlides) ? data.addSlides : []) {
      if (!item || typeof item !== 'object') continue;
      const title = typeof item.title === 'string' ? item.title.trim() : '';
      const bullets = (Array.isArray(item.bullets) ? item.bullets : []).filter((line) => typeof line === 'string' && line.trim()).map((line) => line.trim());
      if (!title && bullets.length === 0) continue;
      plan.addSlides.push({ title: title || 'New slide', bullets });
    }
    if (plan.changes.length + plan.addSlides.length === 0) {
      throw new AiError('ai_failed', 'The AI did not suggest any change to the presentation. Try again, or write the instruction in another way.');
    }
  } else {
    throw new AiError('unsupported_file', 'Only Word, Excel and PowerPoint files can be edited.');
  }
  return plan;
}

/** Count what a plan will change, for the summary line. */
function describePlan(plan) {
  const parts = [];
  if (plan.changes && plan.changes.length) parts.push(`${plan.changes.length} ${plan.changes.length === 1 ? 'change' : 'changes'}`);
  if (plan.addParagraphs && plan.addParagraphs.length) parts.push(`${plan.addParagraphs.length} new ${plan.addParagraphs.length === 1 ? 'paragraph' : 'paragraphs'}`);
  if (plan.append && plan.append.length) parts.push(`${plan.append.length} new ${plan.append.length === 1 ? 'line' : 'lines'} at the end`);
  if (plan.addRows && plan.addRows.length) parts.push(`${plan.addRows.length} new ${plan.addRows.length === 1 ? 'row group' : 'row groups'}`);
  if (plan.addSlides && plan.addSlides.length) parts.push(`${plan.addSlides.length} new ${plan.addSlides.length === 1 ? 'slide' : 'slides'}`);
  return parts.join(', ') || 'no changes';
}

const DRAFT_SYSTEM =
  'You write the content of a new Word, Excel or PowerPoint file for a colleague. ' +
  'Write only the content as plain text, with no comments and no Markdown code fences. Use simple English and short lines.';

/** Prompt for making the content of a new Office file from an instruction. */
function buildDraftPrompt({ type, title = '', instruction }) {
  const kind = String(type || '').toLowerCase();
  const lines = [];
  lines.push(`Make the content for a new ${kind === 'docx' ? 'Word document' : kind === 'xlsx' ? 'Excel spreadsheet' : 'PowerPoint presentation'}${title ? ` called "${title}"` : ''}.`);
  lines.push(`What it should contain: ${String(instruction || '').trim()}`);
  lines.push('');
  if (kind === 'docx') {
    lines.push('Answer with the document text only. Start a heading with "# " or "## ". Start a bullet with "- ". Write one paragraph per line, or one line per paragraph.');
  } else if (kind === 'xlsx') {
    lines.push('Answer with the table only: one row per line, cells separated by commas (or tabs). Put the column titles in the first row. Write numbers as plain numbers, for example 4200 or 18%. Use a formula like =SUM(B2:B4) when it helps. Do not add any other text.');
  } else {
    lines.push('Answer with the slides only. Start each slide with "# Slide title" on its own line. Put each bullet on its own line starting with "- ". Do not add any other text.');
  }
  return lines.join('\n');
}

module.exports = { OFFICE_SYSTEM, DRAFT_SYSTEM, buildOfficePrompt, buildDraftPrompt, parseOfficePlan, extractJson, describePlan, docxPromptText, clip };
