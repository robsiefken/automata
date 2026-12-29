'use strict';

// Plain text and Markdown files.

const fs = require('node:fs/promises');

/** Read a text file as UTF-8. Handles UTF-8 and UTF-16 BOMs. */
async function readTextFile(filePath) {
  const buffer = await fs.readFile(filePath);
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.slice(2).toString('utf16le');
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.from(buffer.slice(2));
    swapped.swap16();
    return swapped.toString('utf16le');
  }
  let text = buffer.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return text;
}

/** Write text as UTF-8. */
async function writeTextFile(filePath, text) {
  await fs.writeFile(filePath, String(text == null ? '' : text), 'utf8');
}

module.exports = { readTextFile, writeTextFile };
