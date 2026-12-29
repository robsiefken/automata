'use strict';

// Word (.docx) reading and text editing without Office.
// Read: paragraphs (with heading info) and tables.
// Edit: change the text of paragraphs and add new paragraphs. The rest of the
// document (styles, images, headers) is kept, because only word/document.xml is touched.

const fs = require('node:fs/promises');
const JSZip = require('jszip');
const { AiError } = require('../providers/errors');

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function escapeXml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function decodeXml(value) {
  return String(value || '')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(Number(num)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** All top-level <w:p> paragraphs with their position in the XML. */
function findParagraphs(xml) {
  const list = [];
  const re = /<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g;
  let match;
  while ((match = re.exec(xml)) !== null) {
    list.push({ start: match.index, end: match.index + match[0].length, xml: match[0] });
  }
  return list;
}

function paragraphText(xml) {
  const parts = [];
  const re = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g;
  let match;
  while ((match = re.exec(xml)) !== null) parts.push(decodeXml(match[1]));
  return parts.join('');
}

function paragraphStyle(xml) {
  const style = /<w:pStyle\b[^>]*w:val="([^"]+)"/.exec(xml);
  const name = style ? style[1] : '';
  const heading = /^Heading(\d)$/i.exec(name) || /^heading\s*(\d)$/i.exec(name);
  if (heading) return { style: name, heading: true, level: Number(heading[1]) };
  if (/^Title$/i.test(name)) return { style: name, heading: true, level: 0 };
  const outline = /<w:outlineLvl\b[^>]*w:val="(\d)"/.exec(xml);
  if (outline) return { style: name, heading: true, level: Number(outline[1]) + 1 };
  return { style: name, heading: false, level: 0 };
}

/** Table ranges [start, end) in the XML, so paragraphs can be marked as inside a table. */
function findTables(xml) {
  const tables = [];
  const re = /<w:tbl(?:\s[^>]*)?>[\s\S]*?<\/w:tbl>/g;
  let match;
  while ((match = re.exec(xml)) !== null) {
    const rows = [];
    const rowRe = /<w:tr(?:\s[^>]*)?>[\s\S]*?<\/w:tr>/g;
    let row;
    while ((row = rowRe.exec(match[0])) !== null) {
      const cells = [];
      const cellRe = /<w:tc(?:\s[^>]*)?>[\s\S]*?<\/w:tc>/g;
      let cell;
      while ((cell = cellRe.exec(row[0])) !== null) {
        const texts = [];
        const pRe = /<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g;
        let p;
        while ((p = pRe.exec(cell[0])) !== null) texts.push(paragraphText(p[0]));
        cells.push(texts.join('\n').trim());
      }
      rows.push(cells);
    }
    tables.push({ start: match.index, end: match.index + match[0].length, rows });
  }
  return tables;
}

/** Parse word/document.xml into paragraphs and tables. */
function parseDocumentXml(xml) {
  const tables = findTables(xml);
  const paragraphs = findParagraphs(xml).map((span, index) => {
    const text = paragraphText(span.xml);
    const info = paragraphStyle(span.xml);
    const inTable = tables.some((table) => span.start >= table.start && span.end <= table.end);
    return { index, text, style: info.style, heading: info.heading, level: info.level, inTable };
  });
  const tableRows = tables.map((table) => table.rows);
  const text = paragraphs.map((p) => p.text).filter((line) => line.trim() !== '').join('\n');
  return { paragraphs, tables: tableRows, text };
}

/** Build a simple new paragraph XML. */
function newParagraphXml(text) {
  return `<w:p><w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`;
}

/** Put new text into the paragraph XML. Keeps the paragraph formatting (style, numbering). */
function replaceParagraphText(paragraphXml, text) {
  const clean = String(text === null || text === undefined ? '' : text).replace(/\r\n/g, '\n').replace(/\n/g, ' ');
  let replaced = false;
  let out = paragraphXml.replace(/<w:t(\s[^>]*)?>[\s\S]*?<\/w:t>/g, (full, attrs) => {
    if (!replaced) {
      replaced = true;
      const extra = /xml:space=/.test(attrs || '') ? attrs : `${attrs || ''} xml:space="preserve"`;
      return `<w:t${extra}>${escapeXml(clean)}</w:t>`;
    }
    return '<w:t></w:t>';
  });
  if (!replaced) {
    // Paragraph had no text run yet: add one before the closing tag.
    const run = `<w:r><w:t xml:space="preserve">${escapeXml(clean)}</w:t></w:r>`;
    out = out.replace(/<\/w:p>$/, `${run}</w:p>`);
  }
  return out;
}

/**
 * Apply an edit plan to word/document.xml.
 * plan: { changes: [{ paragraph, text }], addParagraphs: [{ after, text }], append: [text] }
 * Returns { xml, applied, warnings }.
 */
function applyDocxPlanToXml(xml, plan = {}) {
  const spans = findParagraphs(xml);
  const applied = [];
  const warnings = [];
  const edits = [];

  for (const change of Array.isArray(plan.changes) ? plan.changes : []) {
    const index = Number(change && change.paragraph);
    if (!Number.isInteger(index) || index < 0 || index >= spans.length) {
      warnings.push(`Paragraph ${change && change.paragraph} does not exist and was skipped.`);
      continue;
    }
    if (typeof change.text !== 'string') {
      warnings.push(`The change for paragraph ${index} had no text and was skipped.`);
      continue;
    }
    edits.push({ start: spans[index].start, end: spans[index].end, kind: 'change', index, text: change.text });
  }
  for (const add of Array.isArray(plan.addParagraphs) ? plan.addParagraphs : []) {
    const after = Number(add && add.after);
    if (!Number.isInteger(after) || after < 0 || after >= spans.length) {
      warnings.push(`Paragraph ${add && add.after} does not exist, so a new paragraph could not be placed after it.`);
      continue;
    }
    if (typeof add.text !== 'string' || !add.text.trim()) continue;
    edits.push({ start: spans[after].end, end: spans[after].end, kind: 'insert', index: after, text: add.text, order: 1 });
  }
  const appended = (Array.isArray(plan.append) ? plan.append : []).filter((line) => typeof line === 'string' && line.trim());

  // Apply from the end so earlier offsets stay valid. Inserted paragraphs go after changed ones at the same index.
  edits.sort((a, b) => b.start - a.start || (b.kind === 'change' ? 1 : 0) - (a.kind === 'change' ? 1 : 0) || b.end - a.end);
  for (const edit of edits) {
    if (edit.kind === 'change') {
      const original = spans[edit.index];
      const replaced = replaceParagraphText(original.xml, edit.text);
      xml = `${xml.slice(0, edit.start)}${replaced}${xml.slice(edit.end)}`;
      applied.push({ kind: 'change', paragraph: edit.index, text: edit.text });
    } else {
      xml = `${xml.slice(0, edit.start)}${newParagraphXml(edit.text)}${xml.slice(edit.start)}`;
      applied.push({ kind: 'add', after: edit.index, text: edit.text });
    }
  }
  if (appended.length > 0) {
    const block = appended.map((line) => newParagraphXml(line)).join('');
    const sectPr = xml.lastIndexOf('<w:sectPr');
    if (sectPr > 0) xml = `${xml.slice(0, sectPr)}${block}${xml.slice(sectPr)}`;
    else if (xml.includes('</w:body>')) xml = xml.replace('</w:body>', `${block}</w:body>`);
    else xml = xml.replace('</w:document>', `${block}</w:document>`);
    for (const line of appended) applied.push({ kind: 'append', text: line });
  }
  return { xml, applied, warnings };
}

async function loadDocxXml(filePath) {
  let buffer;
  try {
    buffer = await fs.readFile(filePath);
  } catch (err) {
    throw new AiError('file_not_found', `The Word file could not be opened. It may be locked by Word, or moved or deleted. (${err.code || 'read error'})`);
  }
  let zip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new AiError('damaged_file', 'The Word file is damaged or is not a real .docx file. Open it in Word and save it again.');
  }
  const part = zip.file('word/document.xml');
  if (!part) {
    throw new AiError('damaged_file', 'The Word file is damaged or is not a real .docx file. Open it in Word and save it again.');
  }
  return { zip, xml: await part.async('string') };
}

/** Read a .docx file and return paragraphs, tables and plain text. */
async function readDocxOffice(filePath) {
  const { xml } = await loadDocxXml(filePath);
  return parseDocumentXml(xml);
}

/**
 * Edit a .docx file with a plan and return the new file buffer.
 * Returns { buffer, applied, warnings }.
 */
async function buildEditedDocx(filePath, plan) {
  const { zip, xml } = await loadDocxXml(filePath);
  const result = applyDocxPlanToXml(xml, plan);
  zip.file('word/document.xml', result.xml);
  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  return { buffer, applied: result.applied, warnings: result.warnings };
}

module.exports = {
  readDocxOffice,
  buildEditedDocx,
  parseDocumentXml,
  applyDocxPlanToXml,
  replaceParagraphText,
  findParagraphs,
  paragraphText,
  escapeXml,
  decodeXml,
  W_NS,
};
