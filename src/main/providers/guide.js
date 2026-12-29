'use strict';

// Guide planning: shared prompt text and answer parsing for all providers.
// The model gets the kept frames in time order plus the active window title,
// and returns a title, an intro and one step per meaningful frame.

const { AiError } = require('./errors');
const { frameNumber } = require('../guideModel');

const GUIDE_SYSTEM =
  'You turn screen-recording frames into a short, clear step-by-step guide for a colleague. ' +
  'Use simple English and short sentences. Use only the frames you are given.';

/** Label for one frame, for example: Frame 2 (window: "Word"). */
function frameLabel(frame) {
  const title = frame && frame.windowTitle ? ` (window: "${String(frame.windowTitle).replace(/"/g, "'")}")` : '';
  return `Frame ${Number(frame && frame.index) + 1}${title}`;
}

/** Build the text prompt for the model. Frames are numbered from 1 in the prompt. */
function buildGuidePrompt(frames, language = 'en') {
  const list = Array.isArray(frames) ? frames : [];
  const lines = [];
  lines.push(`You get ${list.length} screen frames from one recording, in time order. Each frame has a number and, when known, the title of the active window.`);
  lines.push('');
  for (const frame of list) {
    lines.push(frameLabel(frame));
  }
  lines.push('');
  lines.push('Write a step-by-step guide that shows how to do the task in the frames.');
  lines.push('Rules:');
  lines.push('- Give the guide a short title and a one or two sentence intro that says what the reader will do.');
  lines.push('- Use one step for each meaningful change on screen. Drop frames that are duplicates or that do not add a needed step.');
  lines.push('- Merge tiny steps: when several frames only show small changes of the same action, write one step and use the clearest frame.');
  lines.push('- Every step MUST have a "frame" number from the list above. Never invent a step or a frame number that is not in the list.');
  lines.push('- Each step has a short title (2 to 6 words) and an instruction of one or two short sentences in simple English. Start the instruction with a verb, for example "Click ..." or "Type ...".');
  lines.push('- Do not mention frame numbers in the step text. Do not describe the window title unless it helps the reader.');
  lines.push(language === 'sv' ? '- Write the title, intro and steps in Swedish.' : '- Write the title, intro and steps in simple English.');
  lines.push('');
  lines.push('Answer with JSON only, with no text around it, in this shape:');
  lines.push('{"title": "Guide title", "intro": "Short intro.", "steps": [{"frame": 1, "title": "Short step title", "instruction": "One or two short sentences."}]}');
  return lines.join('\n');
}

/**
 * Read the guide plan from the model text.
 * frameCount is the number of frames given to the model.
 * Returns { title, intro, steps: [{ frame (0-based), title, instruction }] }.
 * Throws AiError('ai_failed', ...) when no usable steps can be read.
 */
function parseGuidePlan(text, frameCount) {
  const raw = String(text || '').trim();
  if (!raw) throw new AiError('ai_failed', 'The AI returned an empty answer.');

  let jsonText = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
  const first = jsonText.indexOf('{');
  const last = jsonText.lastIndexOf('}');
  if (first > 0 || (last > first && last < jsonText.length - 1)) {
    jsonText = first >= 0 && last > first ? jsonText.slice(first, last + 1) : jsonText;
  }

  let data;
  try {
    data = JSON.parse(jsonText);
  } catch {
    throw new AiError('ai_failed', 'The AI answer could not be read as a guide.');
  }
  if (!data || typeof data !== 'object') {
    throw new AiError('ai_failed', 'The AI answer could not be read as a guide.');
  }

  const rawSteps = (Array.isArray(data.steps) ? data.steps : [])
    .map((item) => (item && typeof item === 'object' ? frameNumber(item.frame) : NaN))
    .filter((value) => Number.isFinite(value));
  // Frames are asked for as 1..N. If the model counted from 0 instead, accept that too.
  const zeroBased = rawSteps.some((value) => value === 0) && !rawSteps.some((value) => value === frameCount);

  const seen = new Set();
  const steps = [];
  for (const item of Array.isArray(data.steps) ? data.steps : []) {
    if (!item || typeof item !== 'object') continue;
    const value = frameNumber(item.frame);
    if (!Number.isInteger(value)) continue;
    const index = zeroBased ? value : value - 1;
    if (index < 0 || index >= frameCount) continue;
    if (seen.has(index)) continue;
    const instruction = typeof item.instruction === 'string' ? item.instruction.trim() : '';
    if (!instruction) continue;
    seen.add(index);
    const title = typeof item.title === 'string' && item.title.trim() ? item.title.trim() : `Step ${steps.length + 1}`;
    steps.push({ frame: index, title, instruction });
  }

  if (steps.length === 0) {
    throw new AiError('ai_failed', 'The AI did not find any clear steps in the frames.');
  }
  const title = typeof data.title === 'string' && data.title.trim() ? data.title.trim() : 'Guide';
  const intro = typeof data.intro === 'string' ? data.intro.trim() : '';
  return { title, intro, steps };
}

module.exports = { GUIDE_SYSTEM, frameLabel, buildGuidePrompt, parseGuidePlan };
