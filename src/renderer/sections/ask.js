// Ask: a chat box. Attach files (docx, pdf, txt, md, eml, images) and ask questions.
// Voice: dictate into the message box, talk to the assistant directly, or transcribe an audio file.

import { el, clear, sectionHead, setStatus, errorMessage } from '../ui.js';
import { createRecorder } from '../voice.js';
import { createNarrator } from '../speech.js';

const SYSTEM_PROMPT =
  'You are a helpful personal assistant for Rob, Director of IT at the Swedish Institute. ' +
  'Give clear, practical answers in simple English unless the user writes in another language or asks for one. ' +
  'When file contents are attached, use them as the main source and say clearly when the files do not contain the answer.';

const TOOL_LABELS = {
  calculate: 'Calculator',
  search_files: 'File search',
  read_office_file: 'Read file',
  create_office_file: 'Create file',
};

// The conversation stays in memory while the app is open.
let history = []; // { role: 'user' | 'assistant' | 'error', text, display, files, images, toolRuns, sources, notes }
let pending = []; // attachments for the next message
let busy = false;

function scrollToBottom(log) {
  log.scrollTop = log.scrollHeight;
}

function renderLog(log) {
  clear(log);
  if (history.length === 0) {
    log.append(
      el(
        'div',
        { class: 'chat-empty' },
        el('strong', { text: 'How can I help?' }),
        el('span', {
          text: 'Ask a question, or attach a file and ask for a summary. The assistant can do math, search the web, find your files, and make Word, Excel and PowerPoint files. You can also press Dictate and speak, or press Talk to assistant and speak your question.',
        })
      )
    );
    return;
  }
  for (const entry of history) {
    if (entry.role === 'assistant' && ((entry.toolRuns && entry.toolRuns.length > 0) || (entry.sources && entry.sources.length > 0) || (entry.notes && entry.notes.length > 0))) {
      const wrap = el('div', { class: 'msg assistant with-tools' });
      if (entry.toolRuns && entry.toolRuns.length > 0) {
        const runs = el('div', { class: 'tool-runs' });
        for (const run of entry.toolRuns) {
          runs.append(
            el(
              'div',
              { class: `tool-run${run.ok === false ? ' failed' : ''}` },
              el('span', { class: 'tool-icon', text: run.ok === false ? '⚠' : '🔧' }),
              el('span', { class: 'tool-name', text: TOOL_LABELS[run.name] || run.name }),
              el('span', { class: 'tool-summary', text: run.summary || '' })
            )
          );
        }
        wrap.append(runs);
      }
      wrap.append(el('div', { class: 'msg-text', text: entry.text || '' }));
      if (entry.notes && entry.notes.length > 0) {
        for (const note of entry.notes) wrap.append(el('div', { class: 'msg-note', text: note }));
      }
      if (entry.sources && entry.sources.length > 0) {
        const sources = el('div', { class: 'sources' }, el('div', { class: 'sources-title', text: 'Sources from the web search' }));
        for (const source of entry.sources) {
          sources.append(
            el('button', {
              class: 'source-link',
              type: 'button',
              title: source.url,
              text: `${source.title} — ${source.url}`,
              onclick: () => {
                window.desk.app.openExternal(source.url).catch(() => {});
              },
            })
          );
        }
        wrap.append(sources);
      }
      log.append(wrap);
      continue;
    }
    const bubble = el('div', { class: `msg ${entry.role}` }, el('div', { text: entry.display || entry.text || '' }));
    if (entry.files && entry.files.length > 0) {
      bubble.append(el('div', { class: 'msg-files' }, entry.files.map((name) => el('span', { class: 'msg-file', text: name }))));
    }
    if (entry.role === 'assistant' || entry.role === 'error') {
      bubble.firstChild.textContent = entry.text;
    }
    log.append(bubble);
  }
  log.append(el('div', { class: 'msg pending', text: 'Thinking...' }));
  log.lastChild.classList.add('hidden');
  scrollToBottom(log);
}

function mount(root) {
  let settings = null;
  let narrator = null;
  let recorder = null;

  const status = el('div', { class: 'status' });
  const log = el('div', { class: 'chat-log' });
  const recordingHost = el('div', { class: 'recording-host' });
  const chips = el('div', { class: 'chips' });
  const input = el('textarea', {
    class: 'text-area',
    rows: 3,
    placeholder: 'Type a question or a request. For example: "Summarize the attached file in 5 bullet points." Or press Dictate and speak.',
    'aria-label': 'Message',
  });

  const readAloudBox = el('input', { type: 'checkbox', 'aria-label': 'Read aloud' });
  const stopSpeakingBtn = el('button', { class: 'btn small', type: 'button', text: '⏹ Stop speaking', disabled: true });

  const dictateBtn = el('button', { class: 'btn', type: 'button', text: '🎤 Dictate', title: 'Record your voice and put the text in the message box' });
  const talkBtn = el('button', { class: 'btn', type: 'button', text: '🗣 Talk to assistant', title: 'Record your voice, transcribe it and send it as the prompt' });
  const audioBtn = el('button', { class: 'btn', type: 'button', text: 'Audio file...', title: 'Transcribe an audio file (mp3, wav, m4a, webm)' });
  const attachBtn = el('button', { class: 'btn', type: 'button', text: 'Attach files...' });
  const sendBtn = el('button', { class: 'btn primary', type: 'button', text: 'Send' });
  const clearBtn = el('button', { class: 'btn', type: 'button', text: 'Clear chat' });

  function isLocked() {
    return busy || (recorder && recorder.busy);
  }

  function refreshControls() {
    const locked = isLocked();
    sendBtn.disabled = locked;
    attachBtn.disabled = locked;
    dictateBtn.disabled = locked;
    talkBtn.disabled = locked;
    audioBtn.disabled = locked;
    clearBtn.disabled = locked;
    sendBtn.textContent = busy ? 'Thinking...' : 'Send';
  }

  function setBusy(value) {
    busy = value;
    refreshControls();
  }

  function renderChips() {
    clear(chips);
    for (const item of pending) {
      const remove = el('button', {
        type: 'button',
        title: 'Remove',
        text: '×',
        onclick: () => {
          pending = pending.filter((entry) => entry !== item);
          renderChips();
        },
      });
      chips.append(
        el(
          'span',
          { class: 'chip' },
          el('span', { class: 'chip-name', text: `${item.type === 'image' ? '🖼' : '📄'} ${item.name}` }),
          remove
        )
      );
    }
  }

  async function onAttach() {
    if (isLocked()) return;
    setStatus(status, '');
    try {
      const result = await window.desk.attachments.pick();
      if (result.canceled) return;
      const problems = [];
      for (const item of result.items) {
        if (!item.ok) {
          problems.push(item.error);
          continue;
        }
        if (item.type === 'image') {
          pending.push({ type: 'image', name: item.name, mimeType: item.mimeType, data: item.data });
        } else {
          if (item.warning) problems.push(`${item.name}: ${item.warning}`);
          pending.push({ type: 'document', name: item.name, text: item.text || '' });
        }
      }
      renderChips();
      if (problems.length > 0) setStatus(status, problems.join(' '), 'warn');
    } catch (err) {
      setStatus(status, errorMessage(err), 'error');
    }
  }

  async function sendMessage(prefilledText) {
    if (busy) return;
    setStatus(status, '');
    const typed = (typeof prefilledText === 'string' ? prefilledText : input.value).trim();
    if (!typed && pending.length === 0) {
      setStatus(status, 'Write a question or attach a file first.', 'error');
      input.focus();
      return;
    }

    // Stop any narration when a new question starts.
    if (narrator) narrator.stop();

    const documents = pending.filter((item) => item.type === 'document');
    const images = pending.filter((item) => item.type === 'image');

    let fullText = typed;
    if (!fullText) fullText = documents.length > 0 ? 'Summarize the attached file(s).' : 'Describe the attached image.';
    if (documents.length > 0) {
      const blocks = documents.map(
        (doc) => `--- Attached file: ${doc.name} ---\n${doc.text || '(no text in this file)'}\n--- End of file ---`
      );
      fullText = `${fullText}\n\n${blocks.join('\n\n')}`;
    }

    history.push({
      role: 'user',
      text: fullText,
      display: typed || fullText,
      files: pending.map((item) => item.name),
      images: images.map((img) => ({ data: img.data, mimeType: img.mimeType })),
    });
    pending = [];
    input.value = '';
    renderChips();
    renderLog(log);
    setBusy(true);
    scrollToBottom(log);

    const messages = history
      .filter((entry) => entry.role === 'user' || entry.role === 'assistant')
      .map((entry) => ({ role: entry.role, text: entry.text, images: entry.images }));

    try {
      const answer = await window.desk.ai.chat({ system: SYSTEM_PROMPT, messages });
      const notes = [];
      if (answer.searchUnavailable) {
        notes.push('Web search is not available for this model or API key. The answer comes from the model only. Turn search off in Settings to skip this step.');
      }
      if (answer.toolsUnavailable) {
        notes.push('Tools (calculator, file search, Office files) and web search in Ask use Google Gemini. OpenAI gave a plain answer.');
      }
      history.push({
        role: 'assistant',
        text: answer.text,
        toolRuns: Array.isArray(answer.toolRuns) ? answer.toolRuns : [],
        sources: Array.isArray(answer.sources) ? answer.sources : [],
        notes,
      });
      if (readAloudBox.checked && narrator && settings) {
        narrator.speak(answer.text, {
          voiceURI: settings.voice.narrationVoice,
          rate: settings.voice.rate,
          language: settings.voice.language,
        });
      }
    } catch (err) {
      history.push({ role: 'error', text: errorMessage(err) });
    } finally {
      setBusy(false);
      renderLog(log);
    }
  }

  function onSend() {
    if (isLocked()) return;
    sendMessage();
  }

  function onTranscript(text, info) {
    if (info.mode === 'talk') {
      input.value = '';
      sendMessage(text);
      return;
    }
    const current = input.value;
    const needsSpace = current.length > 0 && !/\s$/.test(current);
    input.value = `${current}${needsSpace ? ' ' : ''}${text}`;
    input.focus();
    let note = 'Text added to the message box. Check it, then send.';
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
    onBusyChange: refreshControls,
  });

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      onSend();
    }
  });
  attachBtn.addEventListener('click', onAttach);
  sendBtn.addEventListener('click', onSend);
  dictateBtn.addEventListener('click', () => recorder.start({ mode: 'dictate', label: 'Dictating' }));
  talkBtn.addEventListener('click', () => recorder.start({ mode: 'talk', label: 'Talking to the assistant' }));
  audioBtn.addEventListener('click', () => recorder.transcribeFile());
  clearBtn.addEventListener('click', () => {
    if (isLocked()) return;
    history = [];
    pending = [];
    input.value = '';
    if (narrator) narrator.stop();
    renderChips();
    renderLog(log);
    setStatus(status, '');
  });
  readAloudBox.addEventListener('change', () => {
    const value = readAloudBox.checked;
    if (settings) settings.voice.readAloud = value;
    if (!value && narrator) {
      narrator.stop();
      setStatus(status, '');
    }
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
    sectionHead('Ask', 'Ask a question or ask for a summary. Attach files, or use your voice: press Dictate and speak. Press Talk to assistant to speak a question straight away.', [
      el(
        'div',
        { class: 'head-tools' },
        el('label', { class: 'check-row toggle' }, readAloudBox, el('span', { text: 'Read aloud' })),
        stopSpeakingBtn
      ),
    ]),
    log,
    recordingHost,
    el('div', { class: 'composer' }, status, chips, input, el(
      'div',
      { class: 'row' },
      dictateBtn,
      talkBtn,
      audioBtn,
      attachBtn,
      sendBtn,
      clearBtn,
      el('span', { class: 'muted small', text: 'Ctrl+Enter sends the message.' })
    ))
  );

  renderLog(log);
  renderChips();
  refreshControls();
  if (busy) {
    refreshControls();
    log.lastChild?.classList.remove('hidden');
  }
  input.focus();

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

export const askSection = {
  id: 'ask',
  title: 'Ask',
  icon: '💬',
  mount,
};
