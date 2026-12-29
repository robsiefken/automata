'use strict';

// Tests for voice narration in Guides: the narration plan (what the voice reads
// and which part of the recording video belongs to each step) and the narrator
// callback used to wait for the voice.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const rendererDir = path.join(__dirname, '..', 'src', 'renderer');
const load = (file) => import(pathToFileURL(path.join(rendererDir, file)).href);

// ---------- Sample guides ----------

const BASE = '2026-12-21T14:15:00.000Z';
const at = (seconds) => new Date(Date.parse(BASE) + seconds * 1000).toISOString();

function sampleGuide(overrides = {}) {
  return {
    id: 'guide-20261221-141500-a1b2',
    title: 'Make a table in Word',
    intro: 'This guide shows how to add a table in Word and fill it with numbers.',
    status: 'ready',
    sourceName: 'Screen 1',
    createdAt: BASE,
    updatedAt: BASE,
    frames: [
      { file: 'frame-0001.png', windowTitle: 'Budget 2026 - Word', capturedAt: at(1), width: 1280, height: 720 },
      { file: 'frame-0002.png', windowTitle: 'Insert Table - Word', capturedAt: at(6), width: 1280, height: 720 },
      { file: 'frame-0003.png', windowTitle: 'Budget 2026 - Word', capturedAt: at(12), width: 1280, height: 720 },
    ],
    steps: [
      { id: 's-1a2b3c4d', title: 'Open the Insert tab', instruction: 'Click Insert at the top of Word.', image: 'frame-0001.png' },
      { id: 's-2b3c4d5e', title: 'Choose a table', instruction: 'Click Table and pick 3 x 3 cells.', image: 'frame-0002.png' },
      { id: 's-3c4d5e6f', title: 'Type the numbers', instruction: 'Click in a cell and type the numbers. Press Tab to go to the next cell.', image: 'frame-0003.png' },
    ],
    video: 'video.webm',
    ...overrides,
  };
}

// ---------- Speech text ----------

test('endSentence adds a full stop only when one is missing', async () => {
  const { endSentence } = await load('narration.js');
  assert.equal(endSentence('Open the Insert tab'), 'Open the Insert tab.');
  assert.equal(endSentence('Click Insert at the top of Word.'), 'Click Insert at the top of Word.');
  assert.equal(endSentence('Choose one:'), 'Choose one:');
  assert.equal(endSentence('  too   many   spaces  '), 'too many spaces.');
  assert.equal(endSentence(''), '');
  assert.equal(endSentence(null), '');
});

test('stepSpeech reads the step number, title and instruction once', async () => {
  const { stepSpeech } = await load('narration.js');
  assert.equal(
    stepSpeech({ title: 'Open the Insert tab', instruction: 'Click Insert at the top of Word.' }, 0, 3),
    'Step 1 of 3. Open the Insert tab. Click Insert at the top of Word.'
  );
  assert.equal(stepSpeech({ title: 'Open the Insert tab', instruction: 'Open the Insert tab' }, 1, 3), 'Step 2 of 3. Open the Insert tab.');
  assert.equal(stepSpeech({ title: 'Open the Insert tab', instruction: '' }, 2, 3), 'Step 3 of 3. Open the Insert tab.');
  assert.equal(stepSpeech({ title: '', instruction: 'Just do this.' }, 0, 1), 'Step 1 of 1. Just do this.');
});

test('introSpeech reads the guide title and intro without repeats', async () => {
  const { introSpeech } = await load('narration.js');
  assert.equal(introSpeech({ title: 'Travel rules', intro: 'Read this first.' }), 'Travel rules. Read this first.');
  assert.equal(introSpeech({ title: 'Travel rules', intro: 'Travel rules' }), 'Travel rules.');
  assert.equal(introSpeech({ title: 'Travel rules', intro: '' }), 'Travel rules.');
  assert.equal(introSpeech({ title: '', intro: 'Read this first.' }), 'Read this first.');
  assert.equal(introSpeech({ title: '', intro: '' }), '');
});

test('estimateSpeechSeconds gives a small floor and grows with the words', async () => {
  const { estimateSpeechSeconds, MIN_SPEECH_SECONDS } = await load('narration.js');
  assert.equal(estimateSpeechSeconds(''), 0);
  assert.equal(estimateSpeechSeconds('Hello.'), MIN_SPEECH_SECONDS);
  const long = estimateSpeechSeconds('one two three four five six seven eight nine ten eleven twelve thirteen');
  assert.ok(long > MIN_SPEECH_SECONDS, 'a long sentence needs more time than a short one');
  assert.ok(long > 4.5 && long < 6, `about 5 seconds for 13 words, got ${long}`);
});

// ---------- Narration plan: no video ----------

test('narration plan without a video reads the intro and each step with its screenshot', async () => {
  const { buildNarrationSegments } = await load('narration.js');
  const guide = sampleGuide({ video: '' });
  const segments = buildNarrationSegments(guide);
  assert.equal(segments.length, 4);

  const [intro, one, two, three] = segments;
  assert.equal(intro.stepId, '');
  assert.equal(intro.label, 'Make a table in Word');
  assert.match(intro.speech, /^Make a table in Word\. This guide shows/);
  assert.equal(intro.image, 'frame-0001.png');
  assert.equal(intro.video, null);

  assert.equal(one.stepId, 's-1a2b3c4d');
  assert.equal(one.label, 'Step 1 of 3: Open the Insert tab');
  assert.equal(one.speech, 'Step 1 of 3. Open the Insert tab. Click Insert at the top of Word.');
  assert.equal(one.image, 'frame-0001.png');
  assert.equal(one.video, null);
  assert.equal(two.label, 'Step 2 of 3: Choose a table');
  assert.equal(three.label, 'Step 3 of 3: Type the numbers');
  for (const segment of segments) assert.equal(segment.video, null, 'no video means no video part');
});

test('narration plan reads the steps in their current order and skips an empty intro', async () => {
  const { buildNarrationSegments } = await load('narration.js');
  const guide = sampleGuide({
    video: '',
    title: 'My guide',
    intro: '',
    steps: [
      { id: 's-aaaaaaaa', title: 'Second first', instruction: 'Do this now.', image: 'frame-0002.png' },
      { id: 's-bbbbbbbb', title: 'First now', instruction: '', image: '' },
    ],
  });
  const segments = buildNarrationSegments(guide);
  assert.deepEqual(segments.map((s) => s.label), ['My guide', 'Step 1 of 2: Second first', 'Step 2 of 2: First now']);
  assert.equal(segments[1].stepId, 's-aaaaaaaa');
  assert.equal(segments[2].stepId, 's-bbbbbbbb');
  assert.equal(segments[2].speech, 'Step 2 of 2. First now.');
  assert.equal(segments[2].image, '');
});

test('narration plan is empty when the guide has no steps', async () => {
  const { buildNarrationSegments } = await load('narration.js');
  assert.deepEqual(buildNarrationSegments(sampleGuide({ steps: [] })), []);
  assert.deepEqual(buildNarrationSegments({}), []);
});

// ---------- Narration plan: with the recording video ----------

test('each recorded step gets the matching part of the video, timed from the kept frames', async () => {
  const { buildNarrationSegments } = await load('narration.js');
  const segments = buildNarrationSegments(sampleGuide());
  const [intro, one, two, three] = segments;

  // Intro: from the start of the recording to just after the first step starts.
  assert.ok(intro.video, 'the intro uses the video when there is one');
  assert.equal(intro.video.start, 0);
  assert.ok(intro.video.end >= intro.video.start + 1.5 - 0.001);

  // Step 1 frame was captured 1 s after the recording started; step 2 frame at 6 s.
  assert.equal(one.video.start, 1);
  assert.equal(one.video.end, 6);
  assert.equal(two.video.start, 6);
  assert.equal(two.video.end, 12);
  assert.equal(three.video.start, 12);
  assert.ok(three.video.end >= 12 + 1.5 - 0.001, 'the last step plays for the length of its words');
  assert.ok(three.video.end > 12 + 4, 'the last step has enough time for its long instruction');

  // Without the video file the plan has no video parts, even when frames have times.
  const noVideo = buildNarrationSegments(sampleGuide({ video: '' }));
  for (const segment of noVideo) assert.equal(segment.video, null);
});

test('a manual step uses its own screenshot instead of the video', async () => {
  const { buildNarrationSegments } = await load('narration.js');
  const guide = sampleGuide();
  guide.steps.splice(1, 0, { id: 's-99999999', title: 'Check the list', instruction: 'Make sure Word is open.', image: 'manual-1.png' });
  const segments = buildNarrationSegments(guide);
  const manual = segments.find((s) => s.stepId === 's-99999999');
  assert.equal(manual.video, null);
  assert.equal(manual.image, 'manual-1.png');
  assert.equal(manual.label, 'Step 2 of 4: Check the list');

  // Step 1 still runs to the start of the next recorded step (step 3 at 6 s).
  const one = segments.find((s) => s.stepId === 's-1a2b3c4d');
  assert.equal(one.video.start, 1);
  assert.equal(one.video.end, 6);
});

test('frames without capture times give no video parts; the steps still read', async () => {
  const { buildNarrationSegments } = await load('narration.js');
  const guide = sampleGuide();
  guide.frames = guide.frames.map((frame) => ({ ...frame, capturedAt: '' }));
  guide.createdAt = '';
  const segments = buildNarrationSegments(guide);
  assert.equal(segments.length, 4);
  for (const segment of segments) assert.equal(segment.video, null);
  assert.match(segments[1].speech, /^Step 1 of 3\. Open the Insert tab\./);
});

test('the recording base falls back to the earliest frame when createdAt is missing or later', async () => {
  const { recordingBaseMs } = await load('narration.js');
  assert.equal(recordingBaseMs(sampleGuide()), Date.parse(BASE));
  // createdAt after the first frame (clock skew): use the earliest frame.
  assert.equal(recordingBaseMs(sampleGuide({ createdAt: at(30) })), Date.parse(at(1)));
  assert.equal(recordingBaseMs(sampleGuide({ createdAt: '' })), Date.parse(at(1)));
  assert.ok(Number.isNaN(recordingBaseMs(sampleGuide({ createdAt: '', frames: [] }))));
});

test('video parts never overlap their own start and odd frame order is clamped', async () => {
  const { buildNarrationSegments, MIN_SEGMENT_SECONDS } = await load('narration.js');
  const guide = sampleGuide();
  // Step 2 points to a frame captured BEFORE step 1.
  guide.steps[1].image = 'frame-0001.png';
  guide.steps[0].image = 'frame-0002.png';
  const segments = buildNarrationSegments(guide);
  const one = segments[1];
  const two = segments[2];
  assert.equal(one.video.start, 6);
  assert.ok(one.video.end >= one.video.start + MIN_SEGMENT_SECONDS);
  assert.equal(two.video.start, 1);
  assert.ok(two.video.end >= two.video.start + MIN_SEGMENT_SECONDS);
});

// ---------- Narrator onEnd callback ----------

test('narrator reports when speech ends, fails, is replaced or is stopped', async () => {
  const spoken = [];
  class FakeUtterance {
    constructor(text) {
      this.text = text;
    }
  }
  const synth = {
    cancelled: 0,
    getVoices() {
      return [{ voiceURI: 'voice-1', lang: 'en-US', default: true }];
    },
    cancel() {
      this.cancelled += 1;
    },
    speak(utterance) {
      spoken.push(utterance);
    },
  };
  const previousWindow = globalThis.window;
  globalThis.window = { speechSynthesis: synth, SpeechSynthesisUtterance: FakeUtterance };
  try {
    const { createNarrator } = await load('speech.js');
    const states = [];
    const narrator = createNarrator((speaking) => states.push(speaking));

    // Normal end.
    const endsA = [];
    const started = await narrator.speak('Hello there', { voiceURI: 'voice-1', rate: 1, language: 'en', onEnd: (ok) => endsA.push(ok) });
    assert.equal(started, true);
    assert.equal(spoken[0].text, 'Hello there');
    assert.equal(spoken[0].voice.voiceURI, 'voice-1');
    assert.deepEqual(states, [true]);
    spoken[0].onend();
    assert.deepEqual(endsA, [true]);
    assert.deepEqual(states, [true, false]);

    // Error.
    const endsB = [];
    await narrator.speak('Second', { onEnd: (ok) => endsB.push(ok) });
    spoken[1].onerror();
    assert.deepEqual(endsB, [false]);

    // Stop.
    const endsC = [];
    await narrator.speak('Third', { onEnd: (ok) => endsC.push(ok) });
    narrator.stop();
    assert.deepEqual(endsC, [false]);
    assert.equal(narrator.speaking, false);

    // A new text replaces the old one: the old one hears false, the new one true.
    const endsD = [];
    await narrator.speak('Old', { onEnd: (ok) => endsD.push(ok) });
    const endsE = [];
    await narrator.speak('New', { onEnd: (ok) => endsE.push(ok) });
    assert.deepEqual(endsD, [false]);
    assert.deepEqual(endsE, []);
    spoken[spoken.length - 1].onend();
    assert.deepEqual(endsE, [true]);

    // No voice support: speak says no and onEnd is not left waiting.
    globalThis.window = {};
    const endsF = [];
    const none = await narrator.speak('Quiet', { onEnd: (ok) => endsF.push(ok) });
    assert.equal(none, false);
    assert.deepEqual(endsF, []);
  } finally {
    globalThis.window = previousWindow;
  }
});
