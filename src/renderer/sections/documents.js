// Documents: open a file, show its text, summarize it, ask about it, rewrite it
// with an instruction, or write an email reply. Save the result as a new file.
// Voice: dictate the instruction, transcribe an audio file, and read answers aloud.

import { el, clear, sectionHead, setStatus, errorMessage } from '../ui.js';
import { createRecorder } from '../voice.js';
import { createNarrator } from '../speech.js';

const DOC_SYSTEM =
  'You are a careful document assistant. Follow the instruction exactly. Use simple, clear English unless asked for another language. ' +
  'Return plain text. You may use simple Markdown: "# " for headings and "- " for bullet points.';

const FORMATS = [
  { id: 'docx', label: 'Word document (.docx)', ext: 'docx', filter: 'Word document' },
  { id: 'txt', label: 'Plain text (.txt)', ext: 'txt', filter: 'Text file' },
  { id: 'md', label: 'Markdown (.md)', ext: 'md', filter: 'Markdown file' },
  { id: 'eml', label: 'Email draft (.eml)', ext: 'eml', filter: 'Email file' },
];

// Section state stays while the app is open.
let doc = null;
let result = null; // { text, action, format }
let busy = false;

function baseName(filePath) {
  const name = String(filePath || '').replace(/^.*[\\/]/, '');
  return name.replace(/\.[^.]+$/, '') || 'document';
}

function folderOf(filePath) {
  const value = String(filePath || '');
  const index = Math.max(value.lastIndexOf('\\'), value.lastIndexOf('/'));
  return index >= 0 ? value.slice(0, index) : '';
}

function separatorOf(filePath) {
  return String(filePath || '').includes('\\') ? '\\' : '/';
}

function samePath(a, b) {
  const norm = (value) => String(value || '').replace(/\//g, '\\').toLowerCase();
  return norm(a) === norm(b);
}

function defaultFormatFor(action) {
  if (action === 'reply') return 'eml';
  if (doc && doc.kind === 'docx') return 'docx';
  if (doc && doc.kind === 'md') return 'md';
  return 'txt';
}

function suggestedName(action, ext) {
  const base = baseName(doc ? doc.path : 'document');
  if (action === 'reply') return `reply-${base}.${ext}`;
  const suffix = action === 'summary' ? 'summary' : action === 'ask' ? 'answer' : 'edited';
  return `${base}-${suffix}.${ext}`;
}

function buildPrompt(action, instruction) {
  const text = doc ? doc.text : '';
  const label = doc ? doc.name : 'document';
  if (action === 'reply') {
    if (doc && doc.kind === 'eml' && doc.headers) {
      const h = doc.headers;
      const headerLines = [
        h.from ? `From: ${h.from}` : '',
        h.to ? `To: ${h.to}` : '',
        h.subject ? `Subject: ${h.subject}` : '',
        h.date ? `Date: ${h.date}` : '',
      ].filter(Boolean);
      return (
        'Write a reply to the email below. Reply in the same language as the email. Return only the reply text, with no extra comment.\n\n' +
        `--- Email headers ---\n${headerLines.join('\n')}\n\n--- Email body ---\n${doc.body || text}\n--- End of email ---` +
        (instruction ? `\n\nExtra instruction: ${instruction}` : '')
      );
    }
    return (
      'Write an email reply about the document below. Reply in the same language as the document. Return only the reply text, with no extra comment.' +
      (instruction ? `\n\nExtra instruction: ${instruction}` : '') +
      `\n\n--- Document: ${label} ---\n${text}\n--- End of document ---`
    );
  }
  if (action === 'summary') {
    return (
      'Summarize the document below in simple English. Start with a short overview, then list the most important points as bullets.' +
      (instruction ? `\n\nExtra instruction: ${instruction}` : '') +
      `\n\n--- Document: ${label} ---\n${text}\n--- End of document ---`
    );
  }
  if (action === 'ask') {
    return (
      'Answer this question about the document below. If the answer is not in the document, say so clearly.' +
      `\n\nQuestion: ${instruction}` +
      `\n\n--- Document: ${label} ---\n${text}\n--- End of document ---`
    );
  }
  return (
    `Rewrite the document below using this instruction: ${instruction}\n\n` +
    'Return only the rewritten document. Keep the original language unless the instruction says otherwise. ' +
    `Do not add comments before or after the document.\n\n--- Document: ${label} ---\n${text}\n--- End of document ---`
  );
}

function mount(root) {
  let settings = null;
  let narrator = null;
  let recorder = null;

  const status = el('div', { class: 'status' });
  const warning = el('div', { class: 'status' });
  const docName = el('span', { class: 'muted' });
  const docText = el('textarea', { class: 'code-area', readonly: true, 'aria-label': 'Document text', placeholder: 'No document is open.' });
  const instruction = el('input', { type: 'text', placeholder: 'Optional for Summarize and Reply. Required for Ask and Rewrite.', 'aria-label': 'Instruction or question' });
  const formatSelect = el('select', { 'aria-label': 'File format' });
  for (const format of FORMATS) formatSelect.append(el('option', { value: format.id, text: format.label }));

  const openBtn = el('button', { class: 'btn primary', type: 'button', text: 'Open file...' });
  const summaryBtn = el('button', { class: 'btn', type: 'button', text: 'Summarize' });
  const askBtn = el('button', { class: 'btn', type: 'button', text: 'Ask question' });
  const rewriteBtn = el('button', { class: 'btn', type: 'button', text: 'Rewrite / edit' });
  const replyBtn = el('button', { class: 'btn', type: 'button', text: 'Write email reply' });
  const saveBtn = el('button', { class: 'btn primary', type: 'button', text: 'Save as new file...' });

  const dictateBtn = el('button', { class: 'btn', type: 'button', text: '🎤 Dictate', title: 'Record your voice and put the text in the instruction box' });
  const audioBtn = el('button', { class: 'btn', type: 'button', text: 'Audio file...', title: 'Transcribe an audio file into the instruction box' });
  const recordingHost = el('div', { class: 'recording-host' });
  const readAloudBox = el('input', { type: 'checkbox', 'aria-label': 'Read aloud' });
  const stopSpeakingBtn = el('button', { class: 'btn small', type: 'button', text: '⏹ Stop speaking', disabled: true });

  const resultPanel = el('div', { class: 'panel' });
  const resultTitle = el('h2', { text: 'Result' });
  const resultText = el('textarea', { class: 'code-area', 'aria-label': 'Result text', placeholder: 'The result from the assistant appears here. You can edit it before you save.' });
  const saveStatus = el('div', { class: 'status' });
  const resultHint = el('p', { class: 'muted small', text: 'Check the result and edit it if you want. Then save it as a new file. The original file is never changed without asking.' });

  const actionButtons = [summaryBtn, askBtn, rewriteBtn, replyBtn, saveBtn];
  const ACTION_LABELS = { summary: 'Summary', ask: 'Answer', rewrite: 'Rewritten document', reply: 'Reply draft' };

  function isLocked() {
    return busy || (recorder && recorder.busy);
  }

  function refreshButtons() {
    const locked = isLocked();
    for (const button of [summaryBtn, askBtn, rewriteBtn, replyBtn]) {
      button.disabled = locked || !doc;
    }
    saveBtn.disabled = locked || !doc || !result;
    openBtn.disabled = locked;
    dictateBtn.disabled = locked;
    audioBtn.disabled = locked;
  }

  function setBusy(value) {
    busy = value;
    for (const button of actionButtons) button.disabled = value || !doc;
    openBtn.disabled = value;
    summaryBtn.textContent = value ? 'Working...' : 'Summarize';
    saveBtn.disabled = value || !doc || !result;
    dictateBtn.disabled = value;
    audioBtn.disabled = value;
  }

  function renderDoc() {
    if (!doc) {
      docName.textContent = 'No file is open.';
      docText.value = '';
      setStatus(warning, '');
      setStatus(status, '');
    } else {
      docName.textContent = `${doc.name}  —  ${doc.path}`;
      docName.title = doc.path;
      docText.value = doc.text || '';
      if (doc.warning) setStatus(warning, doc.warning, 'warn');
      else setStatus(warning, '');
    }
  }

  function renderResult() {
    if (!result) {
      resultPanel.classList.add('hidden');
      return;
    }
    resultPanel.classList.remove('hidden');
    resultTitle.textContent = `Result: ${ACTION_LABELS[result.action] || 'Answer'}`;
    resultText.value = result.text;
    formatSelect.value = result.format;
    saveBtn.disabled = isLocked() || !doc;
    setStatus(saveStatus, '');
  }

  async function onOpen() {
    if (isLocked()) return;
    setStatus(status, '');
    try {
      const picked = await window.desk.dialog.pickDocument();
      if (picked.canceled) return;
      const opened = await window.desk.docs.open(picked.path);
      doc = opened;
      result = null;
      instruction.value = '';
      if (narrator) narrator.stop();
      renderDoc();
      renderResult();
      refreshButtons();
    } catch (err) {
      setStatus(status, errorMessage(err), 'error');
    }
  }

  async function run(action) {
    if (isLocked()) return;
    if (!doc) {
      setStatus(status, 'Open a file first.', 'error');
      return;
    }
    if (doc.warning && !doc.text) {
      setStatus(status, 'There is no text in this file to work with. ' + doc.warning, 'error');
      return;
    }
    const extra = instruction.value.trim();
    if ((action === 'ask' || action === 'rewrite') && !extra) {
      setStatus(status, action === 'ask' ? 'Write a question first.' : 'Write an instruction first.', 'error');
      instruction.focus();
      return;
    }
    setStatus(status, '');
    if (narrator) narrator.stop();
    setBusy(true);
    try {
      const prompt = buildPrompt(action, extra);
      const answer = await window.desk.ai.chat({ system: DOC_SYSTEM, messages: [{ role: 'user', text: prompt }] });
      result = { text: answer.text, action, format: defaultFormatFor(action) };
      renderResult();
      setStatus(status, 'Done. Check the result below and save it as a new file.', 'ok');
      if (readAloudBox.checked && narrator && settings) {
        narrator.speak(answer.text, {
          voiceURI: settings.voice.narrationVoice,
          rate: settings.voice.rate,
          language: settings.voice.language,
        });
      }
    } catch (err) {
      setStatus(status, errorMessage(err), 'error');
    } finally {
      setBusy(false);
      refreshButtons();
    }
  }

  async function onSave() {
    if (isLocked()) return;
    if (!doc || !result) {
      setStatus(saveStatus, 'There is no result to save yet.', 'error');
      return;
    }
    const text = resultText.value;
    if (!text.trim()) {
      setStatus(saveStatus, 'The result is empty. Nothing to save.', 'error');
      return;
    }
    const format = FORMATS.find((item) => item.id === formatSelect.value) || FORMATS[1];
    const suggested = suggestedName(result.action, format.ext);
    const defaultPath = `${folderOf(doc.path)}${separatorOf(doc.path)}${suggested}`;
    try {
      const picked = await window.desk.dialog.saveFile({
        title: 'Save as new file',
        defaultPath,
        filters: [{ name: format.filter, extensions: [format.ext] }],
      });
      if (picked.canceled || !picked.path) return;

      // Never replace the opened file without asking.
      if (samePath(picked.path, doc.path)) {
        const confirmed = await window.desk.dialog.confirmOverwrite(doc.path);
        if (!confirmed) {
          setStatus(saveStatus, 'Not saved. The original file was kept.', 'info');
          return;
        }
      }

      const original =
        doc.kind === 'eml'
          ? { headers: doc.headers || {}, body: doc.body || '' }
          : { headers: {}, body: doc.text || '' };
      const saved = await window.desk.docs.save({ path: picked.path, format: format.id, text, original });
      setStatus(saveStatus, `Saved: ${saved.path}`, 'ok');
    } catch (err) {
      setStatus(saveStatus, errorMessage(err), 'error');
    }
  }

  function onTranscript(text, info) {
    const current = instruction.value;
    const needsSpace = current.length > 0 && !/\s$/.test(current);
    instruction.value = `${current}${needsSpace ? ' ' : ''}${text}`;
    instruction.focus();
    let note = 'Text added to the instruction box. Check it, then choose a button below.';
    if (info.kept && info.savedPath) note += ` The recording is saved in: ${info.savedPath}`;
    setStatus(status, note, 'ok');
  }

  narrator = createNarrator((speaking) => {
    stopSpeakingBtn.disabled = !speaking;
  });

  recorder = createRecorder({
    bannerHost: recordingHost,
    getDeviceId: () => (settings && settings.voice.micDeviceId) || '',
    setStatus: (message, type) => setStatus(status, message, type),
    onTranscript,
    onBusyChange: refreshButtons,
  });

  openBtn.addEventListener('click', onOpen);
  summaryBtn.addEventListener('click', () => run('summary'));
  askBtn.addEventListener('click', () => run('ask'));
  rewriteBtn.addEventListener('click', () => run('rewrite'));
  replyBtn.addEventListener('click', () => run('reply'));
  saveBtn.addEventListener('click', onSave);
  dictateBtn.addEventListener('click', () => recorder.start({ mode: 'dictate', label: 'Dictating' }));
  audioBtn.addEventListener('click', () => recorder.transcribeFile());
  readAloudBox.addEventListener('change', () => {
    const value = readAloudBox.checked;
    if (settings) settings.voice.readAloud = value;
    if (!value && narrator) narrator.stop();
    window.desk.settings
      .setReadAloud(value)
      .then((info) => {
        settings = info.settings;
      })
      .catch((err) => setStatus(status, errorMessage(err), 'error'));
  });
  stopSpeakingBtn.addEventListener('click', () => {
    if (narrator) narrator.stop();
  });

  root.append(
    sectionHead(
      'Documents',
      'Open a document and read its text. Summarize it, ask questions about it, rewrite it, or write an email reply. Save the result as a new file.',
      [
        el(
          'div',
          { class: 'head-tools' },
          el('label', { class: 'check-row toggle' }, readAloudBox, el('span', { text: 'Read aloud' })),
          stopSpeakingBtn,
          openBtn
        ),
      ]
    ),
    el('div', { class: 'row' }, el('span', { class: 'small', text: '📄' }), docName),
    warning,
    status,
    el(
      'div',
      { class: 'scroll stack' },
      el(
        'div',
        { class: 'panel' },
        el('h2', { text: 'Document text' }),
        docText,
        el('p', { class: 'muted small', text: 'Supported files: Word (.docx), PDF (.pdf), plain text (.txt), Markdown (.md) and email (.eml). PDF text is read only; scanned PDFs may have no text.' })
      ),
      el(
        'div',
        { class: 'panel' },
        el('h2', { text: 'What do you want to do?' }),
        el('div', { class: 'field' }, el('label', { htmlFor: 'doc-instruction', text: 'Instruction or question' })),
        (() => {
          instruction.id = 'doc-instruction';
          return instruction;
        })(),
        el('div', { class: 'row' }, dictateBtn, audioBtn, el('span', { class: 'muted small', text: 'Dictate or choose an audio file to fill the instruction box with your words.' })),
        recordingHost,
        el('div', { class: 'row' }, summaryBtn, askBtn, rewriteBtn, replyBtn),
        el('p', {
          class: 'muted small',
          text: 'Summarize needs no instruction. Ask question and Rewrite / edit need an instruction above. Write email reply makes a reply draft from the opened email (or from the open document).',
        })
      ),
      resultPanel
    )
  );

  resultPanel.append(resultTitle, resultText, resultHint, el('div', { class: 'row' }, formatSelect, saveBtn), saveStatus);

  renderDoc();
  renderResult();
  refreshButtons();

  window.desk.settings
    .get()
    .then((info) => {
      settings = info.settings;
      readAloudBox.checked = settings.voice.readAloud === true;
    })
    .catch(() => {
      // Keep the default (off) if settings cannot be read.
    });

  return () => {
    if (narrator) narrator.stop();
    if (recorder) recorder.destroy();
  };
}

export const documentsSection = {
  id: 'documents',
  title: 'Documents',
  icon: '📄',
  mount,
};
