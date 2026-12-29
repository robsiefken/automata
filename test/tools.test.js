'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { calculate, formatNumber, CalcError } = require('../src/main/tools/calc');
const safety = require('../src/main/tools/safety');
const { TOOL_DECLARATIONS, createToolRunner } = require('../src/main/tools');
const { createIndexer } = require('../src/main/indexer');
const office = require('../src/main/office');

// ---------------- Calculator ----------------

test('calculator: arithmetic, percentages, powers, roots, rounding and parentheses', () => {
  assert.equal(calculate('2 + 3 * 4').value, 14);
  assert.equal(calculate('(2 + 3) * 4').value, 20);
  assert.equal(calculate('18% of 4200').value, 756);
  assert.equal(calculate('18% of 4200').formatted, '756');
  assert.equal(calculate('18 percent of 4200').value, 756);
  assert.equal(calculate('2^10').value, 1024);
  assert.equal(calculate('2 ^ -1').value, 0.5);
  assert.equal(calculate('sqrt(144)').value, 12);
  assert.equal(calculate('root(27, 3)').value, 3);
  assert.equal(calculate('round(3.14159, 2)').value, 3.14);
  assert.equal(calculate('floor(3.9)').value, 3);
  assert.equal(calculate('ceil(3.1)').value, 4);
  assert.equal(calculate('abs(-7)').value, 7);
  assert.equal(calculate('min(3, 9, 5)').value, 3);
  assert.equal(calculate('max(3, 9, 5)').value, 9);
  assert.equal(calculate('pow(3, 4)').value, 81);
  assert.equal(calculate('50 + 10%').value, 50.1);
  assert.equal(calculate('4,200 + 1,000.50').value, 5200.5);
  assert.equal(calculate('(1200 + 350) * 1.25').value, 1937.5);
  assert.equal(calculate('-3 + 10').value, 7);
  assert.equal(calculate('10 / 4').value, 2.5);
  assert.equal(calculate('2 × 3 + 4 ÷ 2').value, 8);
  assert.equal(calculate('10 minus 4').value, 6);
  assert.ok(Math.abs(calculate('pi').value - Math.PI) < 1e-12);
  assert.equal(calculate('1 / 3').formatted, '0.333333333333');
  assert.equal(formatNumber(0), '0');
  assert.equal(formatNumber(-0), '0');
});

test('calculator: the answer shows the steps, not only the result', () => {
  const percent = calculate('18% of 4200');
  assert.deepEqual(percent.steps, ['18% = 0.18', '0.18 × 4200 = 756']);

  const sum = calculate('(1200 + 350) * 1.25');
  assert.deepEqual(sum.steps, ['1200 + 350 = 1550', '1550 × 1.25 = 1937.5']);

  const root = calculate('sqrt(144)');
  assert.deepEqual(root.steps, ['sqrt(144) = 12']);

  const power = calculate('2 ^ 10');
  assert.ok(power.steps.includes('2 ^ 10 = 1024'));
});

test('calculator: bad input gives plain errors and never runs code', () => {
  const bad = (input, pattern) => {
    assert.throws(() => calculate(input), (err) => {
      assert.ok(err instanceof CalcError);
      assert.equal(err.code, 'bad_math');
      assert.match(err.message, pattern);
      return true;
    });
  };
  bad('', /Write a math expression first/);
  bad('1 / 0', /Cannot divide by zero/);
  bad('2 +', /ends too early/);
  bad('(3 + 4', /closing parenthesis/);
  bad('3 + 4)', /extra closing parenthesis/);
  bad('sqrt(-4)', /negative number/);
  bad('2 $ 3', /not allowed/);
  bad('2.3.4', /not a valid number/);
  bad('alert(1)', /Unknown word "alert"/);
  bad('process exit(1)', /Unknown word "process"/);
  bad('process.exit(1)', /not allowed/);
  bad('require("fs")', /not allowed/);
  bad('42; 1+1', /not allowed/);
  bad('round(1, 2, 3)', /round needs/);
  bad('x'.repeat(600), /too long/);
});

// ---------------- Never overwrite without a yes ----------------

test('safety: an edit is saved as a new file by default and never lands on the original', () => {
  const source = path.join('/work', 'Reports', 'budget.xlsx');
  const target = safety.chooseEditTarget({ sourcePath: source, outputDir: '/work/Output' });
  assert.equal(target, path.join('/work', 'Output', 'budget-edited.xlsx'));
  assert.notEqual(target.toLowerCase(), path.resolve(source).toLowerCase());

  const nextToIt = safety.chooseEditTarget({ sourcePath: source, outputDir: '' });
  assert.equal(nextToIt, path.join('/work', 'Reports', 'budget-edited.xlsx'));

  // With replaceOriginal the original path is used.
  assert.equal(safety.chooseEditTarget({ sourcePath: source, outputDir: '/work/Output', replaceOriginal: true }), path.resolve(source));

  // Even with an empty suffix the target never equals the original.
  const same = safety.chooseEditTarget({ sourcePath: source, outputDir: '/work/Reports', suffix: '' });
  assert.notEqual(same.toLowerCase(), path.resolve(source).toLowerCase());
});

test('safety: writing to the original is refused unless the user said yes', () => {
  const original = path.join('/work', 'Reports', 'budget.xlsx');
  assert.throws(
    () => safety.assertWriteAllowed({ targetPath: original, originalPath: original }),
    (err) => err.code === 'overwrite_needs_yes' && /will not replace an existing file without your yes/.test(err.message)
  );
  assert.throws(
    () => safety.assertWriteAllowed({ targetPath: original, originalPath: original, replaceOriginal: true, confirmed: false }),
    (err) => err.code === 'overwrite_needs_yes'
  );
  assert.throws(
    () => safety.assertWriteAllowed({ targetPath: original.toUpperCase(), originalPath: original, replaceOriginal: true, confirmed: false }),
    (err) => err.code === 'overwrite_needs_yes'
  );
  // A different target is fine without a confirmation.
  assert.equal(safety.assertWriteAllowed({ targetPath: path.join('/work', 'Output', 'budget-edited.xlsx'), originalPath: original }), path.resolve('/work/Output/budget-edited.xlsx'));
  // With replaceOriginal and a clear yes the original may be written.
  assert.equal(safety.assertWriteAllowed({ targetPath: original, originalPath: original, replaceOriginal: true, confirmed: true }), path.resolve(original));
  assert.equal(safety.canReplaceOriginal({ replaceOriginal: true, confirmed: true }), true);
  assert.equal(safety.canReplaceOriginal({ replaceOriginal: true, confirmed: false }), false);
  assert.equal(safety.canReplaceOriginal({ replaceOriginal: 'yes', confirmed: true }), false);
});

test('safety in practice: Office edit refuses the original without a yes and keeps the file unchanged', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'desk-safety-'));
  try {
    const created = await office.createOfficeFromContent({ type: 'docx', title: 'Note', content: 'First line.\nSecond line.', outputDir: dir });
    const before = await fs.readFile(created.path);
    const plan = { summary: 'Change', changes: [{ paragraph: 0, text: 'Changed line.' }] };
    await assert.rejects(office.applyOfficeEdit({ filePath: created.path, plan, replaceOriginal: true, confirmed: false, outputDir: dir }), (err) => err.code === 'overwrite_needs_yes');
    await assert.rejects(office.applyOfficeEdit({ filePath: created.path, plan, replaceOriginal: true, outputDir: dir }), (err) => err.code === 'overwrite_needs_yes');
    assert.deepEqual(await fs.readFile(created.path), before, 'the original file is untouched');

    // Default: a new file in the output folder, the original is untouched.
    const outDir = path.join(dir, 'Output');
    const copy = await office.applyOfficeEdit({ filePath: created.path, plan, outputDir: outDir });
    assert.equal(copy.replacedOriginal, false);
    assert.equal(path.dirname(copy.path), outDir);
    assert.equal(copy.name, 'Note-edited.docx');
    assert.deepEqual(await fs.readFile(created.path), before);
    assert.equal(copy.preview.paragraphs[0].text, 'Changed line.');

    // A second edit does not overwrite the first copy.
    const copy2 = await office.applyOfficeEdit({ filePath: created.path, plan, outputDir: outDir });
    assert.equal(copy2.name, 'Note-edited-2.docx');

    // With replaceOriginal and a clear yes the original is replaced.
    const plan2 = { summary: 'Change again', changes: [{ paragraph: 0, text: 'Replaced with a yes.' }] };
    const replaced = await office.applyOfficeEdit({ filePath: created.path, plan: plan2, replaceOriginal: true, confirmed: true, outputDir: outDir });
    assert.equal(replaced.replacedOriginal, true);
    assert.equal(replaced.path, created.path);
    assert.equal(replaced.preview.paragraphs[0].text, 'Replaced with a yes.');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// ---------------- Tool declarations and runner ----------------

test('tools: declarations describe the four tools with JSON schemas', () => {
  const names = TOOL_DECLARATIONS.map((tool) => tool.name);
  assert.deepEqual(names, ['calculate', 'search_files', 'read_office_file', 'create_office_file']);
  for (const tool of TOOL_DECLARATIONS) {
    assert.equal(tool.type, 'function');
    assert.ok(tool.description.length > 20);
    assert.equal(tool.parameters.type, 'object');
    assert.ok(Array.isArray(tool.parameters.required) && tool.parameters.required.length > 0);
    for (const key of tool.parameters.required) assert.ok(tool.parameters.properties[key], `${tool.name} has ${key}`);
  }
});

test('tool runner: calculate, search_files, create_office_file and unknown tools', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'desk-tools-'));
  try {
    const docs = path.join(dir, 'Docs');
    await fs.mkdir(docs, { recursive: true });
    await fs.writeFile(path.join(docs, 'budget-2026.txt'), 'The budget for the trip is 4200 kronor.', 'utf8');
    const indexer = createIndexer({ indexFile: path.join(dir, 'data', 'index', 'files-index.json'), defaultFolders: [docs] });
    await indexer.rebuild();

    const outDir = path.join(dir, 'Output');
    const runner = createToolRunner({ indexer, getOutputDir: async () => outDir });

    const math = await runner.run('calculate', { expression: '18% of 4200' });
    assert.equal(math.ok, true);
    assert.equal(math.summary, '18% of 4200 = 756');
    assert.equal(math.result.value, 756);
    assert.deepEqual(math.result.steps, ['18% = 0.18', '0.18 × 4200 = 756']);

    const found = await runner.run('search_files', { query: 'budget' });
    assert.equal(found.ok, true);
    assert.equal(found.summary, 'Found 1 file for "budget"');
    assert.equal(found.data.files.length, 1);
    assert.equal(found.data.files[0].name, 'budget-2026.txt');
    assert.match(found.data.files[0].snippet, /4200 kronor/);

    const created = await runner.run('create_office_file', { type: 'xlsx', title: 'Trip totals', content: 'Item,Cost\nTrain,900\nHotel,3300\nTotal,=SUM(B2:B3)' });
    assert.equal(created.ok, true);
    assert.match(created.summary, /Created "Trip totals\.xlsx"/);
    assert.equal(path.dirname(created.data.path), outDir);
    assert.ok((await fs.stat(created.data.path)).size > 1000);

    const second = await runner.run('create_office_file', { type: 'xlsx', title: 'Trip totals', content: 'A,B\n1,2' });
    assert.equal(second.data.name, 'Trip totals-2.xlsx', 'a new file never overwrites an old one');

    const read = await runner.run('read_office_file', { path: created.data.path });
    assert.equal(read.ok, true);
    assert.match(read.result.text, /Train/);
    assert.match(read.result.text, /900/);

    // Problems become a plain line, not a crash.
    const unknown = await runner.run('delete_everything', {});
    assert.equal(unknown.ok, false);
    assert.match(unknown.summary, /Unknown tool/);
    const badMath = await runner.run('calculate', { expression: '1 / 0' });
    assert.equal(badMath.ok, false);
    assert.match(badMath.summary, /Cannot divide by zero/);
    assert.ok(badMath.result.error);
    const missing = await runner.run('read_office_file', { path: path.join(dir, 'nope.docx') });
    assert.equal(missing.ok, false);
    assert.match(missing.summary, /could not be opened/);

    // search_files with no index gives a plain message.
    const idle = createToolRunner({ indexer: null });
    const noIndex = await idle.run('search_files', { query: 'budget' });
    assert.equal(noIndex.ok, false);
    assert.match(noIndex.summary, /index/i);

    // A model may send arguments as a JSON string.
    const asText = await runner.run('calculate', JSON.stringify({ expression: '2 + 2' }));
    assert.equal(asText.ok, true);
    assert.equal(asText.result.value, 4);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
