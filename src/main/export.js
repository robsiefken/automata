'use strict';

// Guide export: HTML (one self-contained file), Markdown with an images folder,
// Word (.docx) with screenshots, and PDF through Electron's print to PDF.

const fs = require('node:fs/promises');
const path = require('node:path');
const { Document, Packer, Paragraph, TextRun, HeadingLevel, ImageRun } = require('docx');

const EXPORT_FORMATS = {
  html: { ext: 'html', label: 'HTML web page' },
  markdown: { ext: 'md', label: 'Markdown' },
  pdf: { ext: 'pdf', label: 'PDF' },
  docx: { ext: 'docx', label: 'Word document' },
};

function escapeHtml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function mimeFor(file) {
  const ext = path.extname(String(file || '')).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return 'image/png';
}

function docxImageType(file) {
  const ext = path.extname(String(file || '')).toLowerCase();
  if (ext === '.png') return 'png';
  if (ext === '.jpg' || ext === '.jpeg') return 'jpg';
  if (ext === '.gif') return 'gif';
  if (ext === '.bmp') return 'bmp';
  return '';
}

/** Split text into non-empty lines. */
function linesOf(text) {
  return String(text === null || text === undefined ? '' : text)
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

/** Size of a PNG or JPEG image in pixels. Returns { width, height } or null. */
function imageSize(buffer) {
  if (!buffer || buffer.length < 24) return null;
  // PNG: width and height are big-endian 32-bit values at offsets 16 and 20.
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }
  // JPEG: look for a start-of-frame marker.
  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buffer.length) {
      if (buffer[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = buffer[offset + 1];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) };
      }
      const length = buffer.readUInt16BE(offset + 2);
      if (length < 2) break;
      offset += 2 + length;
    }
  }
  return null;
}

/** Build the full HTML document for a guide. images: Map(file -> Buffer). */
function buildGuideHtml(guide, images) {
  const title = escapeHtml(guide.title || 'Guide');
  const introLines = linesOf(guide.intro);
  const intro = introLines.length ? `<p class="intro">${introLines.map(escapeHtml).join('<br>')}</p>` : '';
  const steps = (guide.steps || [])
    .map((step, index) => {
      const buffer = step.image && images ? images.get(step.image) : null;
      const figure = buffer
        ? `<figure><img src="data:${mimeFor(step.image)};base64,${buffer.toString('base64')}" alt="${escapeHtml(step.title || `Step ${index + 1}`)}"></figure>`
        : '';
      const text = linesOf(step.instruction)
        .map((line) => `<p>${escapeHtml(line)}</p>`)
        .join('\n');
      return [
        '<section class="step">',
        `<h2><span class="num">${index + 1}</span>${escapeHtml(step.title || `Step ${index + 1}`)}</h2>`,
        figure,
        `<div class="text">${text}</div>`,
        '</section>',
      ].join('\n');
    })
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; padding: 32px 20px 48px; font-family: "Segoe UI", Arial, Helvetica, sans-serif; font-size: 16px; line-height: 1.55; color: #1c2430; background: #f4f6f9; }
  main { max-width: 860px; margin: 0 auto; background: #ffffff; border: 1px solid #d9dee6; border-radius: 12px; padding: 36px 40px 44px; }
  h1 { font-size: 30px; line-height: 1.2; margin: 0 0 12px; }
  .intro { font-size: 17px; color: #3a4656; margin: 0 0 8px; }
  .step { margin-top: 34px; padding-top: 26px; border-top: 1px solid #e3e8ef; }
  .step h2 { font-size: 20px; line-height: 1.3; margin: 0 0 12px; display: flex; align-items: baseline; gap: 10px; }
  .num { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 30px; width: 30px; height: 30px; border-radius: 50%; background: #1a5fb4; color: #ffffff; font-size: 15px; font-weight: 600; }
  figure { margin: 0 0 12px; }
  figure img { display: block; max-width: 100%; height: auto; border: 1px solid #c3ccd8; border-radius: 8px; }
  .text p { margin: 0 0 8px; }
  @media print {
    body { background: #ffffff; padding: 0; }
    main { border: 0; padding: 0; max-width: none; }
    .step { break-inside: avoid-page; }
    figure img { max-width: 100%; max-height: 190mm; width: auto; }
  }
</style>
</head>
<body>
<main>
<h1>${title}</h1>
${intro}
${steps}
</main>
</body>
</html>
`;
}

/** Markdown text. Images are expected in imageDirName next to the .md file. */
function buildMarkdown(guide, imageDirName) {
  const out = [];
  out.push(`# ${guide.title || 'Guide'}`, '');
  const introLines = linesOf(guide.intro);
  if (introLines.length) {
    out.push(...introLines, '');
  }
  (guide.steps || []).forEach((step, index) => {
    out.push(`## ${index + 1}. ${step.title || `Step ${index + 1}`}`, '');
    if (step.image) out.push(`![${step.title || `Step ${index + 1}`}](${imageDirName}/${step.image})`, '');
    const text = linesOf(step.instruction);
    if (text.length) out.push(...text, '');
  });
  return `${out.join('\n').trim()}\n`;
}

async function exportHtml(guide, images, targetPath) {
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  await fs.writeFile(targetPath, buildGuideHtml(guide, images), 'utf8');
  return { path: targetPath };
}

async function exportMarkdown(guide, images, targetPath) {
  const dir = path.dirname(targetPath);
  const base = path.basename(targetPath, path.extname(targetPath)) || 'guide';
  const imageDirName = `${base}-images`;
  const imageDir = path.join(dir, imageDirName);
  await fs.mkdir(imageDir, { recursive: true });
  for (const step of guide.steps || []) {
    if (!step.image) continue;
    const buffer = images.get(step.image);
    if (buffer) await fs.writeFile(path.join(imageDir, step.image), buffer);
  }
  await fs.writeFile(targetPath, buildMarkdown(guide, imageDirName), 'utf8');
  return { path: targetPath, imagesDir: imageDir };
}

/** Build a .docx buffer with the steps and their screenshots. */
async function buildDocxBuffer(guide, images) {
  const children = [];
  children.push(new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun(guide.title || 'Guide')] }));
  for (const line of linesOf(guide.intro)) {
    children.push(new Paragraph({ children: [new TextRun(line)] }));
  }
  (guide.steps || []).forEach((step, index) => {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_2,
        spacing: { before: 300, after: 120 },
        children: [new TextRun(`${index + 1}. ${step.title || `Step ${index + 1}`}`)],
      })
    );
    const buffer = step.image && images ? images.get(step.image) : null;
    const type = docxImageType(step.image);
    if (buffer && type) {
      const size = imageSize(buffer) || { width: 640, height: 360 };
      const width = Math.min(600, size.width || 600);
      const height = Math.max(1, Math.round(width * ((size.height || 360) / (size.width || 640))));
      children.push(new Paragraph({ children: [new ImageRun({ data: buffer, transformation: { width, height }, type })] }));
    }
    for (const line of linesOf(step.instruction)) {
      children.push(new Paragraph({ spacing: { before: 60 }, children: [new TextRun(line)] }));
    }
  });
  if (children.length === 0) children.push(new Paragraph({ children: [] }));
  const doc = new Document({ sections: [{ properties: {}, children }] });
  return Packer.toBuffer(doc);
}

async function exportDocx(guide, images, targetPath) {
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  const buffer = await buildDocxBuffer(guide, images);
  await fs.writeFile(targetPath, buffer);
  return { path: targetPath };
}

/** Print the guide to PDF with a hidden Electron window. tempDir holds the temporary HTML file. */
async function exportPdf(guide, images, targetPath, { tempDir } = {}) {
  const { BrowserWindow } = require('electron');
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  const baseDir = tempDir || path.dirname(targetPath);
  await fs.mkdir(baseDir, { recursive: true });
  const tempHtml = path.join(baseDir, `export-${Date.now()}-${Math.floor(Math.random() * 1000)}.html`);
  await fs.writeFile(tempHtml, buildGuideHtml(guide, images), 'utf8');
  const win = new BrowserWindow({
    show: false,
    width: 900,
    height: 1200,
    webPreferences: { sandbox: true, javascript: false, contextIsolation: true },
  });
  try {
    await win.loadFile(tempHtml);
    const data = await win.webContents.printToPDF({ printBackground: true, pageSize: 'A4' });
    await fs.writeFile(targetPath, data);
  } finally {
    try {
      win.destroy();
    } catch {
      // Ignore.
    }
    await fs.rm(tempHtml, { force: true }).catch(() => {});
  }
  return { path: targetPath };
}

/** Export a guide in the given format. images: Map(file -> Buffer). */
async function exportGuide({ format, guide, images, targetPath, tempDir }) {
  if (format === 'html') return exportHtml(guide, images, targetPath);
  if (format === 'markdown') return exportMarkdown(guide, images, targetPath);
  if (format === 'docx') return exportDocx(guide, images, targetPath);
  if (format === 'pdf') return exportPdf(guide, images, targetPath, { tempDir });
  throw new Error(`Unknown export format: ${format}`);
}

module.exports = {
  EXPORT_FORMATS,
  escapeHtml,
  mimeFor,
  linesOf,
  imageSize,
  buildGuideHtml,
  buildMarkdown,
  buildDocxBuffer,
  exportGuide,
  exportHtml,
  exportMarkdown,
  exportDocx,
  exportPdf,
};
