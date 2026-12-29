// Narration: read answers and guide steps aloud with the voices installed on Windows.
// Uses the browser speech synthesis built into the app. No network calls.

/** List the installed narration voices. Resolves when the list is ready. */
export function loadVoices() {
  return new Promise((resolve) => {
    if (!('speechSynthesis' in window)) {
      resolve([]);
      return;
    }
    const synth = window.speechSynthesis;
    const existing = synth.getVoices();
    if (existing && existing.length > 0) {
      resolve(existing);
      return;
    }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve(synth.getVoices() || []);
    };
    synth.addEventListener('voiceschanged', finish, { once: true });
    setTimeout(finish, 1500);
  });
}

/** Remove Markdown marks so the text sounds natural when spoken. */
export function speakableText(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+[.)]\s+/gm, '')
    .replace(/[*_>#|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Create a narrator. onChange(speaking) is called when speaking starts and stops.
 *
 * speak(text, { voiceURI, rate, language, onEnd }) stops any current speech first.
 * onEnd(finished) is called once for that speech: true when it was read to the
 * end, false when it was stopped, replaced, failed, or could not start.
 */
export function createNarrator(onChange) {
  let current = null;
  let endCallback = null;
  let generation = 0;
  let speaking = false;

  function notify(value) {
    if (speaking === value) return;
    speaking = value;
    if (typeof onChange === 'function') onChange(value);
  }

  // Tell the waiting caller that its speech is over. Safe to call more than once.
  function finishEnd(finished) {
    const callback = endCallback;
    endCallback = null;
    if (callback) {
      try {
        callback(finished === true);
      } catch {
        // Ignore.
      }
    }
  }

  function stop() {
    generation += 1;
    current = null;
    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore.
      }
    }
    finishEnd(false);
    notify(false);
  }

  async function speak(text, { voiceURI, rate, language, onEnd } = {}) {
    if (!('speechSynthesis' in window) || !window.SpeechSynthesisUtterance) return false;
    const clean = speakableText(text).slice(0, 6000);
    if (!clean) return false;

    generation += 1;
    const myGeneration = generation;
    const synth = window.speechSynthesis;
    current = null;
    finishEnd(false);
    try {
      synth.cancel();
    } catch {
      // Ignore.
    }

    const voices = await loadVoices();
    if (myGeneration !== generation) return false; // Stopped or replaced while the voice list loaded.

    const wanted = language === 'sv' ? 'sv' : language === 'en' ? 'en' : '';
    const byUri = voiceURI ? voices.find((voice) => voice.voiceURI === voiceURI) : null;
    const byLang = wanted ? voices.find((voice) => String(voice.lang || '').toLowerCase().startsWith(wanted)) : null;
    const voice = byUri || byLang || voices.find((item) => item.default) || voices[0] || null;

    const utterance = new window.SpeechSynthesisUtterance(clean);
    if (voice) {
      utterance.voice = voice;
      utterance.lang = voice.lang;
    } else if (wanted) {
      utterance.lang = wanted === 'sv' ? 'sv-SE' : 'en-US';
    }
    const numericRate = Number(rate);
    utterance.rate = Number.isFinite(numericRate) ? Math.min(2, Math.max(0.5, numericRate)) : 1;

    utterance.onstart = () => {
      if (current === utterance) notify(true);
    };
    utterance.onend = () => {
      if (current === utterance) {
        current = null;
        finishEnd(true);
        notify(false);
      }
    };
    utterance.onerror = () => {
      if (current === utterance) {
        current = null;
        finishEnd(false);
        notify(false);
      }
    };

    endCallback = typeof onEnd === 'function' ? onEnd : null;
    current = utterance;
    try {
      synth.speak(utterance);
    } catch {
      current = null;
      finishEnd(false);
      notify(false);
      return false;
    }
    notify(true);
    return true;
  }

  return {
    speak,
    stop,
    get speaking() {
      return speaking;
    },
  };
}
