'use strict';

// Guide model: frame change detection and step editing helpers.
// Pure functions only (no files, no Electron), so they are easy to test.

const GRID_WIDTH = 96;
const GRID_HEIGHT = 54;
const CELL_DELTA = 12; // grey level difference that counts as a changed cell
const MIN_CHANGED_FRACTION = 0.004; // 0.4 % of the cells must change
const STATUSES = ['recording', 'draft', 'ready'];
const STEP_ID_RE = /^s-[0-9a-f]{8}$/;
const IMAGE_FILE_RE = /^[\w.-]+\.(png|jpg|jpeg|webp|gif)$/;

/**
 * Read a frame number from an AI plan. Only whole numbers count (also as text).
 * null, '', true and the like are not frame numbers (Number(null) would be 0).
 */
function frameNumber(value) {
  if (typeof value === 'number') return Number.isInteger(value) ? value : NaN;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number(value.trim());
  return NaN;
}

/**
 * Compare two frame signatures (grey level per cell of a 96x54 grid).
 * Returns true when the screen changed enough to keep the frame.
 * A blinking cursor or a tiny change changes too few cells and returns false.
 */
function frameChanged(previous, next, options = {}) {
  const cellDelta = options.cellDelta === undefined ? CELL_DELTA : options.cellDelta;
  const minFraction = options.minChangedFraction === undefined ? MIN_CHANGED_FRACTION : options.minChangedFraction;
  if (!Array.isArray(previous) || !Array.isArray(next) || previous.length === 0 || previous.length !== next.length) {
    return true;
  }
  let changed = 0;
  for (let i = 0; i < next.length; i += 1) {
    if (Math.abs(Number(next[i]) - Number(previous[i])) > cellDelta) changed += 1;
  }
  return changed / next.length >= minFraction;
}

function pad(value, width = 2) {
  return String(value).padStart(width, '0');
}

function makeId(prefix, date = new Date(), random = Math.random) {
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  const suffix = Math.floor(random() * 0xffff).toString(16).padStart(4, '0');
  return `${prefix}-${stamp}-${suffix}`;
}

function newStepId(random = Math.random) {
  return `s-${Math.floor(random() * 0xffffffff).toString(16).padStart(8, '0')}`;
}

function cleanText(value, max = 2000) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/\r\n/g, '\n')
    .trim()
    .slice(0, max);
}

function cleanTitle(value, fallback = '') {
  return cleanText(value, 200).replace(/\s+/g, ' ') || fallback;
}

/** Category names are short labels. An empty value means "Uncategorized". */
function cleanCategory(value) {
  return cleanTitle(value, '').slice(0, 60);
}

function validImageName(value) {
  const name = String(value || '');
  if (!IMAGE_FILE_RE.test(name)) return '';
  if (name.includes('..')) return '';
  return name;
}

function newGuide({ id, sourceName = 'Screen', now = new Date() }) {
  const iso = now.toISOString();
  return {
    id,
    title: 'New guide',
    intro: '',
    category: '',
    status: 'recording',
    sourceName: String(sourceName || 'Screen').slice(0, 120),
    createdAt: iso,
    updatedAt: iso,
    frames: [],
    steps: [],
    video: '',
  };
}

function normalizeFrame(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const file = validImageName(raw.file);
  if (!file) return null;
  return {
    file,
    windowTitle: String(raw.windowTitle || '').slice(0, 200),
    capturedAt: typeof raw.capturedAt === 'string' ? raw.capturedAt : '',
    width: Number(raw.width) || 0,
    height: Number(raw.height) || 0,
  };
}

function normalizeStep(raw, index, usedIds) {
  if (!raw || typeof raw !== 'object') return null;
  let id = typeof raw.id === 'string' && STEP_ID_RE.test(raw.id) && !usedIds.has(raw.id) ? raw.id : newStepId();
  while (usedIds.has(id)) id = newStepId();
  usedIds.add(id);
  return {
    id,
    title: cleanTitle(raw.title, `Step ${index + 1}`),
    instruction: cleanText(raw.instruction, 4000),
    image: validImageName(raw.image),
  };
}

/** Return a complete, valid guide built from any input. */
function normalizeGuide(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const seenFrames = new Set();
  const frames = (Array.isArray(source.frames) ? source.frames : [])
    .map(normalizeFrame)
    .filter((frame) => frame && !seenFrames.has(frame.file) && seenFrames.add(frame.file));
  const usedIds = new Set();
  const steps = (Array.isArray(source.steps) ? source.steps : [])
    .map((step, index) => normalizeStep(step, index, usedIds))
    .filter(Boolean);
  const fallbackDate = new Date().toISOString();
  return {
    id: String(source.id || ''),
    title: cleanTitle(source.title, 'New guide'),
    intro: cleanText(source.intro, 4000),
    category: cleanCategory(source.category),
    status: STATUSES.includes(source.status) ? source.status : steps.length > 0 ? 'ready' : 'draft',
    sourceName: String(source.sourceName || 'Screen').slice(0, 120),
    createdAt: typeof source.createdAt === 'string' ? source.createdAt : fallbackDate,
    updatedAt: typeof source.updatedAt === 'string' ? source.updatedAt : fallbackDate,
    frames,
    steps,
    video: source.video === 'video.webm' ? 'video.webm' : '',
  };
}

/**
 * Apply the AI plan to a guide.
 * plan: { title, intro, steps: [{ frame (0-based), title, instruction }] }
 * Only frames referenced by a step are kept. Steps that point to a frame that
 * does not exist are dropped, so a step is never invented without a frame.
 * Returns { guide, dropped } where dropped lists the removed frame files.
 */
function applyPlan(guide, plan, { now = new Date() } = {}) {
  const source = normalizeGuide(guide);
  const frames = source.frames;
  const used = new Set();
  const steps = [];
  for (const item of (plan && Array.isArray(plan.steps) ? plan.steps : [])) {
    const index = item && typeof item === 'object' ? frameNumber(item.frame) : NaN;
    if (!Number.isInteger(index) || index < 0 || index >= frames.length) continue;
    if (used.has(index)) continue;
    used.add(index);
    steps.push({
      id: newStepId(),
      title: cleanTitle(item.title, `Step ${steps.length + 1}`),
      instruction: cleanText(item.instruction, 4000),
      image: frames[index].file,
    });
  }
  const dropped = frames.filter((_, index) => !used.has(index)).map((frame) => frame.file);
  return {
    guide: {
      ...source,
      title: cleanTitle(plan && plan.title, source.title || 'New guide'),
      intro: cleanText(plan && plan.intro, 4000),
      steps,
      frames: frames.filter((_, index) => used.has(index)),
      status: steps.length > 0 ? 'ready' : 'draft',
      updatedAt: now.toISOString(),
    },
    dropped,
  };
}

function updateGuideText(guide, { title, intro }) {
  const source = normalizeGuide(guide);
  return {
    ...source,
    title: cleanTitle(title, source.title || 'New guide'),
    intro: intro === undefined ? source.intro : cleanText(intro, 4000),
  };
}

function updateStep(guide, stepId, { title, instruction }) {
  const source = normalizeGuide(guide);
  return {
    ...source,
    steps: source.steps.map((step) =>
      step.id === stepId
        ? {
            ...step,
            title: title === undefined ? step.title : cleanTitle(title, step.title || 'Step'),
            instruction: instruction === undefined ? step.instruction : cleanText(instruction, 4000),
          }
        : step
    ),
  };
}

function deleteStep(guide, stepId) {
  const source = normalizeGuide(guide);
  return { ...source, steps: source.steps.filter((step) => step.id !== stepId) };
}

/** Move a step one place up ('up') or down ('down'). */
function moveStep(guide, stepId, direction) {
  const source = normalizeGuide(guide);
  const index = source.steps.findIndex((step) => step.id === stepId);
  if (index < 0) return source;
  const target = direction === 'up' ? index - 1 : index + 1;
  return moveStepTo(source, stepId, target);
}

/** Move a step to a new position (0-based). Out-of-range positions are clamped. */
function moveStepTo(guide, stepId, targetIndex) {
  const source = normalizeGuide(guide);
  const index = source.steps.findIndex((step) => step.id === stepId);
  if (index < 0) return source;
  const steps = source.steps.slice();
  const [step] = steps.splice(index, 1);
  const target = Math.max(0, Math.min(steps.length, Number.isInteger(targetIndex) ? targetIndex : index));
  steps.splice(target, 0, step);
  return { ...source, steps };
}

/** Add a manual step at the end. Returns { guide, step }. */
function addStep(guide, { title, instruction, image } = {}) {
  const source = normalizeGuide(guide);
  const step = {
    id: newStepId(),
    title: cleanTitle(title, `Step ${source.steps.length + 1}`),
    instruction: cleanText(instruction, 4000),
    image: validImageName(image),
  };
  return { guide: { ...source, steps: [...source.steps, step] }, step };
}

/**
 * Save edits from the editor: title, intro, and the list of steps (order and text).
 * Images stay with the step id. Steps missing from the list are kept at the end.
 */
function saveEdits(guide, { title, intro, steps, category } = {}) {
  const source = normalizeGuide(guide);
  const byId = new Map(source.steps.map((step) => [step.id, step]));
  const nextSteps = [];
  const seen = new Set();
  for (const item of Array.isArray(steps) ? steps : []) {
    const existing = item && byId.get(item.id);
    if (!existing || seen.has(existing.id)) continue;
    seen.add(existing.id);
    nextSteps.push({
      ...existing,
      title: cleanTitle(item.title, existing.title || 'Step'),
      instruction: cleanText(item.instruction, 4000),
    });
  }
  for (const step of source.steps) {
    if (!seen.has(step.id)) nextSteps.push(step);
  }
  return {
    ...source,
    title: cleanTitle(title, source.title || 'New guide'),
    intro: intro === undefined ? source.intro : cleanText(intro, 4000),
    category: category === undefined ? source.category : cleanCategory(category),
    steps: nextSteps,
  };
}

module.exports = {
  GRID_WIDTH,
  GRID_HEIGHT,
  CELL_DELTA,
  MIN_CHANGED_FRACTION,
  STATUSES,
  frameNumber,
  frameChanged,
  makeId,
  newStepId,
  cleanCategory,
  newGuide,
  normalizeGuide,
  applyPlan,
  updateGuideText,
  updateStep,
  deleteStep,
  moveStep,
  moveStepTo,
  addStep,
  saveEdits,
};
