// Voice narration plan for a guide: what the Windows voice reads for each step,
// and which part of the guide's saved recording video (video.webm) belongs to
// that step. Pure functions only (no DOM, no timers), so the plan is easy to test.

export const MIN_SEGMENT_SECONDS = 1.5;
export const MIN_SPEECH_SECONDS = 1.2;
export const WORDS_PER_SECOND = 2.6; // a calm reading speed
export const SEGMENT_PAUSE_MS = 400; // small pause between steps

function clean(value) {
  return String(value === null || value === undefined ? '' : value).replace(/\s+/g, ' ').trim();
}

/** End a sentence with a full stop when it has no ending mark yet. */
export function endSentence(text) {
  const value = clean(text);
  if (!value) return '';
  return /[.!?:;,]$/.test(value) ? value : `${value}.`;
}

/** Rough time the voice needs for a text, in seconds. */
export function estimateSpeechSeconds(text) {
  const words = clean(text).split(' ').filter(Boolean).length;
  if (words === 0) return 0;
  return Math.max(MIN_SPEECH_SECONDS, words / WORDS_PER_SECOND);
}

/** Words for one step: "Step 2 of 5. Title. Instruction." */
export function stepSpeech(step, index, total) {
  const title = endSentence(step && step.title);
  const instruction = endSentence(step && step.instruction);
  const parts = [`Step ${index + 1} of ${total}.`];
  if (title) parts.push(title);
  if (instruction && instruction !== title) parts.push(instruction);
  return parts.join(' ');
}

/** Words before the steps: the guide title and the intro. */
export function introSpeech(guide) {
  const title = endSentence(guide && guide.title);
  const intro = endSentence(guide && guide.intro);
  if (title && intro && intro !== title) return `${title} ${intro}`;
  return title || intro;
}

function timeMs(value) {
  const ms = Date.parse(String(value || ''));
  return Number.isFinite(ms) ? ms : NaN;
}

/**
 * When the recording video starts. The guide is created when the recording
 * starts, so guide.createdAt is the best estimate. The earliest kept frame is
 * the fallback. Returns NaN when no time is known.
 */
export function recordingBaseMs(guide) {
  const frames = Array.isArray(guide && guide.frames) ? guide.frames : [];
  const times = frames.map((frame) => timeMs(frame && frame.capturedAt)).filter(Number.isFinite);
  const earliest = times.length > 0 ? Math.min(...times) : NaN;
  const created = timeMs(guide && guide.createdAt);
  if (Number.isFinite(created) && (!Number.isFinite(earliest) || created <= earliest)) return created;
  return earliest;
}

function frameTimes(guide) {
  const map = new Map();
  for (const frame of Array.isArray(guide && guide.frames) ? guide.frames : []) {
    const ms = timeMs(frame && frame.capturedAt);
    if (frame && frame.file && Number.isFinite(ms)) map.set(frame.file, ms);
  }
  return map;
}

/**
 * Build the narration segments for a guide, in play order:
 * the title and intro first (when there is text for them), then one segment per step.
 *
 * Each segment:
 *   stepId    id of the step ('' for the intro)
 *   label     short line for the screen, for example "Step 2 of 3: Choose a table"
 *   speech    words for the Windows voice
 *   image     guide image file to show when no video part is used ('' when none)
 *   video     { start, end } in seconds of the recording video, or null
 *
 * A step gets a video part only when the guide has a video and the step's
 * screenshot is a kept frame with a capture time. A manual step (own screenshot
 * or none) has video: null and is read with its screenshot instead.
 */
export function buildNarrationSegments(guide) {
  const steps = Array.isArray(guide && guide.steps) ? guide.steps : [];
  if (steps.length === 0) return [];
  const total = steps.length;
  const hasVideo = Boolean(guide.video);
  const base = hasVideo ? recordingBaseMs(guide) : NaN;
  const times = hasVideo ? frameTimes(guide) : new Map();

  const raw = [];
  const intro = introSpeech(guide);
  if (intro) {
    const firstFrame = Array.isArray(guide.frames) && guide.frames[0] ? clean(guide.frames[0].file) : '';
    const image = clean(steps[0] && steps[0].image) || firstFrame;
    raw.push({
      stepId: '',
      label: clean(guide.title) || 'Guide',
      speech: intro,
      image,
      start: Number.isFinite(base) ? 0 : null,
    });
  }

  steps.forEach((step, index) => {
    const image = clean(step && step.image);
    const start = Number.isFinite(base) && image && times.has(image) ? Math.max(0, (times.get(image) - base) / 1000) : null;
    raw.push({
      stepId: clean(step && step.id),
      label: `Step ${index + 1} of ${total}: ${clean(step && step.title) || `Step ${index + 1}`}`,
      speech: stepSpeech(step, index, total),
      image,
      start,
    });
  });

  // The video part ends where the next part starts. The last part runs to the
  // end of the words plus a small margin. Every part lasts at least a moment.
  return raw.map((segment, index) => {
    const { start, ...rest } = segment;
    if (start === null) return { ...rest, video: null };
    const next = raw.slice(index + 1).find((other) => other.start !== null);
    const spoken = estimateSpeechSeconds(segment.speech) + 0.6;
    const end = next ? Math.max(start + MIN_SEGMENT_SECONDS, next.start) : start + Math.max(MIN_SEGMENT_SECONDS, spoken);
    return { ...rest, video: { start, end } };
  });
}
