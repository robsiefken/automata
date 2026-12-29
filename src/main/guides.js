'use strict';

// Guide store: one folder per guide in AutomataData/Guides.
//
//   Guides/<guide-id>/
//     guide.json          title, intro, frames, steps
//     images/             kept frames and manual screenshots (PNG)
//     video.webm          the recording of the same session (for voice narration later)
//
// The folder is self-contained, so guides move with the USB drive.

const fs = require('node:fs/promises');
const path = require('node:path');
const { AiError, fileTooBig, unsupportedFile } = require('./providers/errors');
const model = require('./guideModel');
const { createWindowTitleWatcher } = require('./windowTitle');
const exporters = require('./export');

const GUIDE_ID_RE = /^guide-[0-9]{8}-[0-9]{6}-[0-9a-f]{4}$/;
const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.gif'];
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MIME_BY_EXT = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };

async function exists(target) {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

async function writeJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(value, null, 2), 'utf8');
  await fs.rename(tmp, file);
}

function createGuideStore({ guidesDir, deps = {} }) {
  const watcherFactory = deps.createWindowTitleWatcher || createWindowTitleWatcher;
  const now = deps.now || (() => new Date());
  const convertToPng = deps.convertToPng || defaultConvertToPng;

  let recording = null; // { id, watcher, lastSig, framesKept }
  const videoChains = new Map();

  function checkId(id) {
    const value = String(id || '');
    if (!GUIDE_ID_RE.test(value)) throw new AiError('not_found', 'That guide could not be found. It may have been deleted.');
    return value;
  }

  const guideDir = (id) => path.join(guidesDir, checkId(id));
  const guideFile = (id) => path.join(guideDir(id), 'guide.json');
  const imagesDir = (id) => path.join(guideDir(id), 'images');
  const categoriesFile = path.join(guidesDir, 'categories.json');

  // ---------- Categories ----------

  async function readCategories() {
    let raw;
    try {
      raw = JSON.parse(await fs.readFile(categoriesFile, 'utf8'));
    } catch {
      return [];
    }
    const source = Array.isArray(raw) ? raw : raw && Array.isArray(raw.categories) ? raw.categories : [];
    const seen = new Set();
    const list = [];
    for (const item of source) {
      const name = model.cleanCategory(item);
      if (!name) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      list.push(name);
    }
    return list;
  }

  async function writeCategories(list) {
    await writeJson(categoriesFile, { categories: list });
    return list;
  }

  function cleanCategoryName(value) {
    const name = model.cleanCategory(value);
    if (!name) throw new AiError('error', 'Write a category name first.');
    return name;
  }

  /** Rewrite the guides that match, keeping their updatedAt value. */
  async function rewriteGuides(match, change) {
    await fs.mkdir(guidesDir, { recursive: true });
    const entries = await fs.readdir(guidesDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory() || !GUIDE_ID_RE.test(entry.name)) continue;
      let raw;
      try {
        raw = JSON.parse(await fs.readFile(path.join(guidesDir, entry.name, 'guide.json'), 'utf8'));
      } catch {
        continue;
      }
      const guide = model.normalizeGuide(raw);
      if (!match(guide)) continue;
      await writeJson(guideFile(guide.id), model.normalizeGuide(change(guide)));
    }
  }

  async function listCategories() {
    return readCategories();
  }

  async function addCategory({ name } = {}) {
    const clean = cleanCategoryName(name);
    const list = await readCategories();
    if (list.some((item) => item.toLowerCase() === clean.toLowerCase())) {
      throw new AiError('error', `The category "${clean}" already exists.`);
    }
    return writeCategories([...list, clean]);
  }

  async function renameCategory({ from, to } = {}) {
    const oldName = model.cleanCategory(from);
    const newName = cleanCategoryName(to);
    const list = await readCategories();
    const index = list.indexOf(oldName);
    if (index < 0) throw new AiError('not_found', 'That category could not be found. It may have been deleted.');
    if (list.some((item, i) => i !== index && item.toLowerCase() === newName.toLowerCase())) {
      throw new AiError('error', `The category "${newName}" already exists.`);
    }
    if (oldName === newName) return list;
    list[index] = newName;
    const saved = await writeCategories(list);
    await rewriteGuides(
      (guide) => guide.category === oldName,
      (guide) => ({ ...guide, category: newName })
    );
    return saved;
  }

  async function deleteCategory({ name } = {}) {
    const target = model.cleanCategory(name);
    const list = await readCategories();
    if (!list.includes(target)) throw new AiError('not_found', 'That category could not be found. It may have been deleted.');
    const saved = await writeCategories(list.filter((item) => item !== target));
    await rewriteGuides(
      (guide) => guide.category === target,
      (guide) => ({ ...guide, category: '' })
    );
    return saved;
  }

  async function setCategory({ id, category } = {}) {
    const clean = model.cleanCategory(category);
    if (clean) {
      const list = await readCategories();
      if (!list.includes(clean)) throw new AiError('error', 'That category no longer exists. Choose another category.');
    }
    const guide = await loadGuide(id);
    guide.category = clean;
    // A category change does not change the order of the guide list.
    await writeJson(guideFile(guide.id), model.normalizeGuide(guide));
    return guide;
  }

  async function loadGuide(id) {
    let raw;
    try {
      raw = JSON.parse(await fs.readFile(guideFile(id), 'utf8'));
    } catch {
      throw new AiError('not_found', 'That guide could not be found. It may have been deleted.');
    }
    return model.normalizeGuide(raw);
  }

  async function saveGuide(guide) {
    const value = model.normalizeGuide({ ...guide, updatedAt: now().toISOString() });
    await writeJson(guideFile(value.id), value);
    return value;
  }

  async function listGuides() {
    await fs.mkdir(guidesDir, { recursive: true });
    const entries = await fs.readdir(guidesDir, { withFileTypes: true }).catch(() => []);
    const list = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !GUIDE_ID_RE.test(entry.name)) continue;
      try {
        const raw = JSON.parse(await fs.readFile(path.join(guidesDir, entry.name, 'guide.json'), 'utf8'));
        const guide = model.normalizeGuide(raw);
        if (guide.status === 'recording') continue; // a live or broken recording is not listed
        list.push({
          id: guide.id,
          title: guide.title,
          intro: guide.intro,
          category: guide.category,
          status: guide.status,
          stepCount: guide.steps.length,
          frameCount: guide.frames.length,
          hasVideo: Boolean(guide.video),
          createdAt: guide.createdAt,
          updatedAt: guide.updatedAt,
        });
      } catch {
        // Skip folders that are not valid guides.
      }
    }
    list.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    return list;
  }

  async function deleteGuide(id) {
    if (recording && recording.id === id) {
      throw new AiError('error', 'Stop the recording before you delete this guide.');
    }
    const dir = guideDir(id);
    if (!(await exists(path.join(dir, 'guide.json')))) {
      throw new AiError('not_found', 'That guide could not be found. It may have been deleted.');
    }
    await fs.rm(dir, { recursive: true, force: true });
    videoChains.delete(id);
    return { id };
  }

  // ---------- Recording ----------

  async function startRecording({ sourceName } = {}) {
    if (recording) throw new AiError('error', 'A recording is already running. Stop it first.');
    const date = now();
    let id = model.makeId('guide', date);
    let attempt = 0;
    while (await exists(path.join(guidesDir, id))) {
      attempt += 1;
      id = model.makeId('guide', date, Math.random);
      if (attempt > 20) throw new AiError('error', 'Could not create a new guide folder. Try again.');
    }
    const guide = model.newGuide({ id, sourceName: sourceName || 'Screen', now: date });
    await fs.mkdir(imagesDir(id), { recursive: true });
    await writeJson(guideFile(id), guide);
    recording = { id, watcher: watcherFactory(), lastSig: null, framesKept: 0 };
    return guide;
  }

  /**
   * Offer a frame from the renderer. The frame is saved only when the signature
   * shows a big enough change; the active window title is stored with it.
   */
  async function addFrame({ id, sig, data, width, height, maxFrames }) {
    if (!recording || recording.id !== id) throw new AiError('error', 'The recording is not active.');
    if (!model.frameChanged(recording.lastSig, sig)) {
      return { kept: false, count: recording.framesKept, limitReached: false };
    }
    if (recording.framesKept >= maxFrames) {
      return { kept: false, count: recording.framesKept, limitReached: true };
    }
    const guide = await loadGuide(id);
    const file = `frame-${String(guide.frames.length + 1).padStart(4, '0')}.png`;
    const bytes = Buffer.from(String(data || ''), 'base64');
    if (bytes.length === 0) throw new AiError('screen_capture_failed', 'Screen capture failed. The frame was empty.');
    await fs.writeFile(path.join(imagesDir(id), file), bytes);
    guide.frames.push({
      file,
      windowTitle: String(recording.watcher.getTitle() || '').slice(0, 200),
      capturedAt: now().toISOString(),
      width: Number(width) || 0,
      height: Number(height) || 0,
    });
    const saved = await saveGuide(guide);
    recording.lastSig = Array.isArray(sig) ? sig.slice() : null;
    recording.framesKept = saved.frames.length;
    return { kept: true, count: recording.framesKept, limitReached: recording.framesKept >= maxFrames, file };
  }

  /** Add a piece of the video recording. Pieces are written in order. */
  function appendVideoChunk({ id, data } = {}) {
    const guideId = checkId(id);
    const dir = path.join(guidesDir, guideId);
    const previous = videoChains.get(guideId) || Promise.resolve();
    const next = previous
      .then(async () => {
        // Do not recreate the folder if the recording was canceled.
        if (!(await exists(path.join(dir, 'guide.json')))) return;
        await fs.appendFile(path.join(dir, 'video.webm.part'), Buffer.from(String(data || ''), 'base64'));
      })
      .catch(() => {});
    videoChains.set(guideId, next);
    return next;
  }

  /** Stop the recording helpers, finish the video file and return the guide. */
  async function finishRecording({ id } = {}) {
    checkId(id);
    if (recording && recording.id === id) {
      recording.watcher.stop();
      recording = null;
    }
    await (videoChains.get(id) || Promise.resolve());
    videoChains.delete(id);
    const part = path.join(guideDir(id), 'video.webm.part');
    const final = path.join(guideDir(id), 'video.webm');
    if (await exists(part)) {
      const stat = await fs.stat(part);
      if (stat.size > 0) await fs.rename(part, final);
      else await fs.rm(part, { force: true });
    }
    const guide = await loadGuide(id);
    guide.video = (await exists(final)) ? 'video.webm' : '';
    guide.status = guide.steps.length > 0 ? 'ready' : 'draft';
    return saveGuide(guide);
  }

  async function cancelRecording({ id } = {}) {
    checkId(id);
    if (recording && recording.id === id) {
      recording.watcher.stop();
      recording = null;
    }
    videoChains.delete(id);
    await fs.rm(guideDir(id), { recursive: true, force: true });
    return { id };
  }

  // ---------- Build steps with the AI provider ----------

  async function buildSteps({ id, provider, language = 'en', maxFrames = 60 } = {}) {
    const guide = await loadGuide(id);
    if (guide.frames.length === 0) {
      throw new AiError('ai_failed', 'No frames were kept in this recording. Record again and change something on screen.');
    }
    if (guide.frames.length > maxFrames) {
      throw new AiError(
        'too_many_frames',
        `This guide has ${guide.frames.length} frames, but the limit is ${maxFrames} frames per guide. Raise the limit in Settings or record a shorter guide. The frames are kept.`
      );
    }

    const frames = [];
    for (let index = 0; index < guide.frames.length; index += 1) {
      const frame = guide.frames[index];
      let data;
      try {
        data = await fs.readFile(path.join(imagesDir(id), frame.file));
      } catch {
        throw new AiError('ai_failed', `The frame file "${frame.file}" is missing. The other frames are kept.`);
      }
      frames.push({ index, windowTitle: frame.windowTitle || '', imageData: data.toString('base64'), mimeType: 'image/png' });
    }

    let plan;
    try {
      plan = await provider.planGuide({ frames, language });
    } catch (err) {
      const error = err instanceof AiError ? err : new AiError('ai_failed', 'The AI could not build the steps from the frames.');
      error.message = `${error.message} The frames are kept. Press Retry to try again.`;
      throw error;
    }

    const applied = model.applyPlan(guide, plan, { now: now() });
    for (const file of applied.dropped) {
      await fs.rm(path.join(imagesDir(id), file), { force: true });
    }
    const saved = await saveGuide(applied.guide);
    return { guide: saved, dropped: applied.dropped.length };
  }

  // ---------- Editing ----------

  async function mutate(id, change) {
    const guide = await loadGuide(id);
    return saveGuide(change(guide));
  }

  async function saveEdits({ id, title, intro, steps, category } = {}) {
    let nextCategory;
    if (category !== undefined) {
      nextCategory = model.cleanCategory(category);
      if (nextCategory) {
        const list = await readCategories();
        if (!list.includes(nextCategory)) throw new AiError('error', 'That category no longer exists. Choose another category.');
      }
    }
    return mutate(id, (guide) => model.saveEdits(guide, { title, intro, steps, category: nextCategory }));
  }
  const rename = ({ id, title }) => mutate(id, (guide) => model.updateGuideText(guide, { title, intro: guide.intro }));
  const updateStep = ({ id, stepId, title, instruction }) => mutate(id, (guide) => model.updateStep(guide, stepId, { title, instruction }));
  const deleteStep = ({ id, stepId }) => mutate(id, (guide) => model.deleteStep(guide, stepId));
  const moveStep = ({ id, stepId, direction }) => mutate(id, (guide) => model.moveStep(guide, stepId, direction));

  async function copyImageIntoGuide(id, sourcePath) {
    const ext = path.extname(String(sourcePath || '')).toLowerCase();
    const name = path.basename(String(sourcePath || ''));
    if (!IMAGE_EXTS.includes(ext)) throw unsupportedFile(ext.replace('.', ''), 'png, jpg, jpeg, webp, gif');
    let stat;
    try {
      stat = await fs.stat(sourcePath);
    } catch {
      throw new AiError('file_not_found', `The image "${name}" could not be opened. It may have been moved or deleted.`);
    }
    if (stat.size > MAX_IMAGE_BYTES) throw fileTooBig(name, stat.size, MAX_IMAGE_BYTES);
    const buffer = await fs.readFile(sourcePath);
    const stamp = `${Date.now()}-${Math.floor(Math.random() * 0xffff).toString(16).padStart(4, '0')}`;

    if (ext !== '.png') {
      // Store every guide image as PNG so all export formats can use it.
      try {
        const png = await convertToPng(buffer);
        if (png && png.length > 0) {
          const file = `image-${stamp}.png`;
          await fs.mkdir(imagesDir(id), { recursive: true });
          await fs.writeFile(path.join(imagesDir(id), file), png);
          return file;
        }
      } catch {
        // Fall back to the original file below.
      }
    }
    const file = `image-${stamp}${ext}`;
    await fs.mkdir(imagesDir(id), { recursive: true });
    await fs.writeFile(path.join(imagesDir(id), file), buffer);
    return file;
  }

  async function addStep({ id, title, instruction, imagePath } = {}) {
    const guide = await loadGuide(id);
    let image = '';
    if (imagePath) image = await copyImageIntoGuide(id, imagePath);
    const result = model.addStep(guide, { title, instruction, image });
    const saved = await saveGuide(result.guide);
    return { guide: saved, stepId: result.step.id };
  }

  // ---------- Files for the UI and export ----------

  async function getImage({ id, file } = {}) {
    const name = String(file || '');
    if (!/^[\w.-]+\.(png|jpg|jpeg|webp|gif)$/.test(name) || name.includes('..')) {
      throw new AiError('not_found', 'That image could not be found.');
    }
    let buffer;
    try {
      buffer = await fs.readFile(path.join(imagesDir(id), name));
    } catch {
      throw new AiError('not_found', 'That image could not be found.');
    }
    const mime = MIME_BY_EXT[path.extname(name).toLowerCase()] || 'image/png';
    return { dataUrl: `data:${mime};base64,${buffer.toString('base64')}`, file: name };
  }

  async function getVideo({ id } = {}) {
    const guide = await loadGuide(id);
    if (!guide.video) throw new AiError('not_found', 'This guide has no video recording.');
    let buffer;
    try {
      buffer = await fs.readFile(path.join(guideDir(id), guide.video));
    } catch {
      throw new AiError('not_found', 'The video file for this guide could not be found.');
    }
    return { dataUrl: `data:video/webm;base64,${buffer.toString('base64')}` };
  }

  async function readImages(guide) {
    const images = new Map();
    for (const step of guide.steps || []) {
      if (!step.image || images.has(step.image)) continue;
      try {
        images.set(step.image, await fs.readFile(path.join(imagesDir(guide.id), step.image)));
      } catch {
        // A missing image is skipped; the text still exports.
      }
    }
    return images;
  }

  async function exportGuide({ id, format, targetPath, tempDir }) {
    const guide = await loadGuide(id);
    if (guide.steps.length === 0) {
      throw new AiError('error', 'Add at least one step before you export.');
    }
    const images = await readImages(guide);
    return exporters.exportGuide({
      format,
      guide,
      images,
      targetPath,
      tempDir: tempDir || guideDir(id),
    });
  }

  return {
    guidesDir,
    guideDir,
    listGuides,
    listCategories,
    addCategory,
    renameCategory,
    deleteCategory,
    setCategory,
    loadGuide,
    saveGuide,
    deleteGuide,
    startRecording,
    addFrame,
    appendVideoChunk,
    finishRecording,
    cancelRecording,
    buildSteps,
    saveEdits,
    rename,
    updateStep,
    deleteStep,
    moveStep,
    addStep,
    getImage,
    getVideo,
    readImages,
    exportGuide,
    isRecording: () => Boolean(recording),
  };
}

/** Convert an image buffer to PNG with Electron's nativeImage. Returns null when not available. */
async function defaultConvertToPng(buffer) {
  try {
    const electron = require('electron');
    const image = electron.nativeImage;
    if (!image || typeof image.createFromBuffer !== 'function') return null;
    const raster = image.createFromBuffer(buffer);
    if (!raster || raster.isEmpty()) return null;
    return raster.toPNG();
  } catch {
    return null;
  }
}

module.exports = { createGuideStore, GUIDE_ID_RE, IMAGE_EXTS, MAX_IMAGE_BYTES };
