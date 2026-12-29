'use strict';

// PDF text extraction with pdf.js. If a PDF has no text layer (for example a
// scan), the result is an empty string and the caller shows a clear message.

const fs = require('node:fs/promises');

let pdfjsPromise = null;

function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import('pdfjs-dist/legacy/build/pdf.mjs');
  }
  return pdfjsPromise;
}

async function readPdf(filePath) {
  const pdfjs = await loadPdfjs();
  const data = new Uint8Array(await fs.readFile(filePath));
  const loadingTask = pdfjs.getDocument({
    data,
    useSystemFonts: true,
    useWorkerFetch: false,
    isEvalSupported: false,
    disableFontFace: true,
    verbosity: 0,
  });
  const doc = await loadingTask.promise;
  const pageCount = doc.numPages;
  const pages = [];
  try {
    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
      const page = await doc.getPage(pageNumber);
      const content = await page.getTextContent();
      let text = '';
      for (const item of content.items) {
        if (typeof item.str !== 'string') continue;
        text += item.str;
        if (item.hasEOL) text += '\n';
      }
      pages.push(text.replace(/[ \t]+\n/g, '\n').trim());
    }
  } finally {
    await Promise.resolve(loadingTask.destroy()).catch(() => {});
  }
  return { text: pages.join('\n\n').trim(), pageCount };
}

module.exports = { readPdf };
