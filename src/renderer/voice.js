// Voice input for the UI: record from the microphone, transcribe audio files,
// and show a clear recording bar with Stop and Cancel.

import { el, errorMessage } from './ui.js';

export const MAX_RECORD_SECONDS = 300;

export function formatClock(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/** Plain message for a microphone problem. */
export function microphoneErrorMessage(err) {
  const name = (err && err.name) || '';
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
    return 'No microphone was found. Connect a microphone and try again. If you chose a microphone in Settings, pick another one.';
  }
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return 'Microphone permission was denied. Allow microphone access for Automata in Windows Settings > Privacy & security > Microphone, then try again.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
    return 'The microphone is busy or cannot be opened. Close other apps that use the microphone and try again.';
  }
  return 'The microphone could not be started. Check that a microphone is connected and try again.';
}

/** List the microphones the system reports. Names may be empty until microphone access is allowed once. */
export async function listMicrophones() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return [];
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((device) => device.kind === 'audioinput')
      .map((device, index) => ({ id: device.deviceId, label: device.label || `Microphone ${index + 1}` }));
  } catch {
    return [];
  }
}

function pickRecorderMime() {
  if (!window.MediaRecorder || typeof window.MediaRecorder.isTypeSupported !== 'function') return '';
  const options = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
  for (const type of options) {
    if (window.MediaRecorder.isTypeSupported(type)) return type;
  }
  return '';
}

function audioInfoForMime(mime) {
  const value = String(mime || '').toLowerCase();
  if (value.includes('ogg')) return { mimeType: 'audio/ogg', ext: 'ogg' };
  if (value.includes('mp4') || value.includes('m4a')) return { mimeType: 'audio/m4a', ext: 'm4a' };
  return { mimeType: 'audio/webm', ext: 'webm' };
}

export async function blobToBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

/**
 * Start recording from the microphone (or the chosen device).
 * Returns a session: { stop() -> clip | null, cancel(), elapsedMs() }.
 * stop() resolves with { data, mimeType, ext, durationMs }, or null if canceled.
 */
export async function startRecording({ deviceId } = {}) {
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function' || !window.MediaRecorder) {
    const error = new Error('This computer cannot record from a microphone.');
    error.code = 'microphone';
    throw error;
  }

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: deviceId ? { deviceId: { exact: deviceId } } : true,
      video: false,
    });
  } catch (err) {
    // A saved microphone may be gone. Fall back to the default microphone.
    if (deviceId && err && (err.name === 'OverconstrainedError' || err.name === 'NotFoundError')) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      } catch (fallbackErr) {
        const error = new Error(microphoneErrorMessage(fallbackErr));
        error.code = 'microphone';
        throw error;
      }
    } else {
      const error = new Error(microphoneErrorMessage(err));
      error.code = 'microphone';
      throw error;
    }
  }

  const chosenMime = pickRecorderMime();
  let recorder;
  try {
    recorder = chosenMime ? new MediaRecorder(stream, { mimeType: chosenMime }) : new MediaRecorder(stream);
  } catch {
    recorder = new MediaRecorder(stream);
  }

  const chunks = [];
  recorder.ondataavailable = (event) => {
    if (event.data && event.data.size > 0) chunks.push(event.data);
  };

  const startedAt = performance.now();
  let canceled = false;
  let stopPromise = null;
  const info = audioInfoForMime(recorder.mimeType || chosenMime);

  function releaseStream() {
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        // Ignore.
      }
    }
  }

  function finish() {
    releaseStream();
    if (canceled) return null;
    const blob = new Blob(chunks, { type: info.mimeType });
    return blobToBase64(blob).then((data) => ({
      data,
      mimeType: info.mimeType,
      ext: info.ext,
      durationMs: Math.round(performance.now() - startedAt),
    }));
  }

  recorder.start(250);

  return {
    elapsedMs() {
      return Math.round(performance.now() - startedAt);
    },
    cancel() {
      canceled = true;
      try {
        if (recorder.state !== 'inactive') recorder.stop();
      } catch {
        // Ignore.
      }
      releaseStream();
    },
    stop() {
      if (stopPromise) return stopPromise;
      stopPromise = new Promise((resolve, reject) => {
        const done = () => {
          Promise.resolve()
            .then(finish)
            .then(resolve, reject);
        };
        if (recorder.state === 'inactive') {
          done();
          return;
        }
        recorder.onstop = done;
        recorder.onerror = () => {
          releaseStream();
          reject(new Error('Recording failed. Try again.'));
        };
        try {
          recorder.stop();
        } catch {
          done();
        }
      });
      return stopPromise;
    },
  };
}

/**
 * Recording bar + transcription flow shared by Ask and Documents.
 *
 * Options:
 *   bannerHost        element where the recording bar is shown
 *   getDeviceId()     returns the chosen microphone id (or '')
 *   setStatus(text, type)
 *   onTranscript(text, info)   called after a successful transcription (info.mode is 'dictate' or 'talk')
 *   onBusyChange(bool)         true while recording, picking or transcribing
 */
export function createRecorder({ bannerHost, getDeviceId, setStatus, onTranscript, onBusyChange }) {
  let session = null;
  let mode = 'dictate';
  let banner = null;
  let labelNode = null;
  let timeNode = null;
  let tickTimer = null;
  let limitHandled = false;
  let active = false;

  function setActive(value) {
    if (active === value) return;
    active = value;
    if (typeof onBusyChange === 'function') onBusyChange(value);
  }

  function clearTick() {
    if (tickTimer) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
  }

  function hideBanner() {
    clearTick();
    if (banner) {
      banner.remove();
      banner = null;
    }
    labelNode = null;
    timeNode = null;
  }

  function showBanner(label) {
    hideBanner();
    labelNode = el('span', { class: 'rec-label', text: label });
    timeNode = el('span', { class: 'rec-time', text: '0:00' });
    banner = el(
      'div',
      { class: 'recording-bar', role: 'status', 'aria-live': 'polite' },
      el('span', { class: 'rec-dot', 'aria-hidden': 'true' }),
      labelNode,
      timeNode,
      el('span', { class: 'grow-item' }),
      el('button', { class: 'btn small primary', type: 'button', text: 'Stop', onclick: () => finish(false) }),
      el('button', { class: 'btn small', type: 'button', text: 'Cancel', onclick: cancel })
    );
    bannerHost.append(banner);
  }

  async function start({ mode: nextMode = 'dictate', label = 'Recording' } = {}) {
    if (active) return;
    setStatus('', '');
    mode = nextMode === 'talk' ? 'talk' : 'dictate';
    let started;
    try {
      started = await startRecording({ deviceId: (getDeviceId && getDeviceId()) || '' });
    } catch (err) {
      setStatus(errorMessage(err), 'error');
      return;
    }
    session = started;
    limitHandled = false;
    setActive(true);
    showBanner(`${label}...`);

    const update = () => {
      if (!session) return;
      const elapsed = started.elapsedMs();
      if (timeNode) timeNode.textContent = formatClock(elapsed);
      if (!limitHandled && elapsed >= MAX_RECORD_SECONDS * 1000) {
        limitHandled = true;
        if (labelNode) labelNode.textContent = 'Recording is too long. Stopping...';
        finish(true);
      }
    };
    clearTick();
    tickTimer = setInterval(update, 200);
    update();
  }

  function cancel() {
    if (!session) return;
    const current = session;
    session = null;
    hideBanner();
    current.cancel();
    setActive(false);
    setStatus('', '');
  }

  async function runTranscription(payload) {
    setStatus('Transcribing...', 'info');
    try {
      const result = await window.desk.voice.transcribe(payload);
      setStatus('', '');
      onTranscript(result.text, { mode, kept: result.kept, savedPath: result.savedPath });
    } catch (err) {
      setStatus(errorMessage(err), 'error');
    } finally {
      setActive(false);
    }
  }

  async function finish(tooLong) {
    const current = session;
    if (!current) return;
    session = null;
    hideBanner();
    let clip = null;
    try {
      clip = await current.stop();
    } catch (err) {
      setActive(false);
      setStatus(errorMessage(err), 'error');
      return;
    }
    if (!clip) {
      setActive(false);
      return;
    }
    if (tooLong) {
      setActive(false);
      setStatus(`The recording is too long. The limit is ${Math.round(MAX_RECORD_SECONDS / 60)} minutes.`, 'error');
      return;
    }
    await runTranscription({ data: clip.data, mimeType: clip.mimeType, ext: clip.ext, source: 'recording' });
  }

  async function transcribeFile() {
    if (active) return;
    mode = 'dictate';
    setStatus('', '');
    let picked;
    try {
      picked = await window.desk.voice.pickAudioFile();
    } catch (err) {
      setStatus(errorMessage(err), 'error');
      return;
    }
    if (picked.canceled || !picked.file) return;
    setActive(true);
    await runTranscription({
      data: picked.file.data,
      mimeType: picked.file.mimeType,
      ext: picked.file.ext,
      source: 'file',
      name: picked.file.name,
    });
  }

  function destroy() {
    if (session) {
      const current = session;
      session = null;
      hideBanner();
      current.cancel();
    }
    clearTick();
    hideBanner();
  }

  return {
    start,
    transcribeFile,
    destroy,
    get busy() {
      return active;
    },
  };
}
