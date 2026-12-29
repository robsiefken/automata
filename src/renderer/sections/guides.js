// Guides: record the screen while Rob does a task, keep frames when the screen
// changes, send them to the AI provider for steps, edit the steps, and export
// the guide as HTML, Markdown, PDF or Word.

import { el, clear, sectionHead, setStatus, errorMessage } from '../ui.js';
import { blobToBase64, formatClock } from '../voice.js';
import { createNarrator } from '../speech.js';
import { buildNarrationSegments, estimateSpeechSeconds, SEGMENT_PAUSE_MS } from '../narration.js';

const CAPTURE_INTERVAL_MS = 1500; // capture about every 1.5 seconds
const GRID_W = 96;
const GRID_H = 54;
const EXPORT_OPTIONS = [
  { value: 'html', label: 'HTML web page (.html)' },
  { value: 'markdown', label: 'Markdown (.md + images folder)' },
  { value: 'pdf', label: 'PDF (.pdf)' },
  { value: 'docx', label: 'Word document (.docx)' },
];

// ---------- Module state (kept while the app is open; recording survives section switches) ----------

let currentRoot = null;
let uiTimer = null;
let view = { name: 'list' }; // list | record | building | build-failed | editor

let recording = null; // { id, sourceName, startedAt, framesKept, limitReached, captureWidth, stream, mediaRecorder, video, canvas, sigCanvas, tickTimer, stopping, lastError }

let guidesList = null;
let listError = '';
let renaming = null; // { id, value }
let categoriesList = [];
let categoryFilter = null; // null = all guides, '' = Uncategorized, or a category name
let categoriesOpen = false;
let categoryError = '';
let newCategoryName = '';
let editingCategory = null; // { from, value }

let sources = null;
let sourcesError = '';
let sourcesLoading = false;
let selectedSourceId = '';

let guide = null; // guide shown in the editor or the build-failed view
let dirty = false;
let saveTimer = null;
let editorStatus = { message: '', type: '' };
let editorStatusNode = null;
let flash = null;
let exportFormat = 'html';
let manual = { title: '', instruction: '', imagePath: '', imageName: '' };
let manualImageLabel = null;

const narrator = createNarrator();
let narration = null; // { segments, panel, voice, index, video, current, timer } while narration runs

const imageCache = new Map();

// ---------- Helpers ----------

function appendAll(parent, ...nodes) {
  for (const node of nodes) {
    if (node === null || node === undefined || node === false) continue;
    parent.append(node);
  }
}

function formatDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return date.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return date.toISOString().slice(0, 16).replace('T', ' ');
  }
}

function videoMime() {
  if (!window.MediaRecorder || typeof window.MediaRecorder.isTypeSupported !== 'function') return '';
  for (const type of ['video/webm;codecs=vp8', 'video/webm;codecs=vp9', 'video/webm']) {
    if (window.MediaRecorder.isTypeSupported(type)) return type;
  }
  return '';
}

function screenErrorMessage(err) {
  const name = (err && err.name) || '';
  if (['NotAllowedError', 'PermissionDeniedError', 'SecurityError', 'NotFoundError', 'DevicesNotFoundError', 'OverconstrainedError'].includes(name)) {
    return 'Screen capture is not allowed, or the screen or window was not found. Check Windows screen capture permissions and try again.';
  }
  return 'Screen capture failed. Try again, or choose another screen or window.';
}

async function loadImageInto(id, file, img) {
  const key = `${id}/${file}`;
  try {
    let url = imageCache.get(key);
    if (!url) {
      const res = await window.desk.guides.image({ id, file });
      url = res.dataUrl;
      imageCache.set(key, url);
    }
    img.src = url;
  } catch {
    img.alt = 'The image could not be loaded.';
  }
}

// ---------- Recording (runs without the UI, so it continues in other sections) ----------

// Take one picture about every 1.5 seconds. A tick never starts while the
// previous one is still being saved (a slow USB disk can take longer than that).
async function captureTick() {
  const rec = recording;
  if (!rec || rec.stopping || rec.busy) return;
  rec.busy = true;
  try {
    await captureFrame(rec);
  } finally {
    rec.busy = false;
  }
}

async function captureFrame(rec) {
  if (rec.stopping) return;
  const video = rec.video;
  if (!video.videoWidth || !video.videoHeight) return;
  try {
    const width = Math.max(1, Math.min(rec.captureWidth, video.videoWidth));
    const height = Math.max(1, Math.round((video.videoHeight / video.videoWidth) * width));

    if (!rec.canvas) rec.canvas = document.createElement('canvas');
    const canvas = rec.canvas;
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(video, 0, 0, width, height);

    if (!rec.sigCanvas) rec.sigCanvas = document.createElement('canvas');
    const sigCanvas = rec.sigCanvas;
    sigCanvas.width = GRID_W;
    sigCanvas.height = GRID_H;
    const sctx = sigCanvas.getContext('2d', { willReadFrequently: true });
    sctx.drawImage(video, 0, 0, GRID_W, GRID_H);
    const pixels = sctx.getImageData(0, 0, GRID_W, GRID_H).data;
    const sig = new Array(GRID_W * GRID_H);
    for (let i = 0, p = 0; i < sig.length; i += 1, p += 4) {
      sig[i] = Math.round(0.299 * pixels[p] + 0.587 * pixels[p + 1] + 0.114 * pixels[p + 2]);
    }

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) return;
    const data = await blobToBase64(blob);
    if (recording !== rec) return;

    const res = await window.desk.guides.frame({ id: rec.id, sig, data, width, height });
    if (recording !== rec) return;
    if (res.kept) {
      rec.framesKept = res.count;
      updateRecordingBar();
    }
    if (res.limitReached && !rec.limitReached) {
      rec.limitReached = true;
      updateRecordingBar();
      finishRecordingSession({ autoStopped: true }).catch(() => {});
    }
  } catch (err) {
    rec.lastError = errorMessage(err);
    updateRecordingBar();
  }
}

async function startRecordingSession(source, frameWidth) {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        mandatory: {
          chromeMediaSource: 'desktop',
          chromeMediaSourceId: source.id,
          maxWidth: frameWidth,
          maxHeight: frameWidth,
          maxFrameRate: 15,
        },
      },
    });
  } catch (err) {
    const error = new Error(screenErrorMessage(err));
    error.code = 'screen';
    throw error;
  }

  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  try {
    await video.play();
  } catch {
    // The picture may still arrive.
  }

  const started = performance.now();
  while (!video.videoWidth && performance.now() - started < 6000) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const stopStream = () => {
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        // Ignore.
      }
    }
  };
  if (!video.videoWidth) {
    stopStream();
    const error = new Error('Screen capture failed. The screen or window did not send a picture. Try another screen or window.');
    error.code = 'screen_capture_failed';
    throw error;
  }

  let created;
  try {
    created = await window.desk.guides.start({ sourceName: source.name });
  } catch (err) {
    stopStream();
    throw err;
  }

  const mime = videoMime();
  let mediaRecorder;
  try {
    mediaRecorder = mime ? new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 1500000 }) : new MediaRecorder(stream);
  } catch {
    try {
      mediaRecorder = new MediaRecorder(stream);
    } catch {
      mediaRecorder = null;
    }
  }
  if (mediaRecorder) {
    const chunkChain = { promise: Promise.resolve() };
    mediaRecorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        const blob = event.data;
        chunkChain.promise = chunkChain.promise
          .then(() => blobToBase64(blob))
          .then((data) => window.desk.guides.videoChunk({ id: created.id, data }))
          .catch(() => {});
      }
    };
    try {
      mediaRecorder.start(2000);
    } catch {
      // The frames still work without the video.
    }
  }

  recording = {
    id: created.id,
    sourceName: source.name,
    startedAt: performance.now(),
    framesKept: 0,
    limitReached: false,
    captureWidth: frameWidth,
    stream,
    mediaRecorder,
    chunkChain,
    video,
    canvas: null,
    sigCanvas: null,
    tickTimer: null,
    busy: false,
    stopping: false,
    lastError: '',
  };
  document.title = '● Recording guide – Automata';
  recording.tickTimer = setInterval(() => {
    captureTick().catch(() => {});
  }, CAPTURE_INTERVAL_MS);
  setTimeout(() => {
    captureTick().catch(() => {});
  }, 700);

  view = { name: 'record' };
  renderGuides();
}

async function finishRecordingSession({ autoStopped = false } = {}) {
  const rec = recording;
  if (!rec || rec.stopping) return;
  rec.stopping = true;
  clearInterval(rec.tickTimer);
  document.title = 'Automata';

  try {
    if (rec.mediaRecorder && rec.mediaRecorder.state !== 'inactive') {
      await Promise.race([
        new Promise((resolve) => {
          rec.mediaRecorder.onstop = resolve;
          rec.mediaRecorder.stop();
        }),
        new Promise((resolve) => setTimeout(resolve, 2500)),
      ]);
    }
  } catch {
    // The video may be missing; the frames are still there.
  }
  // Send the last video pieces before the guide is closed.
  if (rec.chunkChain) {
    await Promise.race([rec.chunkChain.promise, new Promise((resolve) => setTimeout(resolve, 4000))]);
  }
  for (const track of rec.stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore.
    }
  }
  try {
    rec.video.srcObject = null;
  } catch {
    // Ignore.
  }

  const id = rec.id;
  const framesKept = rec.framesKept;
  recording = null;
  stopUiTimer();

  try {
    await window.desk.guides.finishRecording({ id });
  } catch {
    // The build below shows a clear message if the guide cannot be read.
  }
  const note = autoStopped
    ? `Recording stopped because the limit of kept frames was reached. Building the guide from ${framesKept} frames...`
    : `Building the guide from ${framesKept} frames. This can take up to a minute...`;
  await buildGuide(id, note);
}

async function cancelRecordingSession() {
  const rec = recording;
  if (!rec || rec.stopping) return;
  rec.stopping = true;
  clearInterval(rec.tickTimer);
  document.title = 'Automata';
  try {
    if (rec.mediaRecorder && rec.mediaRecorder.state !== 'inactive') rec.mediaRecorder.stop();
  } catch {
    // Ignore.
  }
  for (const track of rec.stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore.
    }
  }
  try {
    rec.video.srcObject = null;
  } catch {
    // Ignore.
  }
  const id = rec.id;
  recording = null;
  stopUiTimer();
  try {
    await window.desk.guides.cancelRecording({ id });
  } catch {
    // Nothing to show; the recording is gone from the UI.
  }
  view = { name: 'list' };
  renderGuides();
}

function recordingBar() {
  if (!recording) return null;
  const time = el('span', { class: 'rec-time', dataset: { role: 'rec-time' }, text: formatClock(performance.now() - recording.startedAt) });
  const frames = el('span', { class: 'rec-frames', dataset: { role: 'rec-frames' }, text: `${recording.framesKept} frames kept` });
  const error = el('span', { class: 'rec-error', dataset: { role: 'rec-error' }, text: recording.lastError || '' });
  return el(
    'div',
    { class: 'recording-bar guide-bar', role: 'status', 'aria-live': 'polite' },
    el('span', { class: 'rec-dot', 'aria-hidden': 'true' }),
    el('span', { class: 'rec-label', text: `Recording: ${recording.sourceName}` }),
    time,
    frames,
    el('span', { class: 'grow-item rec-note', text: 'Keep Automata open while you work. Cancel throws the recording away.' }),
    error,
    el('button', { class: 'btn small primary', type: 'button', text: 'Stop', onclick: () => finishRecordingSession({ autoStopped: false }) }),
    el('button', { class: 'btn small', type: 'button', text: 'Cancel', onclick: () => cancelRecordingSession() })
  );
}

function stopUiTimer() {
  if (uiTimer) {
    clearInterval(uiTimer);
    uiTimer = null;
  }
}

function updateRecordingBar() {
  if (!currentRoot) return;
  if (!recording) {
    stopUiTimer();
    return;
  }
  const timeNode = currentRoot.querySelector('[data-role="rec-time"]');
  const framesNode = currentRoot.querySelector('[data-role="rec-frames"]');
  const errorNode = currentRoot.querySelector('[data-role="rec-error"]');
  if (timeNode) timeNode.textContent = formatClock(performance.now() - recording.startedAt);
  if (framesNode) framesNode.textContent = `${recording.framesKept} frames kept`;
  if (errorNode) errorNode.textContent = recording.lastError || '';
}

function ensureUiTimer() {
  if (uiTimer) return;
  uiTimer = setInterval(() => updateRecordingBar(), 250);
}

// ---------- Data loading ----------

async function loadList() {
  try {
    const [list, categories] = await Promise.all([
      window.desk.guides.list(),
      window.desk.guides.listCategories(),
    ]);
    guidesList = list;
    categoriesList = categories;
    listError = '';
  } catch (err) {
    listError = errorMessage(err);
  }
  renderGuides();
}

async function loadCategories() {
  try {
    categoriesList = await window.desk.guides.listCategories();
  } catch {
    // Keep the categories already shown.
  }
}

function categorySelect(value, { allOption = false, ariaLabel = 'Category', onChange } = {}) {
  const select = el('select', { 'aria-label': ariaLabel });
  const current = value === null ? null : String(value || '');
  const seen = new Set(['']);
  if (allOption) {
    select.append(el('option', { value: 'all', text: 'All categories' }));
    select.append(el('option', { value: 'none', text: 'Uncategorized' }));
  } else {
    select.append(el('option', { value: '', text: 'Uncategorized' }));
  }
  for (const name of categoriesList) {
    if (seen.has(name)) continue;
    seen.add(name);
    select.append(el('option', { value: allOption ? `cat:${name}` : name, text: name }));
  }
  // Keep a guide's old category visible if its name is not in the list.
  if (current && !seen.has(current)) {
    select.append(el('option', { value: allOption ? `cat:${current}` : current, text: current }));
  }
  if (allOption) {
    select.value = current === null ? 'all' : current === '' ? 'none' : `cat:${current}`;
  } else {
    select.value = current;
  }
  if (onChange) {
    select.addEventListener('change', () => {
      const raw = select.value;
      const decoded = allOption ? (raw === 'all' ? null : raw === 'none' ? '' : raw.slice(4)) : raw;
      onChange(decoded, select);
    });
  }
  return select;
}

async function changeGuideCategory(id, value, select, status) {
  const item = guidesList && guidesList.find((entry) => entry.id === id);
  const previous = item ? item.category || '' : '';
  try {
    const saved = await window.desk.guides.setCategory({ id, category: value });
    if (item) item.category = saved.category || '';
    if (guide && guide.id === id) guide.category = saved.category || '';
    if (categoryFilter !== null && categoryFilter !== (item ? item.category : '')) {
      renderGuides();
      return;
    }
    setStatus(status, (item && item.category) ? `Category set to ${item.category}.` : 'Category cleared.', 'ok');
  } catch (err) {
    if (select) select.value = previous;
    setStatus(status, errorMessage(err), 'error');
  }
}

async function addCategoryFromForm() {
  const name = newCategoryName.trim();
  if (!name) {
    categoryError = 'Write a name for the new category first.';
    renderGuides();
    return;
  }
  try {
    categoriesList = await window.desk.guides.addCategory({ name });
    newCategoryName = '';
    categoryError = '';
    categoriesOpen = true;
    renderGuides();
  } catch (err) {
    categoryError = errorMessage(err);
    renderGuides();
  }
}

async function saveCategoryRename() {
  if (!editingCategory) return;
  const from = editingCategory.from;
  const to = editingCategory.value;
  if (!to.trim()) {
    categoryError = 'Write a name for the category first.';
    renderGuides();
    return;
  }
  try {
    categoriesList = await window.desk.guides.renameCategory({ from, to });
    const cleanTo = to.trim().replace(/\s+/g, ' ').slice(0, 60);
    const newName = categoriesList.find((name) => name.toLowerCase() === cleanTo.toLowerCase()) || cleanTo;
    if (categoryFilter === from) categoryFilter = newName;
    if (guide && guide.category === from) guide.category = newName;
    editingCategory = null;
    categoryError = '';
    loadList();
  } catch (err) {
    categoryError = errorMessage(err);
    renderGuides();
  }
}

async function deleteCategoryByName(name) {
  if (!window.confirm(`Delete the category "${name}"? Guides in it become Uncategorized.`)) return;
  try {
    categoriesList = await window.desk.guides.deleteCategory(name);
    if (categoryFilter === name) categoryFilter = null;
    if (guide && guide.category === name) guide.category = '';
    categoryError = '';
    loadList();
  } catch (err) {
    categoryError = errorMessage(err);
    renderGuides();
  }
}

function categoryManagerPanel() {
  const panel = el('div', { class: 'panel category-manager' });
  const status = el('div', { class: 'status' });
  if (categoryError) setStatus(status, categoryError, 'error');
  const newInput = el('input', {
    type: 'text',
    value: newCategoryName,
    placeholder: 'New category name',
    'aria-label': 'New category name',
    maxLength: 60,
    oninput: (event) => {
      newCategoryName = event.target.value;
    },
    onkeydown: (event) => {
      if (event.key === 'Enter') addCategoryFromForm();
    },
  });
  panel.append(
    el('h2', { text: 'Categories' }),
    el('p', { class: 'muted small', text: 'Add categories here. Then use the Category list on a guide or in the guide editor. If you delete a category, its guides become Uncategorized.' }),
    status,
    el('div', { class: 'row' }, newInput,
      el('button', { class: 'btn small primary', type: 'button', text: 'Add category', onclick: () => addCategoryFromForm() })),
    el('div', { class: 'category-list' })
  );
  const listBox = panel.querySelector('.category-list');
  if (categoriesList.length === 0) {
    listBox.append(el('p', { class: 'muted small', text: 'No categories yet.' }));
    return panel;
  }
  for (const name of categoriesList) {
    const isEditing = editingCategory && editingCategory.from === name;
    if (isEditing) {
      const input = el('input', {
        type: 'text',
        value: editingCategory.value,
        'aria-label': `New name for ${name}`,
        maxLength: 60,
        oninput: (event) => {
          editingCategory.value = event.target.value;
        },
        onkeydown: (event) => {
          if (event.key === 'Enter') saveCategoryRename();
          if (event.key === 'Escape') {
            editingCategory = null;
            renderGuides();
          }
        },
      });
      listBox.append(
        el('div', { class: 'category-row' },
          input,
          el('button', { class: 'btn small primary', type: 'button', text: 'Save', onclick: () => saveCategoryRename() }),
          el('button', { class: 'btn small', type: 'button', text: 'Cancel', onclick: () => { editingCategory = null; categoryError = ''; renderGuides(); } })
        )
      );
      input.focus();
    } else {
      listBox.append(
        el('div', { class: 'category-row' },
          el('span', { class: 'grow-item', text: name }),
          el('button', { class: 'btn small', type: 'button', text: 'Rename', onclick: () => { editingCategory = { from: name, value: name }; categoryError = ''; renderGuides(); } }),
          el('button', { class: 'btn small danger', type: 'button', text: 'Delete', onclick: () => deleteCategoryByName(name) })
        )
      );
    }
  }
  return panel;
}

async function loadSources(force = false) {
  if (sourcesLoading) return;
  if (!force && sources !== null) return;
  sourcesLoading = true;
  sourcesError = '';
  if (force) {
    sources = null;
    renderGuides();
  }
  try {
    const found = await window.desk.guides.sources();
    sources = found;
    sourcesError = '';
    if (!found.some((item) => item.id === selectedSourceId)) selectedSourceId = found[0] ? found[0].id : '';
  } catch (err) {
    sources = [];
    sourcesError = errorMessage(err);
  }
  sourcesLoading = false;
  renderGuides();
}

async function buildGuide(id, note = '') {
  view = { name: 'building', id, note };
  renderGuides();
  try {
    const res = await window.desk.guides.build({ id });
    const waiting = view.name === 'building' && view.id === id;
    guide = res.guide;
    dirty = false;
    editorStatus = { message: '', type: '' };
    flash = {
      message: res.dropped > 0 ? `Guide ready. ${res.dropped} frames were not needed and were removed.` : 'Guide ready. Check the text, then export it.',
      type: 'ok',
    };
    if (waiting) {
      view = { name: 'editor' };
      renderGuides();
    } else {
      loadList();
    }
  } catch (err) {
    const waiting = view.name === 'building' && view.id === id;
    try {
      guide = await window.desk.guides.get(id);
    } catch {
      guide = null;
    }
    dirty = false;
    if (waiting) {
      view = { name: 'build-failed', id, message: errorMessage(err) };
      renderGuides();
    } else {
      loadList();
    }
  }
}

// ---------- Editor save helpers ----------

function markDirty() {
  if (!guide) return;
  dirty = true;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveDraft().catch(() => {});
  }, 900);
}

async function saveDraft() {
  if (!guide || !dirty) return guide;
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  dirty = false;
  try {
    const saved = await window.desk.guides.save({
      id: guide.id,
      title: guide.title,
      intro: guide.intro,
      category: guide.category || '',
      steps: guide.steps.map((step) => ({ id: step.id, title: step.title, instruction: step.instruction })),
    });
    // Keep the same step objects so typing can continue without losing characters.
    // Text the user is still typing in is not replaced with the older saved text.
    if (!dirty) {
      guide.title = saved.title;
      guide.intro = saved.intro;
      guide.category = saved.category || '';
    }
    guide.status = saved.status;
    guide.updatedAt = saved.updatedAt;
    editorStatus = { message: 'Changes saved.', type: 'ok' };
    if (editorStatusNode && currentRoot) setStatus(editorStatusNode, 'Changes saved.', 'ok');
    return guide;
  } catch (err) {
    dirty = true;
    editorStatus = { message: errorMessage(err), type: 'error' };
    if (editorStatusNode && currentRoot) setStatus(editorStatusNode, errorMessage(err), 'error');
    throw err;
  }
}

async function flush() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (guide && dirty) await saveDraft();
}

// ---------- Actions ----------

async function onExport(id, format, statusNode) {
  setStatus(statusNode, 'Exporting...', 'info');
  try {
    const res = await window.desk.guides.export({ id, format });
    if (res.canceled) {
      setStatus(statusNode, '');
      return;
    }
    const extra = res.imagesDir ? ` The images folder is next to it: ${res.imagesDir}` : '';
    setStatus(statusNode, `Exported: ${res.path}.${extra}`, 'ok');
  } catch (err) {
    setStatus(statusNode, errorMessage(err), 'error');
  }
}

async function deleteGuideById(id) {
  if (!window.confirm('Delete this guide with its images and video? This cannot be undone.')) return;
  try {
    await window.desk.guides.delete(id);
    if (guide && guide.id === id) guide = null;
    renaming = null;
    loadList();
  } catch (err) {
    listError = errorMessage(err);
    renderGuides();
  }
}

async function saveRename() {
  if (!renaming) return;
  const title = renaming.value.trim();
  if (!title) {
    listError = 'Write a name for the guide first.';
    renderGuides();
    return;
  }
  try {
    const saved = await window.desk.guides.rename({ id: renaming.id, title });
    if (guide && guide.id === saved.id) guide.title = saved.title;
    renaming = null;
    loadList();
  } catch (err) {
    listError = errorMessage(err);
    renderGuides();
  }
}

// ---------- Views ----------

function renderGuides() {
  if (!currentRoot) return;
  if (narration) stopNarration(); // The page is redrawn; the old narration controls go away.
  const root = currentRoot;
  clear(root);
  const bar = recordingBar();
  if (view.name === 'record') renderRecord(root, bar);
  else if (view.name === 'building') renderBuilding(root, bar);
  else if (view.name === 'build-failed') renderBuildFailed(root, bar);
  else if (view.name === 'editor') renderEditor(root, bar);
  else renderList(root, bar);
}

function renderList(root, bar) {
  const status = el('div', { class: 'status' });
  const newBtn = el('button', {
    class: 'btn primary',
    type: 'button',
    text: '● New recording',
    disabled: Boolean(recording),
    onclick: () => {
      view = { name: 'record' };
      renderGuides();
      loadSources();
    },
  });
  const manageBtn = el('button', {
    class: 'btn',
    type: 'button',
    text: categoriesOpen ? 'Hide categories' : 'Manage categories',
    onclick: () => {
      categoriesOpen = !categoriesOpen;
      categoryError = '';
      editingCategory = null;
      renderGuides();
    },
  });
  const scroll = el('div', { class: 'scroll stack' });

  appendAll(
    root,
    sectionHead('Guides', 'Record your screen while you do a task. Automata turns the screen changes into a step-by-step guide with screenshots. Edit the steps, then export as HTML, Markdown, PDF or Word.', [
      el('div', { class: 'head-tools' }, manageBtn, newBtn),
    ]),
    bar,
    status,
    scroll
  );

  if (recording) {
    scroll.append(
      el(
        'div',
        { class: 'panel' },
        el('h2', { text: 'A recording is in progress' }),
        el('p', { text: `Automata is recording "${recording.sourceName}". Use Stop or Cancel in the red bar above.` }),
        el('div', { class: 'row' }, el('button', { class: 'btn', type: 'button', text: 'Show recording', onclick: () => { view = { name: 'record' }; renderGuides(); } }))
      )
    );
  }

  if (listError) setStatus(status, listError, 'error');
  if (categoriesOpen) scroll.append(categoryManagerPanel());

  if (guidesList === null) {
    scroll.append(el('p', { class: 'muted', text: 'Loading guides...' }));
    return;
  }
  if (guidesList.length === 0) {
    scroll.append(
      el(
        'div',
        { class: 'placeholder-box' },
        el('strong', { text: 'No guides yet.' }),
        el('p', { text: 'Press "● New recording", choose a screen or window, and do a short task. Your guide with steps and screenshots appears here.' })
      )
    );
    return;
  }

  scroll.append(
    el(
      'div',
      { class: 'panel row guide-filter' },
      el('label', { text: 'Category' }),
      categorySelect(categoryFilter, {
        allOption: true,
        ariaLabel: 'Filter guides by category',
        onChange: (value) => {
          categoryFilter = value;
          renderGuides();
        },
      }),
      el('span', { class: 'muted small', text: `${guidesList.length} ${guidesList.length === 1 ? 'guide' : 'guides'}` })
    )
  );

  const visibleGuides = guidesList.filter((item) => {
    if (categoryFilter === null) return true;
    if (categoryFilter === '') return !item.category;
    return item.category === categoryFilter;
  });
  if (visibleGuides.length === 0) {
    scroll.append(
      el(
        'div',
        { class: 'placeholder-box' },
        el('strong', { text: 'No guides in this category.' }),
        el('p', { text: 'Choose another category in the list, or set a category on a guide.' })
      )
    );
    return;
  }

  const listBox = el('div', { class: 'guide-list' });
  for (const item of visibleGuides) {
    const isRenaming = renaming && renaming.id === item.id;
    const titleArea = isRenaming
      ? el(
          'div',
          { class: 'row' },
          el('input', {
            type: 'text',
            value: renaming.value,
            'aria-label': 'Guide name',
            oninput: (event) => {
              renaming.value = event.target.value;
            },
            onkeydown: (event) => {
              if (event.key === 'Enter') saveRename();
              if (event.key === 'Escape') {
                renaming = null;
                renderGuides();
              }
            },
          }),
          el('button', { class: 'btn small primary', type: 'button', text: 'Save', onclick: () => saveRename() }),
          el('button', { class: 'btn small', type: 'button', text: 'Cancel', onclick: () => { renaming = null; renderGuides(); } })
        )
      : el('div', { class: 'guide-title', text: item.title });
    if (isRenaming) titleArea.querySelector('input').focus();

    const metaText = `${item.stepCount} ${item.stepCount === 1 ? 'step' : 'steps'} · ${item.frameCount} frames · ${formatDate(item.updatedAt)}`;
    const badge = item.stepCount === 0 ? el('span', { class: 'badge warn', text: item.frameCount > 0 ? 'Needs steps' : 'Draft' }) : null;
    const rowCategorySelect = categorySelect(item.category || '', {
      ariaLabel: `Category for ${item.title}`,
      onChange: (value, select) => changeGuideCategory(item.id, value, select, status),
    });

    const formatSelect = el('select', { class: 'export-select', 'aria-label': 'Export format' });
    for (const option of EXPORT_OPTIONS) formatSelect.append(el('option', { value: option.value, text: option.label }));
    formatSelect.value = exportFormat;
    formatSelect.addEventListener('change', () => {
      exportFormat = formatSelect.value;
    });

    const row = el(
      'div',
      { class: 'guide-row' },
      el(
        'div',
        { class: 'grow-item' },
        titleArea,
        el('div', { class: 'muted small guide-meta' }, metaText, badge ? ' ' : '', badge || ''),
        el('div', { class: 'row guide-category-row' }, el('span', { class: 'muted small', text: 'Category' }), rowCategorySelect)
      ),
      el(
        'div',
        { class: 'row guide-actions' },
        el('button', { class: 'btn small primary', type: 'button', text: 'Open', onclick: () => openGuide(item.id) }),
        el('button', { class: 'btn small', type: 'button', text: 'Rename', disabled: isRenaming, onclick: () => { renaming = { id: item.id, value: item.title }; renderGuides(); } }),
        formatSelect,
        el('button', { class: 'btn small', type: 'button', text: 'Export', onclick: () => onExport(item.id, formatSelect.value, status) }),
        el('button', { class: 'btn small danger', type: 'button', text: 'Delete', onclick: () => deleteGuideById(item.id) })
      )
    );
    listBox.append(row);
  }
  scroll.append(listBox);
}

async function openGuide(id) {
  try {
    await loadCategories();
    guide = await window.desk.guides.get(id);
    dirty = false;
    editorStatus = { message: '', type: '' };
    flash = null;
    view = { name: 'editor' };
    renderGuides();
  } catch (err) {
    listError = errorMessage(err);
    renderGuides();
  }
}

function renderRecord(root, bar) {
  const status = el('div', { class: 'status' });
  const backBtn = el('button', {
    class: 'btn',
    type: 'button',
    text: 'Back to guides',
    onclick: () => {
      view = { name: 'list' };
      renderGuides();
      if (guidesList === null) loadList();
    },
  });
  const scroll = el('div', { class: 'scroll stack' });

  appendAll(
    root,
    sectionHead('Guides', 'Choose a screen or window, press Start recording, and do your task. Press Stop when you are done. A frame is kept only when the screen changes enough, and the steps are built from those frames.', [
      el('div', { class: 'head-tools' }, backBtn),
    ]),
    bar,
    status,
    scroll
  );

  if (recording) {
    scroll.append(
      el(
        'div',
        { class: 'panel' },
        el('h2', { text: 'Recording in progress' }),
        el('p', { text: `Automata is recording "${recording.sourceName}". Use Stop or Cancel in the red bar above. You can go to other sections; the recording continues while Automata stays open.` }),
        el('p', { class: 'muted small', text: 'Do not lock the screen while you record. A frame is kept about every 1.5 seconds, but only when the screen changed.' })
      )
    );
    return;
  }

  const recBtn = el('button', { class: 'btn primary', type: 'button', text: '● Start recording', disabled: true });
  const refresh = el('button', { class: 'btn', type: 'button', text: 'Refresh list', onclick: () => loadSources(true) });
  const grid = el('div', { class: 'source-grid' });

  if (sourcesError) {
    setStatus(status, sourcesError, 'error');
    grid.append(el('p', { class: 'muted', text: 'No screens or windows are listed. Press "Refresh list" to try again.' }));
  } else if (sources === null) {
    grid.append(el('p', { class: 'muted', text: 'Looking for screens and windows...' }));
  } else {
    for (const source of sources) {
      const selected = source.id === selectedSourceId;
      const thumb = source.thumbnail ? el('img', { src: source.thumbnail, alt: '' }) : el('div', { class: 'source-noimg', text: 'No preview' });
      grid.append(
        el(
          'button',
          {
            class: `source-card${selected ? ' selected' : ''}`,
            type: 'button',
            'aria-pressed': selected ? 'true' : 'false',
            onclick: () => {
              selectedSourceId = source.id;
              renderGuides();
            },
          },
          thumb,
          el('span', { class: 'source-name', text: source.name }),
          el('span', { class: 'muted small', text: source.type === 'screen' ? 'Screen' : 'Window' })
        )
      );
    }
    recBtn.disabled = !sources.some((source) => source.id === selectedSourceId);
  }

  recBtn.addEventListener('click', async () => {
    const source = (sources || []).find((item) => item.id === selectedSourceId);
    if (!source || recording) {
      setStatus(status, 'Choose a screen or window first.', 'error');
      return;
    }
    recBtn.disabled = true;
    refresh.disabled = true;
    setStatus(status, 'Starting the recording...', 'info');
    let frameWidth = 1280;
    try {
      const info = await window.desk.settings.get();
      frameWidth = (info.settings && info.settings.capture && info.settings.capture.frameWidth) || 1280;
    } catch {
      // Use the default width.
    }
    try {
      await startRecordingSession(source, frameWidth);
    } catch (err) {
      setStatus(status, errorMessage(err), 'error');
      recBtn.disabled = false;
      refresh.disabled = false;
    }
  });

  scroll.append(
    el(
      'div',
      { class: 'panel' },
      el('h2', { text: '1. Choose what to record' }),
      el('p', { class: 'muted small', text: 'Pick a whole screen or one window. Automata uses screen frames and the title of the active window only. It does not log keys or mouse clicks.' }),
      grid,
      el('div', { class: 'row' }, recBtn, refresh, el('span', { class: 'muted small', text: 'Keep Automata open and do not lock the screen while you record.' }))
    )
  );
}

function renderBuilding(root, bar) {
  const backBtn = el('button', {
    class: 'btn',
    type: 'button',
    text: 'Back to guides',
    onclick: () => {
      view = { name: 'list' };
      renderGuides();
      loadList();
    },
  });
  appendAll(
    root,
    sectionHead('Guides', 'Automata is building the guide.', [el('div', { class: 'head-tools' }, backBtn)]),
    bar,
    el(
      'div',
      { class: 'placeholder-box' },
      el('span', { class: 'badge', text: 'Working' }),
      el('strong', { text: 'Building the steps from your frames...' }),
      el('p', { text: view.note || 'The AI is reading the screenshots. This can take up to a minute. Keep the app open.' })
    )
  );
}

function renderBuildFailed(root, bar) {
  const status = el('div', { class: 'status' });
  setStatus(status, view.message || 'The AI could not build the steps.', 'error');
  const backBtn = el('button', {
    class: 'btn',
    type: 'button',
    text: 'Back to guides',
    onclick: () => {
      view = { name: 'list' };
      renderGuides();
      loadList();
    },
  });
  const retryBtn = el('button', {
    class: 'btn primary',
    type: 'button',
    text: 'Retry building steps',
    onclick: () => buildGuide(view.id, 'Trying again to build the steps from your frames...'),
  });
  const scroll = el('div', { class: 'scroll stack' });
  appendAll(
    root,
    sectionHead('Guides', 'The guide steps were not built yet.', [el('div', { class: 'head-tools' }, backBtn)]),
    bar,
    status,
    scroll
  );

  const frameCount = guide && Array.isArray(guide.frames) ? guide.frames.length : 0;
  const panel = el(
    'div',
    { class: 'panel' },
    el('h2', { text: `Your ${frameCount} ${frameCount === 1 ? 'frame is' : 'frames are'} kept` }),
    el('p', { class: 'muted small', text: 'Nothing is lost. Press "Retry building steps" when the problem is fixed (for example the internet connection or the API key).' }),
    el('div', { class: 'row' }, retryBtn)
  );
  if (guide && frameCount > 0) {
    const grid = el('div', { class: 'frame-grid' });
    for (const frame of guide.frames) {
      const img = el('img', { alt: frame.windowTitle || 'Kept frame' });
      loadImageInto(guide.id, frame.file, img);
      grid.append(el('figure', { class: 'frame-thumb' }, img, el('figcaption', { text: frame.windowTitle || frame.file })));
    }
    panel.append(grid);
  }
  scroll.append(panel);
}

function stepCard(step, index, status) {
  const titleInput = el('input', {
    type: 'text',
    value: step.title,
    placeholder: 'Step title',
    'aria-label': `Step ${index + 1} title`,
    maxLength: 200,
    oninput: (event) => {
      step.title = event.target.value;
      markDirty();
    },
  });
  const textInput = el('textarea', {
    class: 'text-area',
    rows: 2,
    placeholder: 'Write what to do in one or two short sentences.',
    'aria-label': `Step ${index + 1} instruction`,
    oninput: (event) => {
      step.instruction = event.target.value;
      markDirty();
    },
  });
  textInput.value = step.instruction || '';

  const imageNode = step.image ? el('img', { alt: `Screenshot for step ${index + 1}` }) : el('div', { class: 'muted small', text: 'No screenshot for this step.' });
  if (step.image) loadImageInto(guide.id, step.image, imageNode);

  const upBtn = el('button', {
    class: 'btn small',
    type: 'button',
    text: '↑ Move up',
    disabled: index === 0,
    onclick: () => moveStepById(step.id, 'up', status),
  });
  const downBtn = el('button', {
    class: 'btn small',
    type: 'button',
    text: '↓ Move down',
    disabled: index === guide.steps.length - 1,
    onclick: () => moveStepById(step.id, 'down', status),
  });
  const delBtn = el('button', { class: 'btn small danger', type: 'button', text: 'Delete step', onclick: () => removeStepById(step.id, status) });

  return el(
    'div',
    { class: 'step-card', dataset: { stepId: step.id } },
    el('div', { class: 'step-head' }, el('span', { class: 'step-num', text: String(index + 1) }), titleInput),
    el('div', { class: 'image-frame' }, imageNode),
    textInput,
    el('div', { class: 'row' }, upBtn, downBtn, el('span', { class: 'grow-item' }), delBtn)
  );
}

async function moveStepById(stepId, direction, status) {
  try {
    await flush();
    guide = await window.desk.guides.moveStep({ id: guide.id, stepId, direction });
    dirty = false;
    editorStatus = { message: '', type: '' };
    renderGuides();
  } catch (err) {
    setStatus(status, errorMessage(err), 'error');
  }
}

async function removeStepById(stepId, status) {
  if (!window.confirm('Delete this step from the guide?')) return;
  try {
    await flush();
    guide = await window.desk.guides.deleteStep({ id: guide.id, stepId });
    dirty = false;
    editorStatus = { message: 'Step deleted.', type: 'ok' };
    renderGuides();
  } catch (err) {
    setStatus(status, errorMessage(err), 'error');
  }
}

// ---------- Voice narration ----------
// Reads the guide title, the intro and each step with the Windows voice. When
// the guide has a recording, the matching part of video.webm plays with it.

function clearStepHighlight() {
  if (!currentRoot) return;
  for (const card of currentRoot.querySelectorAll('.step-card.narrating')) card.classList.remove('narrating');
}

function markStep(stepId) {
  clearStepHighlight();
  if (!currentRoot || !stepId) return;
  for (const card of currentRoot.querySelectorAll('.step-card')) {
    if (card.dataset.stepId === stepId) card.classList.add('narrating');
  }
}

function stopVideo(state) {
  const video = state && state.video;
  if (!video) return;
  try {
    video.pause();
  } catch {
    // Ignore.
  }
}

function releaseVideo(state) {
  const video = state && state.video;
  if (!video) return;
  stopVideo(state);
  try {
    video.removeAttribute('src');
    video.load();
  } catch {
    // Ignore.
  }
}

function waitForVideo(video) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    video.addEventListener('loadeddata', finish, { once: true });
    video.addEventListener('error', finish, { once: true });
    setTimeout(finish, 2500);
  });
}

function resetNarrationPanel(panel) {
  if (!panel) return;
  panel.startBtn.disabled = false;
  panel.startBtn.textContent = '▶ Start narration';
  panel.stopBtn.disabled = true;
  panel.stage.hidden = true;
  panel.mediaHost.replaceChildren();
  panel.caption.textContent = '';
}

function playVideoRange(state, range) {
  const video = state.video;
  if (!video || video.readyState < 1) return;
  try {
    const start = Math.max(0, Number(range.start) || 0);
    if (Number.isFinite(video.duration) && start >= video.duration) return;
    if (Math.abs(video.currentTime - start) > 0.35) video.currentTime = start;
    const played = video.play();
    if (played && typeof played.catch === 'function') played.catch(() => {});
  } catch {
    // The words still play when the video cannot play.
  }
}

function showNarrationSegment(state, segment) {
  const panel = state.panel;
  if (!panel || narration !== state) return;
  panel.stage.hidden = false;
  panel.caption.textContent = segment.label;
  const useVideo = Boolean(segment.video && state.video);
  if (useVideo) {
    if (panel.mediaHost.firstChild !== state.video) panel.mediaHost.replaceChildren(state.video);
    panel.mediaHost.hidden = false;
    state.current = segment.video;
    playVideoRange(state, segment.video);
  } else {
    state.current = null;
    if (state.video) stopVideo(state);
    if (segment.image) {
      const img = el('img', { class: 'narration-shot', alt: `Screenshot for ${segment.label}` });
      loadImageInto(guide.id, segment.image, img);
      panel.mediaHost.replaceChildren(img);
      panel.mediaHost.hidden = false;
    } else {
      panel.mediaHost.replaceChildren();
      panel.mediaHost.hidden = true;
    }
  }
  markStep(segment.stepId);
}

// Speak one text and wait until the voice has read it.
function speakWords(state, text) {
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(value === true);
    };
    // Safety net: do not hang when a voice never reports that it finished.
    const limitMs = Math.max(10000, estimateSpeechSeconds(text) * 3000 + 6000);
    timer = setTimeout(() => finish(false), limitMs);
    narrator
      .speak(text, { ...state.voice, onEnd: finish })
      .then((started) => {
        if (!started) finish(false);
      })
      .catch(() => finish(false));
  });
}

// Stop the running narration (voice, video, highlight) and reset the panel.
// message, when given, is shown in the panel. Does nothing for an old narration.
function haltNarration(state, message, type) {
  if (!state || narration !== state) return;
  narration = null;
  if (state.timer) clearTimeout(state.timer);
  releaseVideo(state);
  narrator.stop();
  clearStepHighlight();
  resetNarrationPanel(state.panel);
  if (message) setStatus(state.panel.status, message, type);
}

async function runNarration(state) {
  for (let i = 0; i < state.segments.length; i += 1) {
    if (narration !== state) return;
    const segment = state.segments[i];
    state.index = i;
    showNarrationSegment(state, segment);
    const said = await speakWords(state, segment.speech);
    if (narration !== state) return;
    stopVideo(state);
    state.current = null;
    if (!said) {
      haltNarration(state, 'The Windows voice did not read the guide. Check the narration voice in Settings, then try again.', 'error');
      return;
    }
    if (i < state.segments.length - 1) {
      await new Promise((resolve) => {
        state.timer = setTimeout(resolve, SEGMENT_PAUSE_MS);
      });
      state.timer = null;
      if (narration !== state) return;
    }
  }
  haltNarration(state, 'Narration finished. Press "Start narration" to hear it again.', 'ok');
}

async function startNarration(panel) {
  if (narration) return;
  if (!guide || guide.steps.length === 0) {
    setStatus(panel.status, 'Add at least one step first. Narration reads the steps of the guide.', 'error');
    return;
  }
  const segments = buildNarrationSegments(guide);
  if (segments.length === 0) {
    setStatus(panel.status, 'This guide has no text to read yet. Add a title or a step first.', 'error');
    return;
  }
  let voice = { voiceURI: '', rate: 1, language: 'en' };
  try {
    const info = await window.desk.settings.get();
    const saved = (info && info.settings && info.settings.voice) || {};
    voice = { voiceURI: saved.narrationVoice || '', rate: saved.rate, language: saved.language || 'en' };
  } catch {
    // Use the default voice.
  }
  if (narration || !panel.startBtn.isConnected) return;

  const state = { segments, panel, voice, index: -1, video: null, current: null, timer: null };
  narration = state;
  panel.startBtn.disabled = true;
  panel.startBtn.textContent = '▶ Narrating...';
  panel.stopBtn.disabled = false;
  panel.stage.hidden = false;
  panel.caption.textContent = guide.title || 'Guide';
  setStatus(panel.status, 'Reading the guide with the Windows voice...', 'info');

  if (guide.video && panel.videoCheck && panel.videoCheck.checked) {
    try {
      const res = await window.desk.guides.video(guide.id);
      if (narration !== state) return;
      const video = el('video', { class: 'narration-video', playsInline: true, preload: 'auto' });
      video.muted = true;
      video.src = res.dataUrl;
      video.addEventListener('timeupdate', () => {
        if (narration !== state || !state.current) return;
        if (video.currentTime >= state.current.end) stopVideo(state);
      });
      state.video = video;
      await waitForVideo(video);
      if (narration !== state) return;
      if (video.error || video.readyState < 1) state.video = null; // Read the steps with their screenshots instead.
    } catch {
      if (narration !== state) return;
      state.video = null;
    }
  }

  await runNarration(state);
}

// Stop narration without a message. Used when the page closes or is redrawn.
function stopNarration() {
  haltNarration(narration, '', '');
}

function renderEditor(root, bar) {
  if (!guide) {
    view = { name: 'list' };
    renderGuides();
    loadList();
    return;
  }
  const status = el('div', { class: 'status' });
  editorStatusNode = status;
  if (flash) {
    setStatus(status, flash.message, flash.type);
    flash = null;
  } else if (editorStatus.message) {
    setStatus(status, editorStatus.message, editorStatus.type);
  }

  const saveBtn = el('button', {
    class: 'btn primary',
    type: 'button',
    text: 'Save changes',
    onclick: async () => {
      if (!dirty) {
        setStatus(status, 'All changes are saved.', 'info');
        return;
      }
      try {
        await flush();
        setStatus(status, 'Changes saved.', 'ok');
      } catch {
        // saveDraft already shows the error in the status line.
      }
    },
  });
  const backBtn = el('button', {
    class: 'btn',
    type: 'button',
    text: 'Back to guides',
    onclick: async () => {
      try {
        await flush();
      } catch {
        return;
      }
      view = { name: 'list' };
      renderGuides();
      loadList();
    },
  });

  const scroll = el('div', { class: 'scroll stack' });
  appendAll(
    root,
    sectionHead('Guides', 'Check the steps and screenshots. Edit the text in the boxes, move or delete steps, or add your own step. Changes save by themselves.', [
      el('div', { class: 'head-tools' }, saveBtn, backBtn),
    ]),
    bar,
    status,
    scroll
  );

  // Voice narration panel (first, so Start and Stop are in view)
  const narrationStatus = el('div', { class: 'status' });
  const narrationStartBtn = el('button', { class: 'btn primary', type: 'button', text: '▶ Start narration', onclick: () => startNarration(narrationPanel) });
  const narrationStopBtn = el('button', {
    class: 'btn',
    type: 'button',
    text: '⏹ Stop narration',
    disabled: true,
    onclick: () => {
      stopNarration();
      setStatus(narrationStatus, 'Narration stopped.', 'info');
    },
  });
  const narrationVideoCheck = el('input', { type: 'checkbox', checked: true });
  const narrationMediaHost = el('div', { class: 'narration-media' });
  const narrationCaption = el('div', { class: 'narration-caption muted small' });
  const narrationStage = el('div', { class: 'narration-stage', hidden: true }, narrationMediaHost, narrationCaption);
  const narrationPanel = {
    status: narrationStatus,
    startBtn: narrationStartBtn,
    stopBtn: narrationStopBtn,
    videoCheck: narrationVideoCheck,
    mediaHost: narrationMediaHost,
    caption: narrationCaption,
    stage: narrationStage,
  };
  const narrationNodes = [
    el('h2', { text: 'Voice narration' }),
    el('p', {
      class: 'muted small',
      text: 'Automata reads the guide title, the intro and each step aloud with the Windows voice. When the guide has a recording, it plays the matching part of the video while each step is read. The voice and speed come from Settings.',
    }),
    el('div', { class: 'row' }, narrationStartBtn, narrationStopBtn),
  ];
  if (guide.video) {
    narrationNodes.push(el('label', { class: 'check-row' }, narrationVideoCheck, el('span', { text: 'Play the recording video with the words' })));
  } else {
    narrationVideoCheck.checked = false;
  }
  narrationNodes.push(narrationStage, narrationStatus);
  scroll.append(el('div', { class: 'panel narration-panel' }, ...narrationNodes));

  // Title and intro
  const titleInput = el('input', {
    type: 'text',
    value: guide.title,
    placeholder: 'Guide title',
    'aria-label': 'Guide title',
    maxLength: 200,
    oninput: (event) => {
      guide.title = event.target.value;
      markDirty();
    },
  });
  const introInput = el('textarea', {
    class: 'text-area',
    rows: 2,
    placeholder: 'Short intro: what will the reader do?',
    'aria-label': 'Guide intro',
    oninput: (event) => {
      guide.intro = event.target.value;
      markDirty();
    },
  });
  introInput.value = guide.intro || '';
  scroll.append(
    el(
      'div',
      { class: 'panel' },
      el('h2', { text: 'Guide' }),
      el('div', { class: 'field' }, el('label', { text: 'Title' }), titleInput),
      el('div', { class: 'field' }, el('label', { text: 'Intro' }), introInput),
      el(
        'div',
        { class: 'field' },
        el('label', { text: 'Category' }),
        el(
          'div',
          { class: 'row' },
          categorySelect(guide.category || '', {
            ariaLabel: 'Guide category',
            onChange: (value) => {
              guide.category = value;
              markDirty();
            },
          }),
          el('button', {
            class: 'btn small',
            type: 'button',
            text: 'Manage categories...',
            onclick: async () => {
              try {
                await flush();
              } catch {
                return;
              }
              view = { name: 'list' };
              categoriesOpen = true;
              renderGuides();
              loadList();
            },
          })
        )
      ),
      el('p', { class: 'muted small', text: `Recorded from: ${guide.sourceName || 'Screen'} · ${guide.frames.length} kept ${guide.frames.length === 1 ? 'frame' : 'frames'} · ${formatDate(guide.updatedAt)}` })
    )
  );

  // Draft with frames but no steps yet (for example after an AI failure).
  if (guide.steps.length === 0 && guide.frames.length > 0) {
    scroll.append(
      el(
        'div',
        { class: 'panel' },
        el('h2', { text: 'No steps yet' }),
        el('p', { text: `This guide has ${guide.frames.length} kept ${guide.frames.length === 1 ? 'frame' : 'frames'}, but no steps. Build them with AI, or add your own steps below.` }),
        el('div', { class: 'row' }, el('button', {
          class: 'btn primary',
          type: 'button',
          text: 'Build steps with AI',
          onclick: async () => {
            try {
              await flush();
            } catch {
              return;
            }
            await buildGuide(guide.id, `Building the guide from ${guide.frames.length} frames. This can take up to a minute...`);
          },
        }))
      )
    );
  }

  // Steps
  if (guide.steps.length > 0) {
    const stepsBox = el('div', { class: 'step-list' });
    guide.steps.forEach((step, index) => stepsBox.append(stepCard(step, index, status)));
    scroll.append(stepsBox);
  }

  // Add a manual step
  const manualTitle = el('input', {
    type: 'text',
    value: manual.title,
    placeholder: 'Step title',
    'aria-label': 'New step title',
    maxLength: 200,
    oninput: (event) => {
      manual.title = event.target.value;
    },
  });
  const manualText = el('textarea', {
    class: 'text-area',
    rows: 2,
    placeholder: 'What should the reader do in this step?',
    'aria-label': 'New step instruction',
    oninput: (event) => {
      manual.instruction = event.target.value;
    },
  });
  manualText.value = manual.instruction;
  manualImageLabel = el('span', { class: 'muted small', text: manual.imageName || 'No screenshot chosen (optional).' });
  const pickImageBtn = el('button', {
    class: 'btn small',
    type: 'button',
    text: 'Choose screenshot...',
    onclick: async () => {
      try {
        const picked = await window.desk.guides.pickImage();
        if (picked.canceled) return;
        manual.imagePath = picked.path;
        manual.imageName = picked.name;
        if (manualImageLabel) manualImageLabel.textContent = picked.name;
      } catch (err) {
        setStatus(status, errorMessage(err), 'error');
      }
    },
  });
  const addStepBtn = el('button', {
    class: 'btn',
    type: 'button',
    text: 'Add step',
    onclick: async () => {
      if (!manual.title.trim() && !manual.instruction.trim()) {
        setStatus(status, 'Write a title or an instruction for the new step first.', 'error');
        return;
      }
      try {
        await flush();
        const res = await window.desk.guides.addStep({
          id: guide.id,
          title: manual.title,
          instruction: manual.instruction,
          imagePath: manual.imagePath,
        });
        guide = res.guide;
        dirty = false;
        manual = { title: '', instruction: '', imagePath: '', imageName: '' };
        editorStatus = { message: 'Step added.', type: 'ok' };
        renderGuides();
      } catch (err) {
        setStatus(status, errorMessage(err), 'error');
      }
    },
  });
  scroll.append(
    el(
      'div',
      { class: 'panel' },
      el('h2', { text: 'Add your own step' }),
      el('div', { class: 'field' }, el('label', { text: 'Step title' }), manualTitle),
      el('div', { class: 'field' }, el('label', { text: 'Instruction' }), manualText),
      el('div', { class: 'row' }, pickImageBtn, manualImageLabel, el('span', { class: 'grow-item' }), addStepBtn)
    )
  );

  // Export
  const exportStatus = el('div', { class: 'status' });
  const formatSelect = el('select', { 'aria-label': 'Export format' });
  for (const option of EXPORT_OPTIONS) formatSelect.append(el('option', { value: option.value, text: option.label }));
  formatSelect.value = exportFormat;
  formatSelect.addEventListener('change', () => {
    exportFormat = formatSelect.value;
  });
  const exportBtn = el('button', {
    class: 'btn primary',
    type: 'button',
    text: 'Export...',
    onclick: async () => {
      if (guide.steps.length === 0) {
        setStatus(exportStatus, 'Add at least one step before you export.', 'error');
        return;
      }
      try {
        await flush();
      } catch {
        return;
      }
      onExport(guide.id, formatSelect.value, exportStatus);
    },
  });
  scroll.append(
    el(
      'div',
      { class: 'panel' },
      el('h2', { text: 'Export' }),
      el('div', { class: 'row' }, formatSelect, exportBtn),
      el('p', {
        class: 'muted small',
        text: 'HTML is one file with the images inside it. Markdown gets an images folder next to the .md file. PDF is printed through the app. Word is a .docx with the screenshots.',
      }),
      exportStatus
    )
  );

  // Video
  if (guide.video) {
    const videoHost = el('div', { class: 'video-host' });
    const details = el('details', { class: 'panel' }, el('summary', { text: 'Recording video' }), videoHost, el('p', { class: 'muted small', text: 'This is the plain screen recording of the same session. Voice narration plays the matching part of it with each step; you can also play it here.' }));
    details.addEventListener('toggle', async () => {
      if (!details.open || videoHost.childElementCount > 0) return;
      try {
        const res = await window.desk.guides.video(guide.id);
        videoHost.append(el('video', { controls: true, src: res.dataUrl }));
      } catch (err) {
        videoHost.append(el('p', { class: 'muted small', text: errorMessage(err) }));
      }
    });
    scroll.append(details);
  }
}

// ---------- Section ----------

function mount(root) {
  currentRoot = root;
  if (recording) ensureUiTimer();
  renderGuides();
  if (view.name === 'list' && guidesList === null) loadList();
  if (view.name === 'record' && !recording) loadSources();
  return () => {
    // The UI goes away; an active recording keeps running while the app stays open.
    if (narration) stopNarration();
    currentRoot = null;
    editorStatusNode = null;
    if (uiTimer) {
      clearInterval(uiTimer);
      uiTimer = null;
    }
  };
}

export const guidesSection = {
  id: 'guides',
  title: 'Guides',
  icon: '🎬',
  mount,
};
