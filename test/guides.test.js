'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const model = require('../src/main/guideModel');
const { buildGuidePrompt, parseGuidePlan, GUIDE_SYSTEM } = require('../src/main/providers/guide');
const { createGuideStore, GUIDE_ID_RE } = require('../src/main/guides');
const exporters = require('../src/main/export');
const { createProvider } = require('../src/main/providers');
const { normalizeSettings, CAPTURE_WIDTHS } = require('../src/main/settings');
const { getAppDirs } = require('../src/main/paths');

// A real 1x1 PNG.
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const PNG_BYTES = Buffer.from(PNG_BASE64, 'base64');

function grid(value) {
  return new Array(model.GRID_WIDTH * model.GRID_HEIGHT).fill(value);
}

function fixedDate() {
  return new Date(2026, 11, 28, 10, 30, 0);
}

function fakeWatcherFactory() {
  const watchers = [];
  const factory = () => {
    const watcher = {
      title: '',
      stopped: false,
      getTitle() {
        return watcher.title;
      },
      stop() {
        watcher.stopped = true;
      },
    };
    watchers.push(watcher);
    return watcher;
  };
  factory.watchers = watchers;
  return factory;
}

async function withTempDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'desk-guides-'));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

// ---------------- Frame change detection ----------------

test('frameChanged: the same frame is skipped and a changed frame is kept', () => {
  const base = grid(100);
  assert.equal(model.frameChanged(base, base.slice()), false);
  assert.equal(model.frameChanged(base, grid(100)), false);

  // A new dialog over a third of the screen must be kept.
  const changed = base.slice();
  for (let i = 0; i < 2000; i += 1) changed[i] = 10;
  assert.equal(model.frameChanged(base, changed), true);

  // The first frame (no earlier signature) is always kept.
  assert.equal(model.frameChanged(null, base), true);
});

test('frameChanged: a blinking cursor or a tiny change is ignored', () => {
  const base = grid(100);
  // A cursor: a few dark cells in a 96x54 grid (about 0.05 % of the cells).
  const cursor = base.slice();
  cursor[10] = 0;
  cursor[11] = 0;
  cursor[12] = 0;
  assert.equal(model.frameChanged(base, cursor), false);

  // Small noise below the grey level threshold is ignored too.
  const noise = base.map((value) => value + 3);
  assert.equal(model.frameChanged(base, noise), false);
});

// ---------------- Step edit, delete and reorder helpers ----------------

function sampleGuide() {
  const guide = model.normalizeGuide({
    id: 'guide-20261228-103000-0000',
    title: 'Make a table in Word',
    intro: 'This guide shows how to add a table.',
    status: 'ready',
    frames: [
      { file: 'frame-0001.png', windowTitle: 'Word' },
      { file: 'frame-0002.png', windowTitle: 'Word' },
      { file: 'frame-0003.png', windowTitle: 'Insert Table' },
      { file: 'frame-0004.png', windowTitle: 'Word' },
    ],
    steps: [
      { id: 's-00000001', title: 'Open Insert', instruction: 'Click Insert.', image: 'frame-0001.png' },
      { id: 's-00000002', title: 'Pick a table', instruction: 'Click Table and choose the size.', image: 'frame-0003.png' },
      { id: 's-00000003', title: 'Fill the table', instruction: 'Type the text in the cells.', image: 'frame-0004.png' },
    ],
  });
  return guide;
}

test('applyPlan: keeps only referenced frames, drops duplicates and never invents a step without a frame', () => {
  const guide = sampleGuide();
  const result = model.applyPlan(guide, {
    title: 'Add a table',
    intro: 'Two quick steps.',
    steps: [
      { frame: 0, title: 'Open Insert', instruction: 'Click Insert.' },
      { frame: 0, title: 'Again', instruction: 'Duplicate frame. Must be dropped.' },
      { frame: 2, title: 'Pick a table', instruction: 'Click Table.' },
      { frame: 9, title: 'Not a frame', instruction: 'Out of range. Must be dropped.' },
      { frame: 'x', title: 'Bad', instruction: 'Bad index.' },
    ],
  });
  assert.equal(result.guide.title, 'Add a table');
  assert.equal(result.guide.intro, 'Two quick steps.');
  assert.deepEqual(result.guide.steps.map((step) => step.image), ['frame-0001.png', 'frame-0003.png']);
  assert.deepEqual(result.guide.steps.map((step) => step.title), ['Open Insert', 'Pick a table']);
  assert.deepEqual(result.guide.frames.map((frame) => frame.file), ['frame-0001.png', 'frame-0003.png']);
  assert.deepEqual(result.dropped, ['frame-0002.png', 'frame-0004.png']);
  assert.equal(result.guide.status, 'ready');

  // No valid step means no steps, and the guide stays a draft.
  const empty = model.applyPlan(guide, { title: 'Nothing', intro: '', steps: [{ frame: 99, title: 'X', instruction: 'Y' }] });
  assert.equal(empty.guide.steps.length, 0);
  assert.equal(empty.guide.status, 'draft');
});

test('frame numbers: null, empty text and true are never read as frame 1', () => {
  const guide = sampleGuide();
  const result = model.applyPlan(guide, {
    title: 'Bad frames',
    intro: '',
    steps: [
      { frame: null, title: 'Null', instruction: 'Must be dropped.' },
      { frame: '', title: 'Empty', instruction: 'Must be dropped.' },
      { frame: true, title: 'Bool', instruction: 'Must be dropped.' },
      { frame: 2, title: 'Real', instruction: 'Keep this.' },
    ],
  });
  assert.deepEqual(result.guide.steps.map((step) => step.title), ['Real']);
  assert.deepEqual(result.guide.steps.map((step) => step.image), ['frame-0003.png']);

  // A plan with only a null frame is not a guide.
  assert.throws(() => parseGuidePlan(JSON.stringify({ steps: [{ frame: null, instruction: 'Nothing.' }] }), 3), (err) => err.code === 'ai_failed');

  // A null frame does not make the plan look zero-based either.
  const parsed = parseGuidePlan(
    JSON.stringify({ title: 'T', intro: '', steps: [{ frame: null, title: 'A', instruction: 'Do A.' }, { frame: 2, title: 'B', instruction: 'Do B.' }] }),
    3
  );
  assert.deepEqual(parsed.steps.map((step) => step.frame), [1]);
  // Numeric text is still accepted.
  assert.deepEqual(parseGuidePlan(JSON.stringify({ steps: [{ frame: ' 3 ', title: 'C', instruction: 'Do C.' }] }), 3).steps.map((step) => step.frame), [2]);
});

test('step helpers: edit text, add a manual step, delete and reorder', () => {
  let guide = sampleGuide();

  guide = model.saveEdits(guide, {
    title: 'Add a table in Word',
    intro: 'Updated intro.',
    steps: guide.steps.map((step) => ({
      id: step.id,
      title: step.id === 's-00000002' ? 'Choose the table size' : step.title,
      instruction: step.id === 's-00000001' ? 'Open the Insert tab.' : step.instruction,
    })),
  });
  assert.equal(guide.title, 'Add a table in Word');
  assert.equal(guide.intro, 'Updated intro.');
  assert.equal(guide.steps[0].instruction, 'Open the Insert tab.');
  assert.equal(guide.steps[1].title, 'Choose the table size');
  assert.equal(guide.steps[0].image, 'frame-0001.png');

  // A manual step goes last and keeps its image name.
  const added = model.addStep(guide, { title: 'Check the result', instruction: 'Look at the table.', image: 'image-123.png' });
  guide = added.guide;
  assert.equal(guide.steps.length, 4);
  assert.equal(guide.steps[3].id, added.step.id);
  assert.equal(guide.steps[3].image, 'image-123.png');
  // Unsafe image names are not accepted.
  assert.equal(model.addStep(guide, { title: 'Bad', instruction: 'x', image: '../secret.png' }).step.image, '');

  // Move the last step up one place.
  guide = model.moveStep(guide, added.step.id, 'up');
  assert.deepEqual(guide.steps.map((step) => step.id), ['s-00000001', 's-00000002', added.step.id, 's-00000003']);
  // Move it up again and then down.
  guide = model.moveStep(guide, added.step.id, 'up');
  assert.deepEqual(guide.steps.map((step) => step.id), ['s-00000001', added.step.id, 's-00000002', 's-00000003']);
  guide = model.moveStep(guide, added.step.id, 'down');
  assert.deepEqual(guide.steps.map((step) => step.id), ['s-00000001', 's-00000002', added.step.id, 's-00000003']);
  // The first step cannot move above the top, the last cannot move below the bottom.
  assert.deepEqual(model.moveStep(guide, 's-00000001', 'up').steps.map((step) => step.id), guide.steps.map((step) => step.id));
  assert.deepEqual(model.moveStep(guide, 's-00000003', 'down').steps.map((step) => step.id), guide.steps.map((step) => step.id));

  // Reorder to any position.
  guide = model.moveStepTo(guide, 's-00000003', 0);
  assert.deepEqual(guide.steps.map((step) => step.id), ['s-00000003', 's-00000001', 's-00000002', added.step.id]);
  assert.equal(guide.steps[0].image, 'frame-0004.png');

  // Delete a step.
  guide = model.deleteStep(guide, 's-00000001');
  assert.deepEqual(guide.steps.map((step) => step.id), ['s-00000003', 's-00000002', added.step.id]);

  // Unknown ids change nothing.
  assert.equal(model.deleteStep(guide, 's-ffffffff').steps.length, 3);
  assert.deepEqual(model.updateGuideText(guide, { title: '  New   title  ' }).title, 'New title');
});

// ---------------- Guide folder layout, save and load ----------------

function makeStore(root) {
  const watchers = fakeWatcherFactory();
  const store = createGuideStore({
    guidesDir: path.join(root, 'AutomataData', 'Guides'),
    deps: {
      createWindowTitleWatcher: watchers,
      now: fixedDate,
      convertToPng: async () => null,
    },
  });
  return { store, watchers };
}

test('guide store: one folder per guide with guide.json, images and video; save and load survive a reload', async () => {
  await withTempDir(async (root) => {
    const { store, watchers } = makeStore(root);
    const guide = await store.startRecording({ sourceName: 'Screen 1' });
    assert.match(guide.id, GUIDE_ID_RE);
    assert.equal(guide.status, 'recording');

    const guideDir = path.join(root, 'AutomataData', 'Guides', guide.id);
    assert.equal(store.guideDir(guide.id), guideDir);
    assert.deepEqual((await fs.readdir(guideDir)).sort(), ['guide.json', 'images']);

    // A live recording is not listed.
    assert.deepEqual(await store.listGuides(), []);

    // First frame is kept; the same frame again is skipped; a changed frame is kept.
    const base = grid(90);
    const watcher = watchers.watchers[0];
    watcher.title = 'Word';
    const first = await store.addFrame({ id: guide.id, sig: base, data: PNG_BASE64, width: 1280, height: 720, maxFrames: 60 });
    assert.deepEqual({ kept: first.kept, count: first.count, file: first.file }, { kept: true, count: 1, file: 'frame-0001.png' });

    const same = await store.addFrame({ id: guide.id, sig: base.slice(), data: PNG_BASE64, width: 1280, height: 720, maxFrames: 60 });
    assert.equal(same.kept, false);
    assert.equal(same.count, 1);

    watcher.title = 'Insert Table';
    const changed = base.slice();
    for (let i = 0; i < 3000; i += 1) changed[i] = 5;
    const second = await store.addFrame({ id: guide.id, sig: changed, data: PNG_BASE64, width: 1280, height: 720, maxFrames: 60 });
    assert.equal(second.kept, true);
    assert.equal(second.file, 'frame-0002.png');

    // The limit is respected: no more frames are saved.
    const over = base.slice();
    for (let i = 0; i < 4000; i += 1) over[i] = 250;
    const limited = await store.addFrame({ id: guide.id, sig: over, data: PNG_BASE64, width: 1280, height: 720, maxFrames: 2 });
    assert.equal(limited.kept, false);
    assert.equal(limited.limitReached, true);

    // Video pieces are written in order and become video.webm on finish.
    await store.appendVideoChunk({ id: guide.id, data: Buffer.from('WEBM-1').toString('base64') });
    await store.appendVideoChunk({ id: guide.id, data: Buffer.from('WEBM-2').toString('base64') });
    const finished = await store.finishRecording({ id: guide.id });
    assert.equal(finished.video, 'video.webm');
    assert.equal(finished.status, 'draft');
    assert.equal(watcher.stopped, true);
    assert.equal(await fs.readFile(path.join(guideDir, 'video.webm'), 'utf8'), 'WEBM-1WEBM-2');

    // Layout after recording.
    assert.deepEqual((await fs.readdir(guideDir)).sort(), ['guide.json', 'images', 'video.webm']);
    assert.deepEqual((await fs.readdir(path.join(guideDir, 'images'))).sort(), ['frame-0001.png', 'frame-0002.png']);
    const saved = JSON.parse(await fs.readFile(path.join(guideDir, 'guide.json'), 'utf8'));
    assert.deepEqual(saved.frames.map((frame) => frame.windowTitle), ['Word', 'Insert Table']);
    assert.equal(saved.frames[0].width, 1280);

    // A new store on the same folder (for example after moving it to another PC) loads the same guide.
    const moved = await fs.mkdtemp(path.join(os.tmpdir(), 'desk-guides-moved-'));
    try {
      const movedGuides = path.join(moved, 'Guides');
      await fs.cp(path.join(root, 'AutomataData', 'Guides'), movedGuides, { recursive: true });
      const other = createGuideStore({ guidesDir: movedGuides, deps: { createWindowTitleWatcher: fakeWatcherFactory() } });
      const loaded = await other.loadGuide(guide.id);
      assert.equal(loaded.id, guide.id);
      assert.equal(loaded.frames.length, 2);
      assert.equal(loaded.video, 'video.webm');
      const list = await other.listGuides();
      assert.equal(list.length, 1);
      assert.equal(list[0].id, guide.id);
      assert.equal(list[0].stepCount, 0);
      assert.equal(list[0].hasVideo, true);
      const video = await other.getVideo({ id: guide.id });
      assert.match(video.dataUrl, /^data:video\/webm;base64,/);
      const image = await other.getImage({ id: guide.id, file: 'frame-0001.png' });
      assert.match(image.dataUrl, /^data:image\/png;base64,/);
    } finally {
      await fs.rm(moved, { recursive: true, force: true });
    }

    // Delete removes the whole folder.
    await store.deleteGuide(guide.id);
    await assert.rejects(fs.access(guideDir));
    assert.deepEqual(await store.listGuides(), []);
  });
});

test('guide store: a second recording is refused while one is active, and cancel removes the folder', async () => {
  await withTempDir(async (root) => {
    const { store } = makeStore(root);
    const guide = await store.startRecording({ sourceName: 'Window' });
    await assert.rejects(store.startRecording({ sourceName: 'Other' }), /already running/);
    assert.equal(store.isRecording(), true);
    await store.cancelRecording({ id: guide.id });
    assert.equal(store.isRecording(), false);
    await assert.rejects(fs.access(store.guideDir(guide.id)));
    // A second start works again.
    const again = await store.startRecording({ sourceName: 'Window' });
    assert.notEqual(again.id, guide.id);
  });
});

function fakeProvider(planOrError, calls = []) {
  return {
    name: 'Fake',
    async planGuide(options) {
      calls.push(options);
      if (planOrError instanceof Error) throw planOrError;
      return planOrError;
    },
  };
}

test('guide store: buildSteps sends frames and titles, saves the steps and deletes dropped frames', async () => {
  await withTempDir(async (root) => {
    const { store, watchers } = makeStore(root);
    const guide = await store.startRecording({ sourceName: 'Screen 1' });
    const watcher = watchers.watchers[0];
    const sigs = [grid(10), grid(80), grid(160)];
    for (let i = 0; i < 3; i += 1) {
      watcher.title = ['Word', 'Word', 'Save As'][i];
      const kept = await store.addFrame({ id: guide.id, sig: sigs[i], data: PNG_BASE64, width: 1280, height: 720, maxFrames: 60 });
      assert.equal(kept.kept, true);
    }
    await store.finishRecording({ id: guide.id });

    const calls = [];
    const plan = {
      title: 'Save the document',
      intro: 'Save your work in Word.',
      steps: [
        { frame: 0, title: 'Open the document', instruction: 'Start in Word with your document open.' },
        { frame: 2, title: 'Save the file', instruction: 'Click File and then Save.' },
      ],
    };
    const result = await store.buildSteps({ id: guide.id, provider: fakeProvider(plan, calls), language: 'en', maxFrames: 60 });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].frames.length, 3);
    assert.deepEqual(calls[0].frames.map((frame) => frame.windowTitle), ['Word', 'Word', 'Save As']);
    assert.deepEqual(calls[0].frames.map((frame) => frame.index), [0, 1, 2]);
    assert.equal(calls[0].frames[0].imageData, PNG_BASE64);
    assert.equal(calls[0].frames[0].mimeType, 'image/png');
    assert.equal(calls[0].language, 'en');

    assert.equal(result.dropped, 1);
    assert.equal(result.guide.title, 'Save the document');
    assert.equal(result.guide.status, 'ready');
    assert.deepEqual(result.guide.steps.map((step) => step.image), ['frame-0001.png', 'frame-0003.png']);
    assert.deepEqual(await fs.readdir(path.join(store.guideDir(guide.id), 'images')).then((files) => files.sort()), ['frame-0001.png', 'frame-0003.png']);
    const listed = await store.listGuides();
    assert.equal(listed[0].stepCount, 2);
  });
});

test('guide store: too many frames, missing frames and AI failure keep the frames and give plain errors', async () => {
  await withTempDir(async (root) => {
    const { store } = makeStore(root);
    const guide = await store.startRecording({ sourceName: 'Screen 1' });
    for (let i = 0; i < 3; i += 1) {
      await store.addFrame({ id: guide.id, sig: grid(20 + i * 70), data: PNG_BASE64, width: 1280, height: 720, maxFrames: 60 });
    }
    await store.finishRecording({ id: guide.id });

    // Limit lower than the number of frames.
    const calls = [];
    await assert.rejects(store.buildSteps({ id: guide.id, provider: fakeProvider({ steps: [] }, calls), maxFrames: 2 }), (err) => {
      assert.equal(err.code, 'too_many_frames');
      assert.match(err.message, /3 frames/);
      assert.match(err.message, /limit is 2 frames/);
      return true;
    });
    assert.equal(calls.length, 0);

    // AI failure: the message says the frames are kept, and the frames are still on disk.
    await assert.rejects(
      store.buildSteps({ id: guide.id, provider: fakeProvider(new Error('Google Gemini is not available right now.')), maxFrames: 60 }),
      (err) => {
        assert.equal(err.code, 'ai_failed');
        assert.match(err.message, /frames are kept/);
        assert.match(err.message, /Press Retry/);
        return true;
      }
    );
    const afterFailure = await store.loadGuide(guide.id);
    assert.equal(afterFailure.frames.length, 3);
    assert.equal(afterFailure.steps.length, 0);
    assert.equal((await fs.readdir(path.join(store.guideDir(guide.id), 'images'))).length, 3);

    // A recording with no kept frames gives a plain message.
    const idle = await store.startRecording({ sourceName: 'Screen 2' });
    await store.finishRecording({ id: idle.id });
    await assert.rejects(store.buildSteps({ id: idle.id, provider: fakeProvider({ steps: [] }) }), /No frames were kept/);

    // Unknown guide.
    await assert.rejects(store.loadGuide('guide-20261228-103000-ffff'), (err) => err.code === 'not_found');
    await assert.rejects(store.loadGuide('../secret'), (err) => err.code === 'not_found');
  });
});

test('guide store: manual step copies the screenshot into the guide images folder', async () => {
  await withTempDir(async (root) => {
    const { store } = makeStore(root);
    const guide = await store.startRecording({ sourceName: 'Screen 1' });
    await store.finishRecording({ id: guide.id });
    const sourcePng = path.join(root, 'shot.png');
    await fs.writeFile(sourcePng, PNG_BYTES);
    const res = await store.addStep({ id: guide.id, title: 'Manual step', instruction: 'Do this by hand.', imagePath: sourcePng });
    assert.equal(res.guide.steps.length, 1);
    const step = res.guide.steps[0];
    assert.match(step.image, /^image-.*\.png$/);
    const copied = await fs.readFile(path.join(store.guideDir(guide.id), 'images', step.image));
    assert.deepEqual(copied, PNG_BYTES);

    // A file that is not an image is refused with a plain message.
    const textFile = path.join(root, 'notes.txt');
    await fs.writeFile(textFile, 'hello');
    await assert.rejects(store.addStep({ id: guide.id, title: 'Bad', instruction: 'x', imagePath: textFile }), (err) => err.code === 'unsupported_file');

    // Rename and step helpers save to disk.
    const renamed = await store.rename({ id: guide.id, title: 'My guide' });
    assert.equal(renamed.title, 'My guide');
    const moved = await store.moveStep({ id: guide.id, stepId: step.id, direction: 'up' });
    assert.equal(moved.steps.length, 1);
    const removed = await store.deleteStep({ id: guide.id, stepId: step.id });
    assert.equal(removed.steps.length, 0);
  });
});

// ---------------- Exports ----------------

test('export: HTML is one self-contained file with base64 images and escaped text', async () => {
  const guide = sampleGuide();
  const images = new Map([['frame-0001.png', PNG_BYTES], ['frame-0003.png', PNG_BYTES], ['frame-0004.png', PNG_BYTES]]);
  const html = exporters.buildGuideHtml({ ...guide, title: 'Table <tips> & tricks' }, images);
  assert.match(html, /^<!DOCTYPE html>/);
  assert.match(html, /<title>Table &lt;tips&gt; &amp; tricks<\/title>/);
  assert.match(html, /<h1>Table &lt;tips&gt; &amp; tricks<\/h1>/);
  assert.equal((html.match(/src="data:image\/png;base64,/g) || []).length, 3);
  assert.ok(html.includes(`src="data:image/png;base64,${PNG_BASE64}"`));
  assert.equal(html.includes('frame-0001.png'), false, 'no external image links');
  assert.equal(/<link|<script|https?:\/\//.test(html), false, 'no external resources');

  await withTempDir(async (root) => {
    const target = path.join(root, 'out', 'table.html');
    const result = await exporters.exportHtml(guide, images, target);
    assert.equal(result.path, target);
    const written = await fs.readFile(target, 'utf8');
    assert.ok(written.includes(`data:image/png;base64,${PNG_BASE64}`));
    assert.ok(written.includes('Open Insert'));
    assert.ok(written.includes('Click Insert.'));
  });
});

test('export: Markdown writes the .md file and an images folder next to it', async () => {
  const guide = sampleGuide();
  const images = new Map([['frame-0001.png', PNG_BYTES], ['frame-0003.png', PNG_BYTES], ['frame-0004.png', PNG_BYTES]]);
  await withTempDir(async (root) => {
    const target = path.join(root, 'Table guide.md');
    const result = await exporters.exportMarkdown(guide, images, target);
    assert.equal(result.path, target);
    const md = await fs.readFile(target, 'utf8');
    assert.match(md, /^# Make a table in Word/);
    assert.match(md, /## 1\. Open Insert/);
    assert.match(md, /!\[Open Insert\]\(Table guide-images\/frame-0001\.png\)/);
    assert.match(md, /## 3\. Fill the table/);
    const imagesDir = path.join(root, 'Table guide-images');
    assert.equal(result.imagesDir, imagesDir);
    assert.deepEqual(await fs.readdir(imagesDir).then((files) => files.sort()), ['frame-0001.png', 'frame-0003.png', 'frame-0004.png']);
    assert.deepEqual(await fs.readFile(path.join(imagesDir, 'frame-0003.png')), PNG_BYTES);
  });
});

test('export: Word document is a .docx package with the steps and screenshots', async () => {
  const guide = sampleGuide();
  const images = new Map([['frame-0001.png', PNG_BYTES], ['frame-0003.png', PNG_BYTES], ['frame-0004.png', PNG_BYTES]]);
  const buffer = await exporters.buildDocxBuffer(guide, images);
  assert.equal(buffer[0], 0x50); // "PK" zip header
  assert.equal(buffer[1], 0x4b);
  assert.ok(buffer.includes(Buffer.from('word/document.xml')));
  assert.ok(buffer.includes(Buffer.from('word/media/')));
  await withTempDir(async (root) => {
    const target = path.join(root, 'table.docx');
    const result = await exporters.exportDocx(guide, images, target);
    assert.equal(result.path, target);
    const written = await fs.readFile(target);
    assert.ok(written.length > 1000);
    assert.equal(written[0], 0x50);
  });
});

test('export: imageSize reads PNG and JPEG sizes and mime types map by extension', () => {
  assert.deepEqual(exporters.imageSize(PNG_BYTES), { width: 1, height: 1 });
  // Minimal JPEG header with a start-of-frame marker (width 320, height 200).
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0xc8, 0x01, 0x40, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
  assert.deepEqual(exporters.imageSize(jpeg), { width: 320, height: 200 });
  assert.equal(exporters.imageSize(Buffer.from('not an image')), null);
  assert.equal(exporters.mimeFor('a.png'), 'image/png');
  assert.equal(exporters.mimeFor('a.jpg'), 'image/jpeg');
  assert.equal(exporters.mimeFor('a.webp'), 'image/webp');
});

test('guide store: export needs a step, and exports the saved guide files', async () => {
  await withTempDir(async (root) => {
    const { store } = makeStore(root);
    const guide = await store.startRecording({ sourceName: 'Screen 1' });
    await store.addFrame({ id: guide.id, sig: grid(50), data: PNG_BASE64, width: 1280, height: 720, maxFrames: 60 });
    await store.finishRecording({ id: guide.id });
    await store.buildSteps({
      id: guide.id,
      provider: fakeProvider({ title: 'One step', intro: 'Intro.', steps: [{ frame: 0, title: 'Do it', instruction: 'Press the button.' }] }),
    });
    const htmlPath = path.join(root, 'out', 'one.html');
    const result = await store.exportGuide({ id: guide.id, format: 'html', targetPath: htmlPath });
    assert.equal(result.path, htmlPath);
    const html = await fs.readFile(htmlPath, 'utf8');
    assert.ok(html.includes(`data:image/png;base64,${PNG_BASE64}`));
    assert.ok(html.includes('Press the button.'));

    const mdPath = path.join(root, 'out', 'one.md');
    await store.exportGuide({ id: guide.id, format: 'markdown', targetPath: mdPath });
    assert.deepEqual(await fs.readdir(path.join(root, 'out', 'one-images')), ['frame-0001.png']);

    const empty = await store.startRecording({ sourceName: 'Screen 2' });
    await store.finishRecording({ id: empty.id });
    await assert.rejects(store.exportGuide({ id: empty.id, format: 'html', targetPath: path.join(root, 'x.html') }), /Add at least one step/);
    await assert.rejects(exporters.exportGuide({ format: 'exe', guide, images: new Map(), targetPath: 'x' }), /Unknown export format/);
  });
});

// ---------------- AI plan prompt and parsing ----------------

test('guide prompt asks for JSON steps with frame numbers and lists each frame', () => {
  const prompt = buildGuidePrompt(
    [
      { index: 0, windowTitle: 'Word' },
      { index: 1, windowTitle: 'Save "As"' },
    ],
    'en'
  );
  assert.match(prompt, /You get 2 screen frames/);
  assert.match(prompt, /Frame 1 \(window: "Word"\)/);
  assert.match(prompt, /Frame 2 \(window: "Save 'As'"\)/);
  assert.match(prompt, /JSON only/);
  assert.match(prompt, /Never invent a step/);
  assert.match(prompt, /simple English/);
  assert.match(GUIDE_SYSTEM, /simple English/);
});

test('parseGuidePlan reads fenced JSON, drops bad frames and rejects unusable answers', () => {
  const plan = parseGuidePlan(
    '```json\n{"title":"Save","intro":"How to save.","steps":[{"frame":1,"title":"Open File","instruction":"Click File."},{"frame":3,"title":"Save","instruction":"Click Save."},{"frame":7,"title":"X","instruction":"Y"}]}\n```',
    3
  );
  assert.deepEqual(plan, {
    title: 'Save',
    intro: 'How to save.',
    steps: [
      { frame: 0, title: 'Open File', instruction: 'Click File.' },
      { frame: 2, title: 'Save', instruction: 'Click Save.' },
    ],
  });

  // A model that counts frames from 0 instead of 1 is still read correctly.
  const zero = parseGuidePlan(JSON.stringify({ title: 'T', intro: '', steps: [{ frame: 0, title: 'A', instruction: 'Do A.' }, { frame: 1, title: 'B', instruction: 'Do B.' }] }), 2);
  assert.deepEqual(zero.steps.map((step) => step.frame), [0, 1]);

  // Duplicate frames are dropped; a step with no instruction is dropped.
  const dup = parseGuidePlan(JSON.stringify({ steps: [{ frame: 1, instruction: 'One.' }, { frame: 1, instruction: 'Again.' }, { frame: 2, instruction: '  ' }] }), 2);
  assert.equal(dup.steps.length, 1);
  assert.equal(dup.title, 'Guide');

  assert.throws(() => parseGuidePlan('', 2), (err) => err.code === 'ai_failed');
  assert.throws(() => parseGuidePlan('Sorry, I cannot do that.', 2), (err) => err.code === 'ai_failed');
  assert.throws(() => parseGuidePlan(JSON.stringify({ steps: [{ frame: 9, instruction: 'Out.' }] }), 2), (err) => err.code === 'ai_failed' && /did not find any clear steps/.test(err.message));
});

// ---------------- Providers: planGuide ----------------

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    arrayBuffer: async () => Buffer.from(JSON.stringify(body)),
  };
}

function fakeFetch(handler) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    return handler(url, init, calls.length);
  };
  impl.calls = calls;
  return impl;
}

const GEMINI_SETTINGS = {
  provider: 'gemini',
  openai: { apiKey: '' },
  gemini: { apiKey: 'gm-test', chatModel: 'gemini-3.8-flash', imageModel: 'gemini-nano-banana-2.1' },
};

const OPENAI_SETTINGS = {
  provider: 'openai',
  openai: { apiKey: 'sk-test', chatModel: 'gpt-6.2-sol', imageModel: 'gpt-image-2.6-flare' },
  gemini: { apiKey: '' },
};

const PLAN_FRAMES = [
  { index: 0, windowTitle: 'Word', imageData: 'AAAA', mimeType: 'image/png' },
  { index: 1, windowTitle: 'Excel', imageData: 'BBBB', mimeType: 'image/png' },
];

const PLAN_JSON = JSON.stringify({
  title: 'Copy the table',
  intro: 'Move a table from Word to Excel.',
  steps: [
    { frame: 1, title: 'Copy the table', instruction: 'Select the table in Word and press Ctrl+C.' },
    { frame: 2, title: 'Paste it', instruction: 'Go to Excel and press Ctrl+V.' },
  ],
});

test('gemini planGuide sends each frame as an image part with the prompt and parses the plan', async () => {
  const fetchImpl = fakeFetch(() => jsonResponse({ steps: [{ type: 'model_output', content: [{ type: 'text', text: PLAN_JSON }] }] }));
  const provider = createProvider(GEMINI_SETTINGS, { fetchImpl });
  const plan = await provider.planGuide({ frames: PLAN_FRAMES, language: 'en' });
  assert.equal(plan.title, 'Copy the table');
  assert.deepEqual(plan.steps.map((step) => step.frame), [0, 1]);

  const call = fetchImpl.calls[0];
  assert.equal(call.url, 'https://generativelanguage.googleapis.com/v1beta/interactions');
  assert.equal(call.init.headers['x-goog-api-key'], 'gm-test');
  const body = JSON.parse(call.init.body);
  assert.equal(body.model, 'gemini-3.8-flash');
  assert.equal(body.store, false);
  assert.equal(body.system_instruction, GUIDE_SYSTEM);
  assert.deepEqual(body.input[0], { type: 'text', text: buildGuidePrompt(PLAN_FRAMES, 'en') });
  assert.deepEqual(body.input[1], { type: 'text', text: 'Frame 1 (window: "Word")' });
  assert.deepEqual(body.input[2], { type: 'image', mime_type: 'image/png', data: 'AAAA' });
  assert.deepEqual(body.input[3], { type: 'text', text: 'Frame 2 (window: "Excel")' });
  assert.deepEqual(body.input[4], { type: 'image', mime_type: 'image/png', data: 'BBBB' });
});

test('openai planGuide sends frames as data URLs with the guide prompt and parses the plan', async () => {
  const fetchImpl = fakeFetch(() => jsonResponse({ choices: [{ message: { role: 'assistant', content: PLAN_JSON } }] }));
  const provider = createProvider(OPENAI_SETTINGS, { fetchImpl });
  const plan = await provider.planGuide({ frames: PLAN_FRAMES, language: 'sv' });
  assert.equal(plan.intro, 'Move a table from Word to Excel.');
  assert.equal(plan.steps.length, 2);

  const call = fetchImpl.calls[0];
  assert.equal(call.url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(call.init.headers.Authorization, 'Bearer sk-test');
  const body = JSON.parse(call.init.body);
  assert.equal(body.model, 'gpt-6.2-sol');
  assert.equal(body.messages[0].role, 'system');
  assert.equal(body.messages[0].content, GUIDE_SYSTEM);
  const content = body.messages[1].content;
  assert.equal(content[0].text, buildGuidePrompt(PLAN_FRAMES, 'sv'));
  assert.match(content[0].text, /Swedish/);
  assert.equal(content[2].type, 'image_url');
  assert.equal(content[2].image_url.url, 'data:image/png;base64,AAAA');
  assert.equal(content[3].text, 'Frame 2 (window: "Excel")');
  assert.equal(content[4].image_url.url, 'data:image/png;base64,BBBB');
});

test('planGuide: no frames, missing key and unreadable answers give plain errors', async () => {
  const fetchImpl = fakeFetch(() => jsonResponse({}));
  const gemini = createProvider(GEMINI_SETTINGS, { fetchImpl });
  await assert.rejects(gemini.planGuide({ frames: [] }), (err) => err.code === 'ai_failed');
  assert.equal(fetchImpl.calls.length, 0);

  const noKey = createProvider({ provider: 'gemini', gemini: { apiKey: '' } }, { fetchImpl });
  await assert.rejects(noKey.planGuide({ frames: PLAN_FRAMES }), (err) => err.code === 'missing_key');

  const garbage = createProvider(GEMINI_SETTINGS, { fetchImpl: fakeFetch(() => jsonResponse({ output_text: 'I cannot help with that.' })) });
  await assert.rejects(garbage.planGuide({ frames: PLAN_FRAMES }), (err) => err.code === 'ai_failed');

  // A broken HTTP reply from the provider maps to a plain error, not a crash.
  const denied = createProvider(GEMINI_SETTINGS, { fetchImpl: fakeFetch(() => jsonResponse({ error: { code: 'permission_denied', message: 'The Gemini API free tier is not available for this project. To use the Gemini API, please set up billing to upgrade to the paid tier.' } }, 403)) });
  await assert.rejects(denied.planGuide({ frames: PLAN_FRAMES }), (err) => err.code === 'rate_limit' && /billing/i.test(err.message));
});

// ---------------- Categories ----------------

test('guide model: category names are trimmed, spaces are collapsed and empty means Uncategorized', () => {
  const guide = model.normalizeGuide({ category: '  Office   work  ' });
  assert.equal(guide.category, 'Office work');
  assert.equal(model.normalizeGuide({}).category, '');

  const saved = model.saveEdits(guide, { title: 'Same title', category: undefined });
  assert.equal(saved.category, 'Office work');
  assert.equal(model.saveEdits(guide, { title: 'New title', category: '  Windows  ' }).category, 'Windows');
  assert.equal(model.saveEdits(guide, { title: 'New title', category: '' }).category, '');
});

test('guide store: add, rename and delete categories; guides keep, move or clear their category', async () => {
  await withTempDir(async (root) => {
    const { store } = makeStore(root);
    assert.deepEqual(await store.listCategories(), []);

    await assert.rejects(store.addCategory({ name: '   ' }), /category name first/i);
    assert.deepEqual(await store.addCategory({ name: ' Office ' }), ['Office']);
    await assert.rejects(store.addCategory({ name: 'office' }), /already exists/i);
    assert.deepEqual(await store.addCategory({ name: 'Windows' }), ['Office', 'Windows']);

    const first = await store.startRecording({ sourceName: 'Screen 1' });
    await store.finishRecording({ id: first.id });
    const second = await store.startRecording({ sourceName: 'Screen 2' });
    await store.finishRecording({ id: second.id });

    const assigned = await store.setCategory({ id: first.id, category: 'Office' });
    assert.equal(assigned.category, 'Office');
    await assert.rejects(store.setCategory({ id: second.id, category: 'Missing' }), /no longer exists/i);

    const list = await store.listGuides();
    assert.equal(list.find((item) => item.id === first.id).category, 'Office');
    assert.equal(list.find((item) => item.id === second.id).category, '');

    // Saving edits keeps the category when it is not sent, and accepts a valid category.
    const kept = await store.saveEdits({ id: first.id, title: 'First', intro: '', steps: [], category: undefined });
    assert.equal(kept.category, 'Office');
    const moved = await store.saveEdits({ id: second.id, title: 'Second', intro: '', steps: [], category: 'Office' });
    assert.equal(moved.category, 'Office');
    await assert.rejects(store.saveEdits({ id: first.id, title: 'First', intro: '', steps: [], category: 'Missing' }), /no longer exists/i);

    // Rename a category: its guides move to the new name.
    assert.deepEqual(await store.renameCategory({ from: 'Office', to: 'Admin' }), ['Admin', 'Windows']);
    assert.equal((await store.loadGuide(first.id)).category, 'Admin');
    assert.equal((await store.loadGuide(second.id)).category, 'Admin');
    await assert.rejects(store.renameCategory({ from: 'Admin', to: 'windows' }), /already exists/i);
    await assert.rejects(store.renameCategory({ from: 'Missing', to: 'Other' }), (err) => err.code === 'not_found');

    // Delete a category: its guides become Uncategorized.
    assert.deepEqual(await store.deleteCategory({ name: 'Admin' }), ['Windows']);
    assert.equal((await store.loadGuide(first.id)).category, '');
    assert.equal((await store.loadGuide(second.id)).category, '');
    await assert.rejects(store.deleteCategory({ name: 'Admin' }), (err) => err.code === 'not_found');

    // Categories survive a reload from disk.
    const reloaded = createGuideStore({ guidesDir: store.guidesDir, deps: { createWindowTitleWatcher: fakeWatcherFactory() } });
    assert.deepEqual(await reloaded.listCategories(), ['Windows']);
  });
});

// ---------------- Settings and paths ----------------

test('settings: screen capture defaults are 1280 px wide and 60 frames per guide', () => {
  const defaults = normalizeSettings(null);
  assert.deepEqual(defaults.capture, { frameWidth: 1280, maxFrames: 60 });
  assert.deepEqual(CAPTURE_WIDTHS, [640, 960, 1280, 1920]);

  assert.deepEqual(normalizeSettings({ capture: { frameWidth: 1920, maxFrames: 1000 } }).capture, { frameWidth: 1920, maxFrames: 300 });
  assert.deepEqual(normalizeSettings({ capture: { frameWidth: 960, maxFrames: 1 } }).capture, { frameWidth: 960, maxFrames: 5 });
  assert.deepEqual(normalizeSettings({ capture: { frameWidth: 999, maxFrames: 'abc' } }).capture, { frameWidth: 1280, maxFrames: 60 });
  assert.deepEqual(normalizeSettings({ capture: 'big' }).capture, { frameWidth: 1280, maxFrames: 60 });
});

test('paths: guides live in AutomataData/Guides beside the app', () => {
  const dirs = getAppDirs({ isPackaged: true, execPath: '/usb/Automata/Automata.exe', env: {}, devRoot: '/dev/root' });
  assert.equal(dirs.guidesDir, path.join('/usb/Automata', 'AutomataData', 'Guides'));
  assert.ok(!dirs.guidesDir.toLowerCase().includes('appdata'));
});

test('window title watcher: no helper on other systems, and a helper reports titles on Windows', () => {
  const { createWindowTitleWatcher } = require('../src/main/windowTitle');
  const linux = createWindowTitleWatcher({ platform: 'linux', spawnImpl: () => { throw new Error('must not spawn'); } });
  assert.equal(linux.getTitle(), '');
  linux.stop();

  const spawned = [];
  const watcher = createWindowTitleWatcher({
    platform: 'win32',
    spawnImpl: (command, args) => {
      const handlers = {};
      const child = {
        stdout: {
          setEncoding() {},
          on(name, fn) {
            handlers[name] = fn;
          },
        },
        on(name, fn) {
          handlers[`child:${name}`] = fn;
        },
        kill() {
          child.killed = true;
        },
        emitStdout(text) {
          handlers.data(text);
        },
      };
      spawned.push({ command, args });
      return child;
    },
  });
  assert.equal(spawned[0].command, 'powershell.exe');
  assert.match(spawned[0].args[spawned[0].args.length - 1], /GetForegroundWindow/);
  assert.equal(watcher.getTitle(), '');
  watcher.child = null;
  assert.equal(typeof watcher.stop, 'function');
});
