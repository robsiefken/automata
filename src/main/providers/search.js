'use strict';

// Helpers for Ask tool use and Google Search grounding.
// Pure functions: build the system prompt, read function calls from the
// Interactions reply, and read web sources from url_citation annotations.

const SEARCH_INSTRUCTION =
  'You can search the internet with Google Search. Use it when the question needs current facts: news, prices, today\'s date, recent events, or words like "current", "latest" or "now". ' +
  'When you use web results, tell the user in one short sentence what you found and always list the source links at the end of your answer. ' +
  'If the search finds nothing useful, say so and answer from what you know.';

const NO_SEARCH_INSTRUCTION =
  'Internet search is turned off in Settings. Do not claim to look anything up online. If the question needs current facts, say plainly that internet search is off and answer from what you know.';

const TOOL_INSTRUCTION =
  'You have tools. Use them when they fit: calculate for every math question, search_files to find files on the computer, read_office_file to read a Word, Excel or PowerPoint file, create_office_file to make a new Word, Excel or PowerPoint file. ' +
  'For math, show the steps the calculator gives you, not only the result. ' +
  'Never say that you created, changed or saved a file unless a tool did it. If a tool fails, tell the user the plain message from the tool. ' +
  'Tools never change existing files; new files are saved in the output folder.';

/** System prompt for Ask, with instructions for tools and web search. */
function buildSystemPrompt(system, { search = true, tools = true } = {}) {
  const base = String(system || '').trim();
  const parts = [base, tools ? TOOL_INSTRUCTION : '', search ? SEARCH_INSTRUCTION : NO_SEARCH_INSTRUCTION].filter(Boolean);
  return parts.join('\n\n');
}

/** Steps array from an Interactions reply (new "steps" or older "outputs"). */
function replySteps(json) {
  if (Array.isArray(json && json.steps)) return json.steps;
  if (Array.isArray(json && json.outputs)) return json.outputs;
  return [];
}

/** Read function_call steps. Returns [{ id, name, arguments }]. */
function parseFunctionCalls(json) {
  const calls = [];
  for (const step of replySteps(json)) {
    if (!step || typeof step !== 'object') continue;
    if (step.type !== 'function_call' && step.type !== 'tool_call') continue;
    const name = step.name || (step.function && step.function.name) || '';
    let args = step.arguments !== undefined ? step.arguments : step.args;
    if (typeof args === 'string') {
      try {
        args = JSON.parse(args);
      } catch {
        args = {};
      }
    }
    if (!args || typeof args !== 'object') args = {};
    calls.push({ id: step.id || step.call_id || `call_${calls.length + 1}`, name: String(name), arguments: args });
  }
  return calls;
}

/** Read web search queries from google_search_call steps. */
function parseSearchQueries(json) {
  const queries = [];
  for (const step of replySteps(json)) {
    if (!step || step.type !== 'google_search_call') continue;
    const list = step.arguments && Array.isArray(step.arguments.queries) ? step.arguments.queries : [];
    for (const query of list) {
      const text = String(query || '').trim();
      if (text && !queries.includes(text)) queries.push(text);
    }
  }
  return queries;
}

/**
 * Read web sources from the reply: url_citation annotations on model_output
 * text blocks. Returns [{ title, url }] without duplicates, in order.
 */
function parseSearchSources(json) {
  const sources = [];
  const seen = new Set();
  const add = (url, title) => {
    const cleanUrl = String(url || '').trim();
    if (!/^https?:\/\//i.test(cleanUrl)) return;
    const key = cleanUrl.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    sources.push({ title: String(title || '').trim() || cleanUrl, url: cleanUrl });
  };
  for (const step of replySteps(json)) {
    if (!step || typeof step !== 'object') continue;
    const blocks = [];
    if (Array.isArray(step.content)) blocks.push(...step.content);
    if (Array.isArray(step.grounding_chunks)) blocks.push(...step.grounding_chunks);
    if (Array.isArray(step.groundingChunks)) blocks.push(...step.groundingChunks);
    for (const block of blocks) {
      if (!block || typeof block !== 'object') continue;
      // Inline citations on a text block.
      for (const note of Array.isArray(block.annotations) ? block.annotations : []) {
        if (note && (note.type === 'url_citation' || (!note.type && note.url))) {
          add(note.url || note.uri, note.title);
        }
      }
      // Older grounding chunks shape (chunks can sit on the block or on the step).
      const web = block.web || block.retrieved_context || null;
      if (web && web.uri) add(web.uri, web.title);
      for (const chunk of [...(Array.isArray(block.grounding_chunks) ? block.grounding_chunks : []), ...(Array.isArray(block.groundingChunks) ? block.groundingChunks : [])]) {
        const info = chunk && (chunk.web || chunk.retrieved_context || chunk.retrievedContext);
        if (info && info.uri) add(info.uri, info.title);
      }
    }
    for (const note of Array.isArray(step.annotations) ? step.annotations : []) {
      if (note && (note.type === 'url_citation' || note.url)) add(note.url || note.uri, note.title);
    }
  }
  return sources;
}

/**
 * Make the stateless interactions input (steps) from our chat messages.
 * A single user turn is sent as user_input content (text + images).
 * A longer conversation is sent as a text transcript plus the last images.
 */
function buildStepsInput(messages) {
  const turns = (messages || []).filter((m) => m && ((m.text && m.text.trim()) || (m.images && m.images.length)));
  if (turns.length === 0) return [];
  if (turns.length === 1 && turns[0].role !== 'assistant') {
    const only = turns[0];
    const content = [];
    if (only.text && only.text.trim()) content.push({ type: 'text', text: only.text });
    for (const image of only.images || []) {
      content.push({ type: 'image', mime_type: image.mimeType || 'image/png', data: image.data });
    }
    if (content.length === 0) content.push({ type: 'text', text: '' });
    return [{ type: 'user_input', content }];
  }
  const steps = [];
  for (const turn of turns) {
    if (turn.role === 'assistant') {
      steps.push({ type: 'model_output', content: [{ type: 'text', text: String(turn.text || '') }] });
    } else {
      const content = [{ type: 'text', text: String(turn.text || '') }];
      steps.push({ type: 'user_input', content });
    }
  }
  const last = turns[turns.length - 1];
  if (last.role !== 'assistant' && last.images && last.images.length) {
    const lastStep = steps[steps.length - 1];
    for (const image of last.images) {
      lastStep.content.push({ type: 'image', mime_type: image.mimeType || 'image/png', data: image.data });
    }
  }
  return steps;
}

/** The response steps that are worth sending back in stateless history. */
function historySteps(json) {
  const keep = new Set(['model_output', 'function_call', 'google_search_call', 'google_search_result']);
  return replySteps(json)
    .filter((step) => step && typeof step === 'object' && keep.has(step.type))
    .map((step) => {
      // Drop google_search_result output: it is not needed for the next round.
      if (step.type === 'google_search_result') return null;
      // Model output goes back as plain text only. Annotations and other reply-only fields are not input fields.
      if (step.type === 'model_output') {
        const texts = (Array.isArray(step.content) ? step.content : [])
          .filter((part) => part && typeof part.text === 'string' && part.text)
          .map((part) => ({ type: 'text', text: part.text }));
        if (texts.length === 0) return null;
        return { type: 'model_output', content: texts };
      }
      return step;
    })
    .filter(Boolean);
}

/** True when the provider refused the tools (search or functions) for this model or key. */
function isUnsupportedToolError(err) {
  if (!err || !err.code) return false;
  if (!['provider_error', 'bad_request', 'permission_denied', 'not_implemented', 'model_not_found', 'not_found'].includes(err.code)) return false;
  return /unknown name|google[_ ]?search|grounding|function[_ ]?declaration|function[_ ]?calling|function[_ ]?call|invalid json payload|not supported|unsupported/i.test(String(err.message || ''));
}

module.exports = {
  SEARCH_INSTRUCTION,
  NO_SEARCH_INSTRUCTION,
  TOOL_INSTRUCTION,
  buildSystemPrompt,
  replySteps,
  parseFunctionCalls,
  parseSearchQueries,
  parseSearchSources,
  buildStepsInput,
  historySteps,
  isUnsupportedToolError,
};
