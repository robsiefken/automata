'use strict';

// PowerPoint (.pptx) reading and editing. A .pptx file is a ZIP with XML parts.
// Read: slide text and speaker notes. Edit: change text on slides and add new
// slides. New presentations are made with PptxGenJS.

const fs = require('node:fs/promises');
const path = require('node:path');
const JSZip = require('jszip');
const { AiError } = require('../providers/errors');
const { escapeXml, decodeXml } = require('./docxOffice');

const REL_SLIDE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide';
const REL_LAYOUT = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout';
const REL_NOTES = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide';
const CT_SLIDE = 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml';

function damaged() {
  return new AiError('damaged_file', 'The PowerPoint file is damaged or is not a real .pptx file. Open it in PowerPoint and save it again.');
}

function slideParagraphs(xml) {
  const list = [];
  const re = /<a:p(?:\s[^>]*)?>[\s\S]*?<\/a:p>/g;
  let match;
  while ((match = re.exec(xml)) !== null) {
    const texts = [];
    const tRe = /<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g;
    let t;
    while ((t = tRe.exec(match[0])) !== null) texts.push(decodeXml(t[1]));
    list.push({ start: match.index, end: match.index + match[0].length, xml: match[0], text: texts.join('') });
  }
  return list;
}

function mapRelationships(xml) {
  const map = new Map();
  const re = /<Relationship\b([^>]*)\/?>/g;
  let match;
  while ((match = re.exec(xml)) !== null) {
    const attrs = match[1];
    const id = /\bId="([^"]+)"/.exec(attrs);
    const target = /\bTarget="([^"]+)"/.exec(attrs);
    const type = /\bType="([^"]+)"/.exec(attrs);
    if (id && target) map.set(id[1], { target: target[1], type: type ? type[1] : '' });
  }
  return map;
}

function resolveTarget(baseDir, target) {
  const clean = String(target || '').replace(/\\/g, '/');
  const joined = clean.startsWith('/') ? clean.slice(1) : path.posix.normalize(path.posix.join(baseDir, clean));
  return joined;
}

/** Find the slide parts in presentation order. */
async function listSlides(zip) {
  const presentation = zip.file('ppt/presentation.xml');
  if (!presentation) throw damaged();
  const presXml = await presentation.async('string');
  const relsFile = zip.file('ppt/_rels/presentation.xml.rels');
  const rels = relsFile ? mapRelationships(await relsFile.async('string')) : new Map();
  const order = [];
  const re = /<p:sldId\b[^>]*>/g;
  let match;
  while ((match = re.exec(presXml)) !== null) {
    const rid = /\br:id="([^"]+)"/.exec(match[0]);
    const id = /\bid="(\d+)"/.exec(match[0]);
    if (!rid) continue;
    const rel = rels.get(rid[1]);
    if (!rel) continue;
    order.push({ id: id ? Number(id[1]) : 0, rId: rid[1], part: resolveTarget('ppt', rel.target) });
  }
  if (order.length === 0) {
    // Fall back to slide files in numeric order when the slide list cannot be read.
    const parts = Object.keys(zip.files)
      .map((name) => /^ppt\/slides\/slide(\d+)\.xml$/.exec(name))
      .filter(Boolean)
      .sort((a, b) => Number(a[1]) - Number(b[1]))
      .map((m) => `ppt/slides/slide${m[1]}.xml`);
    for (const part of parts) order.push({ id: 0, rId: '', part });
  }
  return { presXml, relsXml: relsFile ? await relsFile.async('string') : '', rels, order };
}

async function readNotes(zip, slidePart) {
  const file = path.posix.basename(slidePart);
  const relsPart = `ppt/slides/_rels/${file}.rels`;
  const relsFile = zip.file(relsPart);
  if (!relsFile) return '';
  const rels = mapRelationships(await relsFile.async('string'));
  for (const rel of rels.values()) {
    if (!rel.type.endsWith('/notesSlide')) continue;
    const notesPart = resolveTarget('ppt/slides', rel.target);
    const notesFile = zip.file(notesPart);
    if (!notesFile) continue;
    const xml = await notesFile.async('string');
    return slideParagraphs(xml)
      .map((p) => p.text)
      .filter((line) => line.trim() !== '')
      .join('\n')
      .trim();
  }
  return '';
}

async function loadPptxZip(filePath) {
  let buffer;
  try {
    buffer = await fs.readFile(filePath);
  } catch (err) {
    if (err && (err.code === 'EBUSY' || err.code === 'EPERM' || err.code === 'EACCES')) {
      throw new AiError('file_locked', `The PowerPoint file "${path.basename(filePath)}" is open in PowerPoint or locked. Close it and try again.`);
    }
    throw new AiError('file_not_found', 'The PowerPoint file could not be opened. It may have been moved or deleted.');
  }
  let zip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw damaged();
  }
  if (!zip.file('ppt/presentation.xml')) throw damaged();
  return zip;
}

/** Read a .pptx file: slide text and speaker notes, in slide order. */
async function readPptxOffice(filePath) {
  const zip = await loadPptxZip(filePath);
  const { order } = await listSlides(zip);
  const slides = [];
  for (let i = 0; i < order.length; i += 1) {
    const part = order[i].part;
    const file = zip.file(part);
    if (!file) continue;
    const xml = await file.async('string');
    const paragraphs = slideParagraphs(xml).map((p) => p.text);
    const texts = paragraphs.filter((text) => text.trim() !== '');
    const notes = await readNotes(zip, part);
    slides.push({
      number: slides.length + 1,
      part,
      title: texts[0] || '',
      paragraphs,
      texts,
      notes,
    });
  }
  return { slides };
}

/** A small text summary of the deck for the AI prompt. */
function pptxPromptText(preview) {
  const lines = [];
  for (const slide of preview.slides || []) {
    lines.push(`Slide ${slide.number}${slide.title ? `: ${slide.title}` : ''}`);
    slide.paragraphs.forEach((text, index) => {
      if (text.trim() !== '') lines.push(`  [${index}] ${text.slice(0, 200)}`);
    });
    if (slide.notes) lines.push(`  Speaker notes: ${slide.notes.replace(/\s+/g, ' ').slice(0, 300)}`);
  }
  return lines.join('\n');
}

function txBoxParagraphs(lines, { size, bold = false } = {}) {
  const attrs = `lang="en-US" sz="${size}"${bold ? ' b="1"' : ''}`;
  return lines
    .map((line) => `<a:p><a:r><a:rPr ${attrs} dirty="0"/><a:t>${escapeXml(line)}</a:t></a:r></a:p>`)
    .join('');
}

function textBoxShape(id, name, x, y, cx, cy, paragraphsXml) {
  return (
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${escapeXml(name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>` +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>' +
    `<p:txBody><a:bodyPr wrap="square" lIns="91440" tIns="45720" rIns="91440" bIns="45720"><a:normAutofit/></a:bodyPr><a:lstStyle/>${paragraphsXml}</p:txBody></p:sp>`
  );
}

/** Build the XML of a new 16:9 slide with a title and bullet lines. */
function buildSlideXml({ title = '', bullets = [] } = {}) {
  const titleText = String(title || 'New slide');
  const lines = (Array.isArray(bullets) ? bullets : []).map((line) => String(line)).filter((line) => line.trim() !== '');
  const titleShape = textBoxShape(2, 'Title 1', 457200, 300000, 11277600, 1200000, txBoxParagraphs([titleText], { size: 3200, bold: true }));
  const bodyShape = lines.length
    ? textBoxShape(3, 'Content 2', 457200, 1700000, 11277600, 4500000, txBoxParagraphs(lines, { size: 2000 }))
    : '';
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
    'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
    '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>' +
    titleShape +
    bodyShape +
    '</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>'
  );
}

/** Find the slide layout relationship from the first slide, so new slides have a layout. */
async function findLayoutTarget(zip, order) {
  for (const slide of order) {
    const relsFile = zip.file(`ppt/slides/_rels/${path.posix.basename(slide.part)}.rels`);
    if (!relsFile) continue;
    const rels = mapRelationships(await relsFile.async('string'));
    for (const rel of rels.values()) {
      if (rel.type.endsWith('/slideLayout')) {
        const part = resolveTarget('ppt/slides', rel.target);
        if (zip.file(part)) return { part, targetFromSlides: rel.target };
      }
    }
  }
  const fallback = Object.keys(zip.files).find((name) => /^ppt\/slideLayouts\/slideLayout\d+\.xml$/.test(name));
  if (fallback) return { part: fallback, targetFromSlides: `../slideLayouts/${path.posix.basename(fallback)}` };
  return null;
}

/** Replace the text of one <a:p> paragraph. */
function replaceSlideParagraph(paragraphXml, text) {
  const clean = String(text === null || text === undefined ? '' : text).replace(/\r\n/g, '\n').replace(/\n/g, ' ');
  let replaced = false;
  const out = paragraphXml.replace(/<a:t(?:\s[^>]*)?>[\s\S]*?<\/a:t>/g, () => {
    if (!replaced) {
      replaced = true;
      return `<a:t>${escapeXml(clean)}</a:t>`;
    }
    return '<a:t></a:t>';
  });
  return replaced ? out : '';
}

function maxNumericSuffix(text, re) {
  let max = 0;
  let match;
  const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`;
  const rx = new RegExp(re.source, flags);
  while ((match = rx.exec(text)) !== null) {
    max = Math.max(max, Number(match[1]));
    if (match[0] === '') rx.lastIndex += 1;
  }
  return max;
}

/**
 * Edit a .pptx in memory.
 * plan: { changes: [{ slide, paragraph, text }], addSlides: [{ title, bullets: [..] }] }
 * Returns { buffer, applied, warnings, addedSlides }.
 */
async function applyPptxPlanToZip(zip, plan = {}) {
  const { presXml, relsXml, order } = await listSlides(zip);
  const applied = [];
  const warnings = [];
  let addedSlides = 0;

  // 1. Text changes on existing slides.
  const byNumber = new Map();
  for (let i = 0; i < order.length; i += 1) byNumber.set(i + 1, order[i].part);
  const changedParts = new Set();
  for (const change of Array.isArray(plan.changes) ? plan.changes : []) {
    if (!change || typeof change !== 'object') continue;
    const slideNumber = Number(change.slide);
    const paragraphIndex = Number(change.paragraph);
    const part = byNumber.get(slideNumber);
    if (!part || !Number.isInteger(slideNumber) || slideNumber < 1) {
      warnings.push(`Slide ${change.slide} does not exist.`);
      continue;
    }
    if (typeof change.text !== 'string') {
      warnings.push(`The change on slide ${slideNumber} had no text.`);
      continue;
    }
    const file = zip.file(part);
    if (!file) continue;
    const xml = await file.async('string');
    const paragraphs = slideParagraphs(xml);
    if (!Number.isInteger(paragraphIndex) || paragraphIndex < 0 || paragraphIndex >= paragraphs.length) {
      warnings.push(`Slide ${slideNumber} has no text paragraph number ${change.paragraph}.`);
      continue;
    }
    const target = paragraphs[paragraphIndex];
    const replaced = replaceSlideParagraph(target.xml, change.text);
    if (!replaced) {
      warnings.push(`Slide ${slideNumber}, paragraph ${paragraphIndex} has no text box that can be changed.`);
      continue;
    }
    zip.file(part, `${xml.slice(0, target.start)}${replaced}${xml.slice(target.end)}`);
    changedParts.add(part);
    applied.push({ kind: 'change', slide: slideNumber, paragraph: paragraphIndex, text: change.text });
  }

  // 2. New slides.
  const newSlides = Array.isArray(plan.addSlides) ? plan.addSlides.filter((slide) => slide && typeof slide === 'object') : [];
  if (newSlides.length > 0) {
    const layout = await findLayoutTarget(zip, order);
    let lastSlideNumber = maxNumericSuffix(
      Object.keys(zip.files).map((name) => (/^ppt\/slides\/slide(\d+)\.xml$/.exec(name) || [])[0] || '').join(' '),
      /\bslide(\d+)\.xml\b/
    );
    lastSlideNumber = Math.max(
      order.reduce((max, slide) => Math.max(max, Number((/slide(\d+)\.xml$/.exec(slide.part) || [])[1] || 0)), 0),
      lastSlideNumber
    );
    let lastSlideId = order.reduce((max, slide) => Math.max(max, slide.id), 255);
    let lastRid = maxNumericSuffix(relsXml, /Id="rId(\d+)"/g);
    let presXmlNext = presXml;
    let relsXmlNext = relsXml;
    let contentTypes = await zip.file('[Content_Types].xml').async('string');

    for (const slide of newSlides) {
      lastSlideNumber += 1;
      lastSlideId += 1;
      lastRid += 1;
      const part = `ppt/slides/slide${lastSlideNumber}.xml`;
      const rid = `rId${lastRid}`;
      zip.file(part, buildSlideXml({ title: slide.title, bullets: slide.bullets }));
      const relsEntry = layout
        ? `<Relationship Id="rId1" Type="${REL_LAYOUT}" Target="${escapeXml(layout.targetFromSlides)}"/>`
        : '';
      zip.file(
        `ppt/slides/_rels/slide${lastSlideNumber}.xml.rels`,
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relsEntry}</Relationships>`
      );
      // Add the slide to presentation.xml and its relationships.
      relsXmlNext = relsXmlNext.replace(
        '</Relationships>',
        `<Relationship Id="${rid}" Type="${REL_SLIDE}" Target="slides/slide${lastSlideNumber}.xml"/></Relationships>`
      );
      if (presXmlNext.includes('</p:sldIdLst>')) {
        presXmlNext = presXmlNext.replace('</p:sldIdLst>', `<p:sldId id="${lastSlideId}" r:id="${rid}"/></p:sldIdLst>`);
      } else {
        presXmlNext = presXmlNext.replace('</p:sldMasterIdLst>', '</p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>');
      }
      if (!contentTypes.includes(`PartName="/${part}"`)) {
        contentTypes = contentTypes.replace('</Types>', `<Override PartName="/${part}" ContentType="${CT_SLIDE}"/></Types>`);
      }
      addedSlides += 1;
      applied.push({ kind: 'addSlide', title: String(slide.title || 'New slide'), bullets: Array.isArray(slide.bullets) ? slide.bullets : [] });
    }
    zip.file('ppt/presentation.xml', presXmlNext);
    zip.file('ppt/_rels/presentation.xml.rels', relsXmlNext);
    zip.file('[Content_Types].xml', contentTypes);
  }

  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  return { buffer, applied, warnings, addedSlides };
}

/** Edit a .pptx file with a plan and return the new file buffer. */
async function buildEditedPptx(filePath, plan) {
  const zip = await loadPptxZip(filePath);
  return applyPptxPlanToZip(zip, plan);
}

/** Turn content text into slides. "# Title" starts a new slide, "- line" is a bullet line. */
function parseSlidesText(content, fallbackTitle = 'Presentation') {
  const text = String(content === null || content === undefined ? '' : content).replace(/\r\n/g, '\n');
  const slides = [];
  let current = null;
  const ensure = (title) => {
    if (!current) {
      current = { title: title || fallbackTitle, bullets: [] };
      slides.push(current);
    }
    return current;
  };
  for (const rawLine of text.split('\n')) {
    const line = rawLine.replace(/\s+$/, '');
    const heading = /^(#{1,3})\s+(.*)$/.exec(line.trim());
    if (heading) {
      const title = heading[2].trim();
      // A title line right after a slide with only a title starts the body of that slide only when it is an "##" sub heading.
      current = { title, bullets: [] };
      slides.push(current);
      continue;
    }
    if (line.trim() === '') continue;
    const bullet = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line);
    ensure(fallbackTitle).bullets.push(bullet ? bullet[1].trim() : line.trim());
  }
  return slides;
}

/** Create a new .pptx buffer with PptxGenJS. */
async function buildPptxBuffer({ title = 'Presentation', slides = [] } = {}) {
  const PptxGenJS = require('pptxgenjs');
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.title = String(title || 'Presentation');
  pptx.author = 'Automata';
  const list = Array.isArray(slides) && slides.length > 0 ? slides : [{ title: String(title || 'Presentation'), bullets: [] }];
  for (const slide of list) {
    const sheet = pptx.addSlide();
    if (slide.title) {
      sheet.addText(String(slide.title), { x: 0.5, y: 0.35, w: 12, h: 1, fontSize: 30, bold: true, color: '1C2430' });
    }
    const bullets = (Array.isArray(slide.bullets) ? slide.bullets : []).map((line) => String(line)).filter((line) => line.trim() !== '');
    if (bullets.length > 0) {
      sheet.addText(
        bullets.map((line) => ({ text: line, options: { bullet: true, fontSize: 18, color: '1C2430', breakLine: true } })),
        { x: 0.6, y: 1.5, w: 11.8, h: 4.6 }
      );
    }
  }
  let out;
  try {
    out = await pptx.write({ outputType: 'nodebuffer' });
  } catch {
    out = await pptx.write('nodebuffer');
  }
  return Buffer.isBuffer(out) ? out : Buffer.from(out);
}

module.exports = {
  readPptxOffice,
  buildEditedPptx,
  applyPptxPlanToZip,
  pptxPromptText,
  parseSlidesText,
  buildPptxBuffer,
  buildSlideXml,
  slideParagraphs,
  listSlides,
  REL_SLIDE,
  CT_SLIDE,
};
