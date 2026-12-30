// Settings: choose the AI provider (Google Gemini is the main one), enter API keys
// and models, pick the output folder, and set up voice.

import { el, sectionHead, setStatus, errorMessage } from '../ui.js';
import { listMicrophones } from '../voice.js';
import { loadVoices } from '../speech.js';

const PROVIDER_LABELS = { openai: 'OpenAI', gemini: 'Google Gemini' };
const LANGUAGE_OPTIONS = [
  { value: 'en', label: 'English' },
  { value: 'sv', label: 'Svenska (Swedish)' },
  { value: 'auto', label: 'Automatic (detect the language)' },
];
const CAPTURE_WIDTH_OPTIONS = [
  { value: 640, label: '640 px – small files' },
  { value: 960, label: '960 px – medium' },
  { value: 1280, label: '1280 px – standard (default)' },
  { value: 1920, label: '1920 px – full HD, large files' },
];

function mount(root) {
  let info = null;
  const status = el('div', { class: 'status' });

  const providerSelect = el('select', { 'aria-label': 'AI provider' });
  providerSelect.append(el('option', { value: 'gemini', text: 'Google Gemini (recommended)' }));
  providerSelect.append(el('option', { value: 'openai', text: 'OpenAI' }));

  const openaiKey = el('input', { type: 'password', placeholder: 'Paste your OpenAI API key', autocomplete: 'off', spellcheck: false });
  const openaiChat = el('input', { type: 'text', spellcheck: false });
  const openaiImage = el('input', { type: 'text', spellcheck: false });
  const openaiVoice = el('input', { type: 'text', spellcheck: false });
  const geminiKey = el('input', { type: 'password', placeholder: 'Paste your Google Gemini API key', autocomplete: 'off', spellcheck: false });
  const geminiChat = el('input', { type: 'text', spellcheck: false });
  const geminiImage = el('input', { type: 'text', spellcheck: false });
  const geminiVoice = el('input', { type: 'text', spellcheck: false });
  const outputDir = el('input', { type: 'text', placeholder: 'Leave empty to use AutomataData\\Output', spellcheck: false });

  const showKeys = el('input', { type: 'checkbox' });
  const openaiLegend = el('legend', { text: 'OpenAI (optional)' });
  const geminiLegend = el('legend', { text: 'Google Gemini' });

  // Voice
  const micSelect = el('select', { 'aria-label': 'Microphone' });
  const micNote = el('p', { class: 'muted small' });
  const micRefreshBtn = el('button', { class: 'btn small', type: 'button', text: 'Refresh list' });
  const voiceSelect = el('select', { 'aria-label': 'Narration voice' });
  const voiceRefreshBtn = el('button', { class: 'btn small', type: 'button', text: 'Refresh list' });
  const voiceNote = el('p', { class: 'muted small' });
  const rateInput = el('input', { type: 'range', min: '0.5', max: '2', step: '0.05', 'aria-label': 'Narration speed' });
  const rateValue = el('span', { class: 'rate-value', text: '1.0×' });
  const languageSelect = el('select', { 'aria-label': 'Language' });
  for (const option of LANGUAGE_OPTIONS) languageSelect.append(el('option', { value: option.value, text: option.label }));
  const readAloud = el('input', { type: 'checkbox' });
  const keepRecordings = el('input', { type: 'checkbox' });
  const openRecordingsBtn = el('button', { class: 'btn small', type: 'button', text: 'Open recordings folder' });

  // Screen guides
  const captureWidth = el('select', { 'aria-label': 'Screen capture width' });
  for (const option of CAPTURE_WIDTH_OPTIONS) captureWidth.append(el('option', { value: String(option.value), text: option.label }));
  const captureMaxFrames = el('input', { type: 'number', min: '5', max: '300', step: '1', 'aria-label': 'Max frames per guide' });

  // Tools: internet search in Ask
  const searchEnabled = el('input', { type: 'checkbox', 'aria-label': 'Internet search in Ask' });

  const saveBtn = el('button', { class: 'btn primary', type: 'button', text: 'Save settings' });
  const testBtn = el('button', { class: 'btn', type: 'button', text: 'Test connection' });
  const browseBtn = el('button', { class: 'btn', type: 'button', text: 'Browse...' });
  const openOutputBtn = el('button', { class: 'btn small', type: 'button', text: 'Open output folder' });

  // Updates
  const updateCheckBtn = el('button', { class: 'btn', type: 'button', text: 'Check for updates' });
  const updateInstallBtn = el('button', { class: 'btn primary hidden', type: 'button', text: 'Install update' });
  const updateStatus = el('div', { class: 'status' });
  const updateVersion = el('p', { class: 'muted small' });
  const updateNotes = el('p', { class: 'muted small' });
  let updateInfo = null;
  let updateBusy = false;

  const storageNote = el('p', { class: 'mono-path' });
  let savedVoice = { micDeviceId: '', narrationVoice: '' };

  function field(labelText, control) {
    const id = `set-${Math.random().toString(36).slice(2, 9)}`;
    control.id = id;
    return el('div', { class: 'field' }, el('label', { htmlFor: id, text: labelText }), control);
  }

  function collect() {
    const rate = Number.parseFloat(rateInput.value);
    return {
      provider: providerSelect.value,
      openai: {
        apiKey: openaiKey.value.trim(),
        chatModel: openaiChat.value.trim(),
        imageModel: openaiImage.value.trim(),
        transcribeModel: openaiVoice.value.trim(),
      },
      gemini: {
        apiKey: geminiKey.value.trim(),
        chatModel: geminiChat.value.trim(),
        imageModel: geminiImage.value.trim(),
        transcribeModel: geminiVoice.value.trim(),
      },
      outputDir: outputDir.value.trim(),
      voice: {
        micDeviceId: micSelect.value || '',
        readAloud: readAloud.checked,
        narrationVoice: voiceSelect.value || '',
        rate: Number.isFinite(rate) ? rate : 1,
        keepRecordings: keepRecordings.checked,
        language: languageSelect.value || 'en',
      },
      capture: {
        frameWidth: Number.parseInt(captureWidth.value, 10) || 1280,
        maxFrames: Number.parseInt(captureMaxFrames.value, 10) || 60,
      },
      search: {
        enabled: searchEnabled.checked,
      },
    };
  }

  function fill(values) {
    const settings = values || {};
    providerSelect.value = settings.provider === 'openai' ? 'openai' : 'gemini';
    const openai = settings.openai || {};
    const gemini = settings.gemini || {};
    openaiKey.value = openai.apiKey || '';
    openaiChat.value = openai.chatModel || '';
    openaiImage.value = openai.imageModel || '';
    openaiVoice.value = openai.transcribeModel || '';
    geminiKey.value = gemini.apiKey || '';
    geminiChat.value = gemini.chatModel || '';
    geminiImage.value = gemini.imageModel || '';
    geminiVoice.value = gemini.transcribeModel || '';
    outputDir.value = settings.outputDir || '';

    const voice = settings.voice || {};
    savedVoice = { micDeviceId: voice.micDeviceId || '', narrationVoice: voice.narrationVoice || '' };
    readAloud.checked = voice.readAloud === true;
    keepRecordings.checked = voice.keepRecordings === true;
    languageSelect.value = LANGUAGE_OPTIONS.some((item) => item.value === voice.language) ? voice.language : 'en';
    const rate = Number.isFinite(Number(voice.rate)) ? Number(voice.rate) : 1;
    rateInput.value = String(rate);
    rateValue.textContent = `${rate.toFixed(2).replace(/0$/, '').replace(/\.$/, '.0')}×`;
    const capture = settings.capture || {};
    const width = CAPTURE_WIDTH_OPTIONS.some((item) => item.value === Number(capture.frameWidth)) ? Number(capture.frameWidth) : 1280;
    captureWidth.value = String(width);
    const maxFrames = Number.parseInt(capture.maxFrames, 10);
    captureMaxFrames.value = String(Number.isFinite(maxFrames) ? Math.min(300, Math.max(5, maxFrames)) : 60);
    searchEnabled.checked = !(settings.search && settings.search.enabled === false);
    fillMicrophones(null, savedVoice.micDeviceId);
    fillVoices(null, savedVoice.narrationVoice);
  }

  function fillMicrophones(devices, selectedId) {
    const list = devices || [];
    micSelect.replaceChildren();
    micSelect.append(el('option', { value: '', text: 'Default microphone' }));
    for (const device of list) {
      micSelect.append(el('option', { value: device.id, text: device.label }));
    }
    const wanted = selectedId !== undefined ? selectedId : savedVoice.micDeviceId;
    if (wanted && !list.some((device) => device.id === wanted)) {
      micSelect.append(el('option', { value: wanted, text: 'Saved microphone (not connected now)' }));
    }
    micSelect.value = wanted || '';
    const unnamed = list.length > 0 && list.every((device) => /^Microphone \d+$/.test(device.label));
    if (list.length <= 1) {
      micNote.textContent = 'Automata records from the default microphone. The list fills in when the system lists more than one microphone.';
    } else if (unnamed) {
      micNote.textContent = 'Microphone names appear after you allow microphone access once (press Dictate in Ask or Documents, then Refresh list).';
    } else {
      micNote.textContent = 'Choose the microphone that Ask and Documents use for dictation.';
    }
  }

  function fillVoices(voices, selectedUri) {
    const list = voices || [];
    voiceSelect.replaceChildren();
    voiceSelect.append(el('option', { value: '', text: 'Default voice for the language' }));
    for (const voice of list) {
      const suffix = voice.default ? ' (system default)' : '';
      voiceSelect.append(el('option', { value: voice.voiceURI, text: `${voice.name} — ${voice.lang}${suffix}` }));
    }
    const wanted = selectedUri !== undefined ? selectedUri : savedVoice.narrationVoice;
    if (wanted && !list.some((voice) => voice.voiceURI === wanted)) {
      voiceSelect.append(el('option', { value: wanted, text: 'Saved voice (not installed now)' }));
    }
    voiceSelect.value = wanted || '';
    if (list.length === 0) {
      voiceNote.textContent = 'No narration voices were found on this computer. Read aloud needs a Windows speech voice.';
    } else {
      voiceNote.textContent = `Installed voices: ${list.length}. Read aloud uses the Windows voices installed on this computer.`;
    }
  }

  function refreshActiveProvider() {
    const geminiActive = providerSelect.value !== 'openai';
    geminiLegend.textContent = geminiActive ? 'Google Gemini (in use)' : 'Google Gemini';
    openaiLegend.textContent = geminiActive ? 'OpenAI (optional)' : 'OpenAI (optional, in use)';
  }

  function refreshInfo() {
    if (!info) return;
    storageNote.textContent = `Settings and API keys are saved only in: ${info.dirs.settingsFile}`;
    updateVersion.textContent = info.appVersion ? `Installed version: ${info.appVersion}` : '';
  }

  function setBusy(value) {
    for (const button of [saveBtn, testBtn, browseBtn]) button.disabled = value;
  }

  async function onSave() {
    setBusy(true);
    setStatus(status, '');
    try {
      info = await window.desk.settings.save(collect());
      fill(info.settings);
      refreshInfo();
      refreshActiveProvider();
      setStatus(status, `Settings saved. API keys are stored only in the portable data folder: ${info.dirs.settingsFile}`, 'ok');
    } catch (err) {
      setStatus(status, errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function onTest() {
    setBusy(true);
    setStatus(status, 'Testing the connection...', 'info');
    try {
      const res = await window.desk.ai.test({ settings: collect() });
      const warn = /not in your model list/i.test(res.message || '');
      const provider = PROVIDER_LABELS[providerSelect.value] || providerSelect.value;
      setStatus(status, res.message || `Connected to ${provider}. The API key works.`, warn ? 'warn' : 'ok');
    } catch (err) {
      setStatus(status, errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function onBrowse() {
    try {
      const picked = await window.desk.settings.pickOutputDir(outputDir.value.trim());
      if (picked.canceled) return;
      outputDir.value = picked.path;
      setStatus(status, 'Folder chosen. Click "Save settings" to keep it.', 'info');
    } catch (err) {
      setStatus(status, errorMessage(err), 'error');
    }
  }

  async function onOpenOutput() {
    try {
      const res = await window.desk.app.openOutputFolder();
      setStatus(status, `Opened: ${res.path}`, 'info');
    } catch (err) {
      setStatus(status, errorMessage(err), 'error');
    }
  }

  async function onOpenRecordings() {
    try {
      const res = await window.desk.voice.openRecordingsFolder();
      setStatus(status, `Opened: ${res.path}`, 'info');
    } catch (err) {
      setStatus(status, errorMessage(err), 'error');
    }
  }

  function setUpdateBusy() {
    const canInstall = Boolean(updateInfo && updateInfo.available && updateInfo.supported);
    updateCheckBtn.disabled = updateBusy;
    updateInstallBtn.disabled = updateBusy || !canInstall;
    updateInstallBtn.classList.toggle('hidden', !canInstall);
  }

  async function onCheckUpdate() {
    if (updateBusy) return;
    updateBusy = true;
    updateInfo = null;
    updateNotes.textContent = '';
    updateInstallBtn.textContent = 'Install update';
    setUpdateBusy();
    setStatus(updateStatus, 'Checking GitHub for the newest version...', 'info');
    try {
      const res = await window.desk.app.updateCheck();
      updateInfo = res;
      if (res.available) {
        if (res.supported) {
          setStatus(updateStatus, `Version ${res.latestVersion} is available. You have ${res.currentVersion}.`, 'info');
        } else {
          setStatus(updateStatus, `Version ${res.latestVersion} is available. ${res.reason}`, 'warn');
        }
        const notes = String(res.notes || '').trim();
        if (notes) updateNotes.textContent = `What is new in ${res.latestVersion}: ${notes.slice(0, 600)}`;
      } else {
        setStatus(updateStatus, `You have the newest version (${res.currentVersion}).`, 'ok');
      }
    } catch (err) {
      updateInfo = null;
      setStatus(updateStatus, errorMessage(err), 'error');
    } finally {
      updateBusy = false;
      setUpdateBusy();
    }
  }

  async function onInstallUpdate() {
    if (updateBusy || !updateInfo || !updateInfo.available || !updateInfo.supported) return;
    const yes = window.confirm(
      `Download and install Automata ${updateInfo.latestVersion}?\n\nAutomata closes, installs the update, and opens again. Your AutomataData folder stays the same.`
    );
    if (!yes) return;
    updateBusy = true;
    updateInstallBtn.textContent = `Downloading ${updateInfo.latestVersion}...`;
    setUpdateBusy();
    setStatus(updateStatus, `Downloading version ${updateInfo.latestVersion} from GitHub... This can take a minute.`, 'info');
    try {
      const res = await window.desk.app.updateInstall();
      setStatus(
        updateStatus,
        `Update ${res.latestVersion} is ready. Automata closes and opens the new version. If it needs data changes, your data is backed up and migrated when it starts.`,
        'ok'
      );
    } catch (err) {
      updateBusy = false;
      updateInstallBtn.textContent = 'Install update';
      setUpdateBusy();
      setStatus(updateStatus, errorMessage(err), 'error');
    }
  }

  async function refreshMicrophones() {
    const devices = await listMicrophones();
    fillMicrophones(devices, micSelect.value || savedVoice.micDeviceId);
  }

  async function refreshVoices() {
    const voices = await loadVoices();
    fillVoices(voices, voiceSelect.value || savedVoice.narrationVoice);
  }

  providerSelect.addEventListener('change', refreshActiveProvider);
  showKeys.addEventListener('change', () => {
    const type = showKeys.checked ? 'text' : 'password';
    openaiKey.type = type;
    geminiKey.type = type;
  });
  saveBtn.addEventListener('click', onSave);
  testBtn.addEventListener('click', onTest);
  browseBtn.addEventListener('click', onBrowse);
  openOutputBtn.addEventListener('click', onOpenOutput);
  openRecordingsBtn.addEventListener('click', onOpenRecordings);
  updateCheckBtn.addEventListener('click', onCheckUpdate);
  updateInstallBtn.addEventListener('click', onInstallUpdate);
  micRefreshBtn.addEventListener('click', refreshMicrophones);
  voiceRefreshBtn.addEventListener('click', refreshVoices);
  rateInput.addEventListener('input', () => {
    const rate = Number.parseFloat(rateInput.value);
    rateValue.textContent = `${(Number.isFinite(rate) ? rate : 1).toFixed(2)}×`;
  });

  root.append(
    sectionHead('Settings', 'Choose the AI provider, add your API key, pick a default folder for output files, and set up voice.'),
    el(
      'div',
      { class: 'scroll stack' },
      status,
      el(
        'div',
        { class: 'panel' },
        el('h2', { text: 'AI provider' }),
        field('Provider in use', providerSelect),
        el('label', { class: 'check-row' }, showKeys, el('span', { text: 'Show API keys' })),
        el(
          'fieldset',
          {},
          geminiLegend,
          field('Google Gemini API key', geminiKey),
          el('div', { class: 'field-row' }, field('Chat model', geminiChat), field('Image model', geminiImage)),
          field('Voice (transcription) model', geminiVoice),
          el('p', { class: 'muted small', text: 'Defaults: gemini-3.8-flash for chat, gemini-nano-banana-2.1 for images, gemini-transcribe-1 for voice. Change these only if you know which models your account can use.' })
        ),
        el(
          'fieldset',
          {},
          openaiLegend,
          field('OpenAI API key', openaiKey),
          el('div', { class: 'field-row' }, field('Chat model', openaiChat), field('Image model', openaiImage)),
          field('Voice (transcription) model', openaiVoice),
          el('p', { class: 'muted small', text: 'Defaults: gpt-6.2-sol for chat, gpt-image-2.6-flare for images, gpt-transcribe for voice.' })
        ),
        el(
          'div',
          { class: 'row' },
          saveBtn,
          testBtn,
          el('span', { class: 'muted small', text: 'Test connection uses the provider and key shown in this form.' })
        ),
        el('p', {
          class: 'muted small',
          text: 'API keys are sent only to the provider you choose. They are never logged and never sent anywhere else.',
        })
      ),
      el(
        'div',
        { class: 'panel' },
        el('h2', { text: 'Voice' }),
        el('div', { class: 'field' }, el('label', { htmlFor: 'set-mic', text: 'Microphone for dictation' })),
        (() => {
          micSelect.id = 'set-mic';
          return el('div', { class: 'row' }, el('div', { class: 'grow-item' }, micSelect), micRefreshBtn);
        })(),
        micNote,
        field('Language for speech (dictation and narration)', languageSelect),
        el('label', { class: 'check-row' }, readAloud, el('span', { text: 'Read answers aloud in Ask and Documents' })),
        el('div', { class: 'field' }, el('label', { htmlFor: 'set-voice', text: 'Narration voice' })),
        (() => {
          voiceSelect.id = 'set-voice';
          return el('div', { class: 'row' }, el('div', { class: 'grow-item' }, voiceSelect), voiceRefreshBtn);
        })(),
        voiceNote,
        el('div', { class: 'field' }, el('label', { htmlFor: 'set-rate', text: 'Narration speed' })),
        (() => {
          rateInput.id = 'set-rate';
          return el('div', { class: 'row' }, el('div', { class: 'grow-item' }, rateInput), rateValue);
        })(),
        el('label', { class: 'check-row' }, keepRecordings, el('span', { text: 'Keep recordings after transcription' })),
        el(
          'div',
          { class: 'row' },
          openRecordingsBtn,
          el('span', {
            class: 'muted small',
            text: 'Recordings are saved only in AutomataData\\Recordings. When "Keep recordings" is off, each recording is deleted after a successful transcription.',
          })
        ),
        el('p', {
          class: 'muted small',
          text: 'Dictation and spoken prompts record from the microphone and send the clip to the selected AI provider for transcription. Audio files you choose are sent for transcription and are never copied or changed.',
        })
      ),
      el(
        'div',
        { class: 'panel' },
        el('h2', { text: 'Output files' }),
        field('Default folder for output files', outputDir),
        el(
          'div',
          { class: 'row' },
          browseBtn,
          openOutputBtn,
          el('span', { class: 'muted small', text: 'Generated images are saved here. If the folder is empty, AutomataData\\Output is used.' })
        ),
        el('p', { class: 'muted small', text: 'Documents you open stay where they are. New result files are saved next to the original unless you pick another path.' })
      ),
      el(
        'div',
        { class: 'panel' },
        el('h2', { text: 'Tools' }),
        el('label', { class: 'check-row' }, searchEnabled, el('span', { text: 'Let the assistant search the internet with Google Search' })),
        el('p', {
          class: 'muted small',
          text: 'On by default. When it is on, Ask can use Google Search for questions that need current facts (prices, news, today) and shows the source links with the answer. Turn it off to answer from the model only. Web search uses Google Gemini. The calculator, file search and the Office tools run on this computer.',
        })
      ),
      el(
        'div',
        { class: 'panel' },
        el('h2', { text: 'Screen guides' }),
        field('Screenshot width (screen capture quality)', captureWidth),
        field('Max frames per guide', captureMaxFrames),
        el('p', {
          class: 'muted small',
          text: 'Guides keep a screenshot only when the screen changes. A smaller width makes smaller files and exports. Max frames is the limit for one guide (5 to 300, default 60). When the limit is reached, the recording stops and the guide is built from the frames kept so far.',
        })
      ),
      el(
        'div',
        { class: 'panel' },
        el('h2', { text: 'Updates' }),
        el('p', {
          class: 'muted small',
          text: 'Check GitHub for a newer version of Automata. The update downloads from the public repository for this app, replaces the app file, and opens the new version. Your AutomataData folder stays next to the app.',
        }),
        updateVersion,
        el('div', { class: 'row' }, updateCheckBtn, updateInstallBtn),
        updateStatus,
        updateNotes,
        el('p', {
          class: 'muted small',
          text: 'Automatic install works in the built Windows app. If a new version changes the data format, Automata saves a backup in AutomataData\\backups and migrates the data when it starts.',
        })
      ),
      el(
        'div',
        { class: 'panel' },
        el('h2', { text: 'Portable storage' }),
        el('p', { class: 'muted small', text: 'This app runs from its folder. All settings, API keys and working data live in the AutomataData folder beside the app. Nothing is written to %APPDATA%.' }),
        storageNote
      )
    )
  );

  // Load current settings, then the device lists.
  (async () => {
    try {
      info = await window.desk.settings.get();
      fill(info.settings);
      refreshInfo();
      refreshActiveProvider();
    } catch (err) {
      setStatus(status, errorMessage(err), 'error');
    }
    await refreshMicrophones();
    await refreshVoices();
  })();
}

export const settingsSection = {
  id: 'settings',
  title: 'Settings',
  icon: '⚙',
  mount,
};
