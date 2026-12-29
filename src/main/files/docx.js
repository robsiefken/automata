'use strict';

// Word documents (.docx). Read with mammoth, write with docx. No Office needed.

const fs = require('node:fs/promises');
const mammoth = require('mammoth');
const { Document, Packer, Paragraph, TextRun, HeadingLevel } = require('docx');

/** Read all text from a .docx buffer. */
async function readDocxBuffer(buffer) {
  const result = await mammoth.extractRawText({ buffer });
  return String(result.value || '').replace(/\r\n/g, '\n').trim();
}

async function readDocx(filePath) {
  const buffer = await fs.readFile(filePath);
  return readDocxBuffer(buffer);
}

/**
 * Turn simple Markdown lines into Word paragraphs.
 * Supports "# " to "### " headings and "- " / "* " bullets. Other lines stay plain text.
 */
function textToParagraphs(text) {
  const lines = String(text == null ? '' : text).replace(/\r\n/g, '\n').split('\n');
  const paragraphs = [];
  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+$/, '');
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    if (heading) {
      const level = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3][heading[1].length - 1];
      paragraphs.push(new Paragraph({ heading: level, children: [new TextRun(heading[2])] }));
      continue;
    }
    const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
    if (bullet) {
      paragraphs.push(new Paragraph({ bullet: { level: 0 }, children: [new TextRun(bullet[1])] }));
      continue;
    }
    if (line.trim() === '') {
      paragraphs.push(new Paragraph({ children: [] }));
      continue;
    }
    paragraphs.push(new Paragraph({ children: [new TextRun(line)] }));
  }
  if (paragraphs.length === 0) paragraphs.push(new Paragraph({ children: [] }));
  return paragraphs;
}

/** Build a .docx buffer from plain text. */
async function buildDocxBuffer(text) {
  const doc = new Document({
    sections: [{ properties: {}, children: textToParagraphs(text) }],
  });
  return Packer.toBuffer(doc);
}

async function writeDocx(filePath, text) {
  const buffer = await buildDocxBuffer(text);
  await fs.writeFile(filePath, buffer);
}

module.exports = { readDocx, readDocxBuffer, writeDocx, buildDocxBuffer, textToParagraphs };
