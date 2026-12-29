'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { simpleParser } = require('mailparser');
const files = require('../src/main/files');
const { readDocx, writeDocx, buildDocxBuffer } = require('../src/main/files/docx');
const { readPdf } = require('../src/main/files/pdf');
const { parseEmlBuffer, buildReplyEml } = require('../src/main/files/eml');
const { readTextFile, writeTextFile } = require('../src/main/files/text');

let tmpDir;

test.before(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'desk-assistant-test-'));
});

test.after(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

function buildSimplePdf(text) {
  const content = text ? `BT /F1 18 Tf 72 720 Td (${text}) Tj ET` : '';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

const SAMPLE_EML = [
  'From: Anna Berg <anna@example.se>',
  'To: Rob <rob@example.se>',
  'Subject: Server upgrade on Friday',
  'Date: Mon, 01 Jun 2026 09:00:00 +0000',
  'Message-ID: <abc123@example.se>',
  'MIME-Version: 1.0',
  'Content-Type: text/plain; charset=utf-8',
  '',
  'Hello Rob,',
  'Can we upgrade the server on Friday evening?',
  'Best regards,',
  'Anna',
  '',
].join('\r\n');

test('docx: write then read back text', async () => {
  const file = path.join(tmpDir, 'sample.docx');
  const input = '# Title of the plan\n\nThis is the first paragraph.\n\n- First bullet\n- Second bullet\n\nLast line.';
  await writeDocx(file, input);
  const text = await readDocx(file);
  assert.match(text, /Title of the plan/);
  assert.match(text, /This is the first paragraph\./);
  assert.match(text, /First bullet/);
  assert.match(text, /Last line\./);
});

test('docx: readDocument returns text and kind', async () => {
  const file = path.join(tmpDir, 'doc.docx');
  await fs.writeFile(file, await buildDocxBuffer('Hello from Word.'));
  const doc = await files.readDocument(file);
  assert.equal(doc.kind, 'docx');
  assert.equal(doc.name, 'doc.docx');
  assert.match(doc.text, /Hello from Word\./);
  assert.equal(doc.warning, '');
});

test('text and markdown: write and read, handles BOM', async () => {
  const file = path.join(tmpDir, 'note.md');
  await writeTextFile(file, '# Note\n\nSome text.');
  assert.equal(await readTextFile(file), '# Note\n\nSome text.');
  await fs.writeFile(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('With BOM', 'utf8')]));
  assert.equal(await readTextFile(file), 'With BOM');
  const doc = await files.readDocument(file);
  assert.equal(doc.kind, 'md');
  assert.equal(doc.text, 'With BOM');
});

test('pdf: extracts text from a PDF with a text layer', async () => {
  const file = path.join(tmpDir, 'text.pdf');
  await fs.writeFile(file, buildSimplePdf('Hello PDF World'));
  const pdf = await readPdf(file);
  assert.equal(pdf.pageCount, 1);
  assert.match(pdf.text, /Hello PDF World/);
  const doc = await files.readDocument(file);
  assert.equal(doc.kind, 'pdf');
  assert.match(doc.text, /Hello PDF World/);
  assert.equal(doc.warning, '');
});

test('pdf: empty text layer gives empty text and a clear warning', async () => {
  const file = path.join(tmpDir, 'empty.pdf');
  await fs.writeFile(file, buildSimplePdf(''));
  const doc = await files.readDocument(file);
  assert.equal(doc.text, '');
  assert.match(doc.warning, /No text could be extracted from this PDF/);
});

test('eml: reads headers and body', async () => {
  const parsed = await parseEmlBuffer(Buffer.from(SAMPLE_EML, 'utf8'));
  assert.match(parsed.headers.from, /anna@example\.se/);
  assert.match(parsed.headers.to, /rob@example\.se/);
  assert.equal(parsed.headers.subject, 'Server upgrade on Friday');
  assert.equal(parsed.headers.messageId, '<abc123@example.se>');
  assert.match(parsed.body, /upgrade the server on Friday evening/);
  assert.match(parsed.text, /^From: .*anna@example\.se/m);
  assert.match(parsed.text, /^Subject: Server upgrade on Friday/m);
});

test('eml: reply draft is a valid .eml that quotes the original', async () => {
  const file = path.join(tmpDir, 'mail.eml');
  await fs.writeFile(file, SAMPLE_EML, 'utf8');
  const doc = await files.readDocument(file);
  assert.equal(doc.kind, 'eml');

  const out = path.join(tmpDir, 'reply.eml');
  const replyText = 'Hello Anna,\n\nFriday evening works for me. Let us start at 18:00.\n\nRob';
  await files.writeDocument(out, {
    format: 'eml',
    text: replyText,
    original: { headers: doc.headers, body: doc.body },
  });

  const saved = await fs.readFile(out, 'utf8');
  const parsed = await simpleParser(saved);
  assert.equal(parsed.subject, 'Re: Server upgrade on Friday');
  assert.match(parsed.from.text, /rob@example\.se/);
  assert.match(parsed.to.text, /anna@example\.se/);
  assert.equal(parsed.inReplyTo, '<abc123@example.se>');
  assert.match(parsed.references, /abc123@example\.se/);
  assert.match(parsed.text, /Friday evening works for me/);
  assert.match(parsed.text, /Original message/);
  assert.match(parsed.text, /> Can we upgrade the server on Friday evening\?/);
});

test('eml: reply builder keeps an existing Re: prefix and encodes non-ASCII headers', async () => {
  const eml = buildReplyEml({
    original: {
      headers: { from: 'Anna <anna@example.se>', to: 'Rob <rob@example.se>', subject: 'Re: Möte på fredag', messageId: '<x@example.se>', references: [] },
      body: 'Hej',
    },
    replyText: 'Hej Anna, det passar bra.',
    now: new Date('2026-06-02T10:00:00Z'),
  });
  const parsed = await simpleParser(eml);
  assert.equal(parsed.subject, 'Re: Möte på fredag');
  assert.match(parsed.text, /Hej Anna, det passar bra\./);
  assert.equal(parsed.date.toISOString(), '2026-06-02T10:00:00.000Z');
});

test('writeDocument: txt, md and docx outputs', async () => {
  const txt = path.join(tmpDir, 'out', 'result.txt');
  await files.writeDocument(txt, { format: 'txt', text: 'Plain result' });
  assert.equal(await fs.readFile(txt, 'utf8'), 'Plain result');

  const md = path.join(tmpDir, 'out', 'result.md');
  await files.writeDocument(md, { format: 'md', text: '# Heading\n- item' });
  assert.match(await fs.readFile(md, 'utf8'), /# Heading/);

  const docx = path.join(tmpDir, 'out', 'result.docx');
  await files.writeDocument(docx, { format: 'docx', text: '# Summary\n- Point one' });
  const text = await readDocx(docx);
  assert.match(text, /Summary/);
  assert.match(text, /Point one/);
});

test('readDocument: clear errors for unsupported type, missing file and big file', async () => {
  await assert.rejects(files.readDocument(path.join(tmpDir, 'picture.png')), (err) => {
    assert.equal(err.code, 'unsupported_file');
    assert.match(err.message, /not supported/);
    return true;
  });

  await assert.rejects(files.readDocument(path.join(tmpDir, 'missing.docx')), (err) => {
    assert.equal(err.code, 'file_not_found');
    assert.match(err.message, /could not be opened/);
    return true;
  });

  const big = path.join(tmpDir, 'big.txt');
  const handle = await fs.open(big, 'w');
  await handle.truncate(files.MAX_DOCUMENT_BYTES + 1024);
  await handle.close();
  await assert.rejects(files.readDocument(big), (err) => {
    assert.equal(err.code, 'file_too_big');
    assert.match(err.message, /too big/);
    return true;
  });
});

test('images: readImage, saveImageBytes never overwrites, readAttachment by type', async () => {
  const pngBase64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).toString('base64');
  const src = path.join(tmpDir, 'photo.png');
  await fs.writeFile(src, Buffer.from(pngBase64, 'base64'));
  const image = await files.readImage(src);
  assert.equal(image.mimeType, 'image/png');
  assert.equal(image.data, pngBase64);

  const attachment = await files.readAttachment(src);
  assert.equal(attachment.type, 'image');
  assert.equal(attachment.mimeType, 'image/png');

  const emlPath = path.join(tmpDir, 'mail.eml');
  await fs.writeFile(emlPath, SAMPLE_EML, 'utf8');
  const docAttachment = await files.readAttachment(emlPath);
  assert.equal(docAttachment.type, 'document');
  assert.match(docAttachment.text, /Server upgrade on Friday/);

  const outDir = path.join(tmpDir, 'images');
  const first = await files.saveImageBytes({ dir: outDir, baseName: 'image-test', data: pngBase64, mimeType: 'image/png' });
  const second = await files.saveImageBytes({ dir: outDir, baseName: 'image-test', data: pngBase64, mimeType: 'image/png' });
  assert.notEqual(first.path, second.path);
  assert.match(path.basename(first.path), /^image-test\.png$/);
  assert.match(path.basename(second.path), /^image-test-2\.png$/);
  assert.deepEqual(await fs.readFile(first.path), Buffer.from(pngBase64, 'base64'));

  await assert.rejects(files.readImage(path.join(tmpDir, 'photo.bmp')), (err) => err.code === 'unsupported_file');
  await assert.rejects(
    files.readAttachment(path.join(tmpDir, 'sheet.xlsx')),
    (err) => err.code === 'unsupported_file' && /Supported types/.test(err.message)
  );
});
