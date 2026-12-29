'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, HeadingLevel } = require('docx');

const { createIndexer, textFromBuffer, searchInFiles, tokenizeQuery, makeSnippet } = require('../src/main/indexer');
const office = require('../src/main/office');
const docx = require('../src/main/office/docxOffice');
const xlsx = require('../src/main/office/xlsxOffice');
const pptx = require('../src/main/office/pptxOffice');
const { normalizeSettings } = require('../src/main/settings');
const { getAppDirs } = require('../src/main/paths');

async function withTempDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'desk-office-'));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

// ---------------- File index ----------------

async function buildSampleFolder(root) {
  const docs = path.join(root, 'Documents');
  await fs.mkdir(path.join(docs, 'Archive'), { recursive: true });
  await fs.mkdir(path.join(docs, '.hidden'), { recursive: true });
  await fs.mkdir(path.join(docs, 'node_modules', 'pkg'), { recursive: true });
  await fs.writeFile(path.join(docs, 'budget-2026.txt'), 'The budget for the trip is 4200 kronor. Budget total: 4200.', 'utf8');
  await fs.writeFile(path.join(docs, 'notes.md'), '# Meeting notes\n\nThe budget review is on Monday.', 'utf8');
  await fs.writeFile(path.join(docs, 'data.csv'), 'name,amount\nTrain,900\nHotel,3300', 'utf8');
  await fs.writeFile(path.join(docs, 'plan.docx'), await require('../src/main/files/docx').buildDocxBuffer('# Plan\n\nQuarterly budget plan text.'));
  await fs.writeFile(path.join(docs, 'Archive', 'old-budget.txt'), 'The old budget from last year.', 'utf8');
  await fs.writeFile(path.join(docs, 'photo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 1]));
  await fs.writeFile(path.join(docs, 'looks-like-text.txt'), Buffer.concat([Buffer.from('binarytoken'), Buffer.from([0, 1, 2, 3]), Buffer.from('more')]));
  await fs.writeFile(path.join(docs, '.hidden', 'secret-budget.txt'), 'hidden budget', 'utf8');
  await fs.writeFile(path.join(docs, 'node_modules', 'pkg', 'budget-dependency.txt'), 'node module budget', 'utf8');
  return docs;
}

test('indexer: add folders, rebuild, status, and the index is kept in the portable data folder', async () => {
  await withTempDir(async (root) => {
    const docs = await buildSampleFolder(root);
    const indexFile = path.join(root, 'AutomataData', 'index', 'files-index.json');
    const indexer = createIndexer({ indexFile, defaultFolders: [docs] });

    // Default folder is the picked/first folder; the index starts empty.
    const before = await indexer.status();
    assert.deepEqual(before.folders, [docs]);
    assert.equal(before.fileCount, 0);
    assert.equal(before.stale, false);
    await assert.rejects(indexer.search('budget'), (err) => err.code === 'index_empty' && /index is empty/.test(err.message));
    await assert.rejects(indexer.search('   '), /Write a word or a name/);
    await assert.rejects(indexer.search('"   "'), /Write a word or a name/);

    const after = await indexer.rebuild();
    assert.ok(after.builtAt);
    assert.equal(after.stale, false);
    assert.equal(after.fileCount, 7, 'hidden folder and node_modules are not indexed');
    assert.equal(after.textCount, 5, 'txt, md, csv, docx and the old txt; the binary-looking txt is skipped');
    assert.deepEqual((await fs.readdir(path.dirname(indexFile))), ['files-index.json']);

    // The index is saved as JSON in the portable data folder.
    const saved = JSON.parse(await fs.readFile(indexFile, 'utf8'));
    assert.equal(saved.files.length, 7);
    assert.ok(saved.files.some((file) => file.name === 'budget-2026.txt' && file.text.includes('4200 kronor')));
    assert.ok(!saved.files.some((file) => file.name === 'secret-budget.txt'));
    assert.ok(!saved.files.some((file) => file.name === 'budget-dependency.txt'));

    // A new indexer on the same file reads the saved index without a rebuild.
    const reopened = createIndexer({ indexFile, defaultFolders: [] });
    const status = await reopened.status();
    assert.equal(status.fileCount, 7);
    assert.equal(status.builtAt, after.builtAt);
  });
});

test('indexer: search by name and by content, with path and snippet; binary files are skipped for content', async () => {
  await withTempDir(async (root) => {
    const docs = await buildSampleFolder(root);
    const indexer = createIndexer({ indexFile: path.join(root, 'data', 'index.json'), defaultFolders: [docs] });
    await indexer.rebuild();

    // By name.
    const byName = await indexer.search('budget', { scope: 'name' });
    const names = byName.results.map((item) => item.name).sort();
    assert.deepEqual(names, ['budget-2026.txt', 'old-budget.txt']);
    for (const item of byName.results) {
      assert.equal(item.matchedIn, 'name');
      assert.ok(item.path.startsWith(docs));
      assert.ok(item.dir);
      assert.equal(item.ext, item.ext.toLowerCase());
    }

    // By content: .txt, .md, .csv and .docx text are searchable.
    const kronor = await indexer.search('kronor', { scope: 'content' });
    assert.equal(kronor.total, 1);
    assert.equal(kronor.results[0].name, 'budget-2026.txt');
    assert.equal(kronor.results[0].matchedIn, 'content');
    assert.match(kronor.results[0].snippet, /4200 kronor/);

    const docxHit = await indexer.search('quarterly plan', { scope: 'content' });
    assert.equal(docxHit.results.length, 1);
    assert.equal(docxHit.results[0].name, 'plan.docx');
    assert.match(docxHit.results[0].snippet, /Quarterly budget plan text/);

    const csvHit = await indexer.search('hotel 3300', { scope: 'content' });
    assert.equal(csvHit.results[0].name, 'data.csv');

    // A binary file with a .txt name is indexed by name but not by content.
    const binary = await indexer.search('binarytoken');
    assert.equal(binary.total, 0, 'the binary-looking .txt is not searched by content');
    const binaryName = await indexer.search('looks-like-text', { scope: 'name' });
    assert.equal(binaryName.total, 1);
    assert.equal(binaryName.results[0].name, 'looks-like-text.txt');

    // A real binary file (.png) is never read for content.
    const png = await indexer.search('photo');
    assert.equal(png.total, 1);
    assert.equal(png.results[0].snippet, '');
    assert.equal(png.results[0].matchedIn, 'name');

    // Name-only scope does not match words that are only inside a file.
    assert.equal((await indexer.search('kronor', { scope: 'name' })).total, 0);

    // No match.
    const none = await indexer.search('nothing-matches-this');
    assert.equal(none.total, 0);
    assert.deepEqual(none.results, []);

    // An old index is marked as old.
    const later = createIndexer({ indexFile: path.join(root, 'data', 'index.json'), defaultFolders: [docs], now: () => new Date(Date.now() + 8 * 24 * 3600 * 1000) });
    const futureStatus = await later.status();
    assert.equal(futureStatus.stale, true);
    const oldSearch = await later.search('budget', { scope: 'name' });
    assert.equal(oldSearch.stale, true);
  });
});

test('indexer: no folder picked gives a plain error; changing folders clears the old index', async () => {
  await withTempDir(async (root) => {
    const docs = await buildSampleFolder(root);
    const indexFile = path.join(root, 'data', 'index.json');
    const indexer = createIndexer({ indexFile, defaultFolders: [] });
    assert.deepEqual((await indexer.status()).folders, []);
    await assert.rejects(indexer.rebuild(), (err) => err.code === 'no_folder' && /No folder is picked/.test(err.message));
    await assert.rejects(indexer.search('budget'), (err) => err.code === 'no_folder');

    await indexer.setFolders([docs, docs, '']);
    assert.deepEqual((await indexer.status()).folders, [docs]);
    await indexer.rebuild();
    assert.equal((await indexer.status()).fileCount, 7);

    // Picking another folder throws the old index away until the next rebuild.
    const other = path.join(root, 'Other');
    await fs.mkdir(other);
    await indexer.setFolders([other]);
    const status = await indexer.status();
    assert.equal(status.fileCount, 0);
    assert.equal(status.builtAt, '');
    await assert.rejects(indexer.search('budget'), (err) => err.code === 'index_empty');

    // A folder that does not exist gives a plain error.
    await indexer.setFolders([path.join(root, 'missing-folder')]);
    await assert.rejects(indexer.rebuild(), (err) => err.code === 'no_folder' && /could not be opened|no longer exists/.test(err.message));
  });
});

test('indexer helpers: text extraction, tokenizer and snippet', () => {
  assert.equal(textFromBuffer('.txt', Buffer.from('hello\r\nworld')), 'hello\nworld');
  assert.equal(textFromBuffer('.txt', Buffer.from([0x68, 0x69, 0x00, 0x01])), '');
  assert.equal(textFromBuffer('.png', Buffer.from('hello')), '');
  assert.deepEqual(tokenizeQuery('"last month" budget, 2026'), { words: ['budget', '2026'], phrases: ['last month'], text: '"last month" budget, 2026' });
  const snippet = makeSnippet('aaa bbb ccc ddd eee fff ggg hhh budget is here and more words follow after it', ['budget'], 10);
  assert.match(snippet, /budget/);
  assert.ok(snippet.startsWith('...'));

  const files = [
    { path: '/x/budget.txt', name: 'budget.txt', dir: '/x', ext: 'txt', size: 10, modified: '2026-01-01T00:00:00.000Z', text: 'the budget is 100' },
    { path: '/x/other.txt', name: 'other.txt', dir: '/x', ext: 'txt', size: 10, modified: '2026-02-01T00:00:00.000Z', text: 'budget' },
  ];
  const ranked = searchInFiles(files, 'budget');
  assert.equal(ranked.total, 2);
  assert.equal(ranked.results[0].name, 'budget.txt', 'a name match ranks above a content-only match');
  assert.equal(ranked.results[0].matchedIn, 'name and content');
});

// ---------------- Word ----------------

test('docx: read paragraphs, headings and tables; edit text and add paragraphs', async () => {
  await withTempDir(async (root) => {
    const file = path.join(root, 'report.docx');
    const doc = new Document({
      sections: [
        {
          children: [
            new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun('Report title')] }),
            new Paragraph({ children: [new TextRun('First paragraph.'), new TextRun(' Same paragraph.')] }),
            new Table({
              rows: [
                new TableRow({ children: [new TableCell({ children: [new Paragraph('Item')] }), new TableCell({ children: [new Paragraph('Cost')] })] }),
                new TableRow({ children: [new TableCell({ children: [new Paragraph('Train')] }), new TableCell({ children: [new Paragraph('900')] })] }),
              ],
            }),
          ],
        },
      ],
    });
    await fs.writeFile(file, await Packer.toBuffer(doc));

    const read = await docx.readDocxOffice(file);
    assert.equal(read.paragraphs[0].text, 'Report title');
    assert.equal(read.paragraphs[0].heading, true);
    assert.equal(read.paragraphs[0].level, 1);
    assert.equal(read.paragraphs[1].text, 'First paragraph. Same paragraph.');
    assert.equal(read.paragraphs[1].heading, false);
    assert.deepEqual(read.tables, [
      [
        ['Item', 'Cost'],
        ['Train', '900'],
      ],
    ]);
    assert.ok(read.paragraphs.some((p) => p.text === 'Train' && p.inTable === true));
    assert.match(read.text, /Report title/);

    // Edit: change a paragraph, add one after it, append a line at the end.
    const trainIndex = read.paragraphs.findIndex((p) => p.text === 'Train');
    const plan = {
      changes: [{ paragraph: 1, text: 'First paragraph, changed.' }],
      addParagraphs: [{ after: 1, text: 'Inserted paragraph.' }],
      append: ['Final line.'],
    };
    const result = await docx.buildEditedDocx(file, plan);
    assert.equal(result.warnings.length, 0);
    assert.equal(result.applied.length, 3);
    await fs.writeFile(path.join(root, 'edited.docx'), result.buffer);
    const edited = await docx.readDocxOffice(path.join(root, 'edited.docx'));
    const texts = edited.paragraphs.map((p) => p.text);
    assert.ok(texts.includes('First paragraph, changed.'));
    assert.ok(!texts.includes('First paragraph. Same paragraph.'));
    assert.equal(texts[texts.indexOf('First paragraph, changed.') + 1], 'Inserted paragraph.');
    assert.equal(texts[texts.length - 1], 'Final line.');
    assert.equal(edited.paragraphs[0].heading, true, 'formatting of other paragraphs is kept');
    // Table cell paragraphs can be edited too (paragraph indices cover the whole document).
    const edit = await docx.buildEditedDocx(file, { changes: [{ paragraph: trainIndex, text: 'Bus' }] });
    await fs.writeFile(path.join(root, 'edited2.docx'), edit.buffer);
    const edited2 = await docx.readDocxOffice(path.join(root, 'edited2.docx'));
    assert.equal(edited2.tables[0][1][0], 'Bus');

    // Paragraphs that do not exist are skipped with a warning; bad characters are escaped.
    const safe = docx.applyDocxPlanToXml(
      (await fs.readFile(file)).toString('binary') && (await (async () => { const JSZip = require('jszip'); const zip = await JSZip.loadAsync(await fs.readFile(file)); return zip.file('word/document.xml').async('string'); })()),
      { changes: [{ paragraph: 99, text: 'x' }, { paragraph: 1, text: 'A & B < C > D' }] }
    );
    assert.equal(safe.warnings.length, 1);
    assert.match(safe.warnings[0], /Paragraph 99 does not exist/);
    assert.match(safe.xml, /A &amp; B &lt; C &gt; D/);
  });
});

// ---------------- Excel ----------------

test('xlsx: read sheets, cell values and formulas; edit a cell and add rows while formulas keep working', async () => {
  await withTempDir(async (root) => {
    const buffer = await xlsx.buildXlsxBuffer({
      sheetName: 'Budget',
      rows: [
        ['Item', 'Cost'],
        ['Train', 900],
        ['Hotel', 3300],
        ['Total', '=SUM(B2:B3)'],
      ],
    });
    const file = path.join(root, 'budget.xlsx');
    await fs.writeFile(file, buffer);

    const read = await xlsx.readXlsxOffice(file);
    assert.equal(read.sheets.length, 1);
    assert.equal(read.sheets[0].name, 'Budget');
    assert.deepEqual(read.sheets[0].rows, [
      ['Item', 'Cost'],
      ['Train', '900'],
      ['Hotel', '3300'],
      ['Total', '=SUM(B2:B3)'],
    ]);
    assert.deepEqual(read.formulas, [{ sheet: 'Budget', cell: 'B4', formula: '=SUM(B2:B3)' }]);
    assert.equal(read.sheets[0].cells[1][1].value, 900);
    assert.equal(read.sheets[0].cells[3][1].formula, '=SUM(B2:B3)');

    // Edit: change a number, add a totals row. The existing formula must stay a formula.
    const workbook = await xlsx.loadWorkbook(file);
    const applied = xlsx.applyXlsxPlan(workbook, {
      changes: [{ sheet: 'Budget', cell: 'B3', value: 3500 }],
      addRows: [{ sheet: 'Budget', rows: [['Meals', 450], ['Grand total', '=SUM(B2:B3)+B5']] }],
    });
    assert.equal(applied.warnings.length, 0);
    assert.equal(applied.applied.length, 3);
    const out = path.join(root, 'budget-edited.xlsx');
    await fs.writeFile(out, Buffer.from(await workbook.xlsx.writeBuffer()));

    const edited = await xlsx.readXlsxOffice(out);
    assert.deepEqual(edited.sheets[0].rows.slice(0, 4), [
      ['Item', 'Cost'],
      ['Train', '900'],
      ['Hotel', '3500'],
      ['Total', '=SUM(B2:B3)'],
    ]);
    assert.deepEqual(edited.sheets[0].rows[4], ['Meals', '450']);
    assert.deepEqual(edited.sheets[0].rows[5], ['Grand total', '=SUM(B2:B3)+B5']);
    assert.deepEqual(edited.formulas, [
      { sheet: 'Budget', cell: 'B4', formula: '=SUM(B2:B3)' },
      { sheet: 'Budget', cell: 'B6', formula: '=SUM(B2:B3)+B5' },
    ]);

    // Text and numbers are stored with the right types; broken numbers and formulas give plain errors.
    assert.equal(xlsx.toCellValue('12.5'), 12.5);
    assert.equal(xlsx.toCellValue('hello'), 'hello');
    assert.deepEqual(xlsx.toCellValue('=SUM(A1:A2)'), { formula: 'SUM(A1:A2)' });
    assert.throws(() => xlsx.toCellValue('1,2,3'), (err) => err.code === 'bad_number' && /not a valid number/.test(err.message));
    assert.throws(() => xlsx.validateFormula('=SUM(A1:A2'), (err) => err.code === 'bad_formula' && /closing parenthesis/.test(err.message));
    assert.throws(() => xlsx.validateFormula('=A1+'), (err) => err.code === 'bad_formula');
    assert.throws(() => xlsx.validateFormula('=1++2'), (err) => err.code === 'bad_formula');
    assert.throws(() => xlsx.validateFormula('=1/0 ? 2'), (err) => err.code === 'bad_formula');
    assert.throws(() => xlsx.validateFormula('=1/0 + '), (err) => err.code === 'bad_formula');
    assert.equal(xlsx.validateFormula('=SUM(A1:A3)'), '=SUM(A1:A3)');

    // A broken plan (bad number) fails before anything is written.
    const outDir = path.join(root, 'Output');
    await assert.rejects(
      office.applyOfficeEdit({ filePath: file, plan: { changes: [{ sheet: 'Budget', cell: 'B2', value: '12,34,5' }] }, outputDir: outDir }),
      (err) => err.code === 'bad_number'
    );
    await assert.rejects(
      office.applyOfficeEdit({ filePath: file, plan: { changes: [{ sheet: 'Budget', cell: 'B2', formula: '=SUM(B2:B3' }] }, outputDir: outDir }),
      (err) => err.code === 'bad_formula'
    );
    await assert.rejects(fs.access(outDir), 'nothing is written when the plan is bad');

    // A real edit through the Office layer saves a new file in the output folder.
    const result = await office.applyOfficeEdit({
      filePath: file,
      plan: { summary: 'Raise the hotel cost', changes: [{ sheet: 'Budget', cell: 'B3', value: 3500 }] },
      outputDir: outDir,
    });
    assert.equal(result.kind, 'xlsx');
    assert.equal(result.name, 'budget-edited.xlsx');
    assert.equal(path.dirname(result.path), outDir);
    assert.equal(result.preview.sheets[0].rows[2][1], '3500');
    assert.ok(result.preview.formulas.some((item) => item.formula === '=SUM(B2:B3)'));
  });
});

// ---------------- PowerPoint ----------------

test('pptx: read slide text and speaker notes; edit text and add a slide', async () => {
  await withTempDir(async (root) => {
    const buffer = await pptx.buildPptxBuffer({
      title: 'Budget deck',
      slides: [
        { title: 'Budget 2026', bullets: ['Income: 1,200,000', 'Costs: 900,000'] },
        { title: 'Next steps', bullets: ['Review in May', 'Send to the board'] },
      ],
    });
    const file = path.join(root, 'deck.pptx');
    await fs.writeFile(file, buffer);

    const read = await pptx.readPptxOffice(file);
    assert.equal(read.slides.length, 2);
    assert.equal(read.slides[0].number, 1);
    assert.equal(read.slides[0].title, 'Budget 2026');
    assert.ok(read.slides[0].texts.includes('Income: 1,200,000'));
    assert.equal(read.slides[1].title, 'Next steps');
    assert.ok(read.slides[1].texts.includes('Send to the board'));

    // Edit: change a bullet text and add a new slide at the end.
    const changeIndex = read.slides[0].paragraphs.findIndex((text) => text === 'Costs: 900,000');
    const edit = await pptx.buildEditedPptx(file, {
      changes: [{ slide: 1, paragraph: changeIndex, text: 'Costs: 850,000' }],
      addSlides: [{ title: 'The budget in short', bullets: ['We have a surplus', 'More training in autumn'] }],
    });
    assert.equal(edit.warnings.length, 0);
    assert.equal(edit.addedSlides, 1);
    const out = path.join(root, 'deck-edited.pptx');
    await fs.writeFile(out, edit.buffer);

    const edited = await pptx.readPptxOffice(out);
    assert.equal(edited.slides.length, 3);
    assert.ok(edited.slides[0].texts.includes('Costs: 850,000'));
    assert.ok(!edited.slides[0].texts.includes('Costs: 900,000'));
    assert.equal(edited.slides[1].title, 'Next steps');
    assert.equal(edited.slides[2].title, 'The budget in short');
    assert.ok(edited.slides[2].texts.includes('We have a surplus'));
    assert.ok(edited.slides[2].texts.includes('More training in autumn'));

    // The edited deck is still a good ZIP package: presentation lists all 3 slides with relationships.
    const JSZip = require('jszip');
    const zip = await JSZip.loadAsync(edit.buffer);
    const pres = await zip.file('ppt/presentation.xml').async('string');
    assert.equal((pres.match(/<p:sldId /g) || []).length, 3);
    const rels = await zip.file('ppt/_rels/presentation.xml.rels').async('string');
    assert.equal((rels.match(/relationships\/slide"/g) || []).length, 3);
    const types = await zip.file('[Content_Types].xml').async('string');
    assert.ok(types.includes('/ppt/slides/slide3.xml'));
    assert.ok(zip.file('ppt/slides/_rels/slide3.xml.rels'));

    // Notes: slides created with PptxGenJS notes are read back.
    const PptxGenJS = require('pptxgenjs');
    const gen = new PptxGenJS();
    gen.layout = 'LAYOUT_WIDE';
    const s1 = gen.addSlide();
    s1.addText('Notes slide', { x: 0.5, y: 0.4, w: 8, h: 0.8 });
    s1.addNotes('Remember to mention the budget.');
    const notesFile = path.join(root, 'notes.pptx');
    await fs.writeFile(notesFile, Buffer.from(await gen.write({ outputType: 'nodebuffer' })));
    const withNotes = await pptx.readPptxOffice(notesFile);
    assert.match(withNotes.slides[0].notes, /Remember to mention the budget/);
    assert.equal(withNotes.slides[0].title, 'Notes slide');

    // Bad slide or paragraph numbers are skipped with plain warnings.
    const bad = await pptx.buildEditedPptx(file, { changes: [{ slide: 9, paragraph: 0, text: 'x' }, { slide: 1, paragraph: 99, text: 'y' }], addSlides: [{ title: 'Still added', bullets: [] }] });
    assert.equal(bad.warnings.length, 2);
    assert.equal(bad.addedSlides, 1);

    // Content text becomes slides: "# " starts a slide, "- " is a bullet.
    assert.deepEqual(pptx.parseSlidesText('# One\n- A\n- B\nplain line\n# Two\n- C'), [
      { title: 'One', bullets: ['A', 'B', 'plain line'] },
      { title: 'Two', bullets: ['C'] },
    ]);
  });
});

// ---------------- Office layer: errors and creation ----------------

test('office: plain errors for unsupported, damaged, locked and too large files', async () => {
  await withTempDir(async (root) => {
    // Unsupported type.
    const txt = path.join(root, 'notes.txt');
    await fs.writeFile(txt, 'hello');
    await assert.rejects(office.readOffice(txt), (err) => err.code === 'unsupported_file' && /docx, xlsx, pptx/.test(err.message));

    // Damaged files.
    for (const ext of ['docx', 'xlsx', 'pptx']) {
      const broken = path.join(root, `broken.${ext}`);
      await fs.writeFile(broken, 'this is not an office file');
      await assert.rejects(office.readOffice(broken), (err) => {
        assert.equal(err.code, 'damaged_file');
        assert.match(err.message, /damaged or is not a real/);
        return true;
      });
    }

    // File not found.
    await assert.rejects(office.readOffice(path.join(root, 'nope.docx')), (err) => err.code === 'file_not_found');

    // Over 50 MB.
    const big = path.join(root, 'big.docx');
    const handle = await fs.open(big, 'w');
    await handle.truncate(office.MAX_OFFICE_BYTES + 1);
    await handle.close();
    await assert.rejects(office.readOffice(big), (err) => {
      assert.equal(err.code, 'file_too_big');
      assert.match(err.message, /too big/);
      assert.match(err.message, /50 MB/);
      return true;
    });

    // Locked by Office: a ~$ lock file next to the document refuses replacing the original.
    const created = await office.createOfficeFromContent({ type: 'docx', title: 'Locked', content: 'Line one.', outputDir: root });
    const lockFile = path.join(root, '~$Locked.docx');
    await fs.writeFile(lockFile, '');
    const plan = { summary: 'Change', changes: [{ paragraph: 0, text: 'New line.' }] };
    await assert.rejects(
      office.applyOfficeEdit({ filePath: created.path, plan, replaceOriginal: true, confirmed: true, outputDir: root }),
      (err) => err.code === 'file_locked' && /open in Office or locked/.test(err.message)
    );
    // A new copy can still be made while the original is locked.
    const copy = await office.applyOfficeEdit({ filePath: created.path, plan, outputDir: path.join(root, 'Output') });
    assert.equal(copy.name, 'Locked-edited.docx');
    await fs.rm(lockFile);
    // Without the lock file, replacing with a yes works.
    const replaced = await office.applyOfficeEdit({ filePath: created.path, plan, replaceOriginal: true, confirmed: true, outputDir: root });
    assert.equal(replaced.replacedOriginal, true);
  });
});

test('office: create new Word, Excel and PowerPoint files from content text in the output folder', async () => {
  await withTempDir(async (root) => {
    const doc = await office.createOfficeFromContent({ type: 'docx', title: 'Weekly memo', content: '# Memo\n\nHello team.\n- Point one\n- Point two', outputDir: root });
    assert.equal(doc.kind, 'docx');
    assert.equal(doc.name, 'Weekly memo.docx');
    assert.equal(path.dirname(doc.path), root);
    assert.equal(doc.created, true);
    assert.ok(doc.preview.paragraphs.some((p) => p.text === 'Memo' && p.heading));
    assert.ok(doc.preview.paragraphs.some((p) => p.text === 'Point one'));

    const sheet = await office.createOfficeFromContent({ type: 'xlsx', title: 'Trip: costs', content: 'Item,Cost\nTrain,900\nHotel,3300\nTotal,=SUM(B2:B3)', outputDir: root });
    assert.equal(sheet.kind, 'xlsx');
    assert.equal(sheet.name, 'Trip- costs.xlsx');
    assert.deepEqual(sheet.preview.sheets[0].rows[0], ['Item', 'Cost']);
    assert.equal(sheet.preview.sheets[0].rows[1][1], '900');
    assert.deepEqual(sheet.preview.formulas, [{ sheet: 'Trip- costs', cell: 'B4', formula: '=SUM(B2:B3)' }]);

    // Tab separated text works too.
    const tabs = xlsx.parseTableText('A\tB\n1\t2');
    assert.deepEqual(tabs, [['A', 'B'], ['1', '2']]);

    const deck = await office.createOfficeFromContent({ type: 'pptx', title: 'Kickoff', content: '# Kickoff\n- Welcome\n- Plan\n# Questions\n- Ask now', outputDir: root });
    assert.equal(deck.kind, 'pptx');
    assert.equal(deck.name, 'Kickoff.pptx');
    assert.equal(deck.preview.slides.length, 2);
    assert.equal(deck.preview.slides[0].title, 'Kickoff');
    assert.equal(deck.preview.slides[1].title, 'Questions');

    // A second file with the same name gets a new name; the first one is kept.
    const again = await office.createOfficeFromContent({ type: 'docx', title: 'Weekly memo', content: 'Second memo.', outputDir: root });
    assert.equal(again.name, 'Weekly memo-2.docx');
    assert.ok((await office.readOffice(doc.path)).preview.text.includes('Hello team.'));

    // Plain errors.
    await assert.rejects(office.createOfficeFromContent({ type: 'pdf', title: 'x', content: 'y', outputDir: root }), (err) => err.code === 'unsupported_file');
    await assert.rejects(office.createOfficeFromContent({ type: 'docx', title: 'Empty', content: '   ', outputDir: root }), (err) => err.code === 'empty_content');
    await assert.rejects(office.createOfficeFromContent({ type: 'pptx', title: 'x', content: 'y', outputDir: '' }), /No output folder/);
    assert.equal(office.officeKind('C:\\x\\Budget.XLSX'), 'xlsx');
  });
});

// ---------------- Settings and paths ----------------

test('settings: internet search for Ask is on by default and can be turned off', () => {
  assert.deepEqual(normalizeSettings(null).search, { enabled: true });
  assert.deepEqual(normalizeSettings({ search: { enabled: false } }).search, { enabled: false });
  assert.deepEqual(normalizeSettings({ search: { enabled: true } }).search, { enabled: true });
  assert.deepEqual(normalizeSettings({ search: { enabled: 'no' } }).search, { enabled: true });
  assert.deepEqual(normalizeSettings({ search: 'off' }).search, { enabled: true });
});

test('paths: the file index lives in AutomataData/index beside the app', () => {
  const dirs = getAppDirs({ isPackaged: true, execPath: '/usb/Automata/Automata.exe', env: {}, devRoot: '/dev/root' });
  assert.equal(dirs.indexFile, path.join('/usb/Automata', 'AutomataData', 'index', 'files-index.json'));
  assert.ok(!dirs.indexFile.toLowerCase().includes('appdata'));
});
