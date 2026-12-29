'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createProvider } = require('../src/main/providers');
const {
  buildSystemPrompt,
  buildStepsInput,
  historySteps,
  parseFunctionCalls,
  parseSearchQueries,
  parseSearchSources,
  isUnsupportedToolError,
  SEARCH_INSTRUCTION,
  NO_SEARCH_INSTRUCTION,
  TOOL_INSTRUCTION,
} = require('../src/main/providers/search');
const { OFFICE_SYSTEM, buildOfficePrompt, buildDraftPrompt, parseOfficePlan, extractJson, describePlan } = require('../src/main/office/prompt');
const { TOOL_DECLARATIONS } = require('../src/main/tools');

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    arrayBuffer: async () => Buffer.from(JSON.stringify(body)),
  };
}

function fakeFetch(handler) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    return handler(url, init, calls.length);
  };
  impl.calls = calls;
  return impl;
}

const GEMINI_SETTINGS = {
  provider: 'gemini',
  openai: { apiKey: '' },
  gemini: { apiKey: 'gm-test', chatModel: 'gemini-3.8-flash', imageModel: 'gemini-nano-banana-2.1' },
};

const OPENAI_SETTINGS = {
  provider: 'openai',
  openai: { apiKey: 'sk-test', chatModel: 'gpt-6.2-sol', imageModel: 'gpt-image-2.6-flare' },
  gemini: { apiKey: '' },
};

const SEARCH_REPLY = {
  id: 'int_1',
  status: 'completed',
  steps: [
    { type: 'thought', signature: 'abc' },
    { type: 'google_search_call', id: 'gs_1', arguments: { queries: ['iPhone current price'] } },
    { type: 'google_search_result', call_id: 'gs_1', result: [{ search_suggestions: '<div>widget</div>' }] },
    {
      type: 'model_output',
      content: [
        {
          type: 'text',
          text: 'The iPhone 17 costs about 9,995 SEK today.',
          annotations: [
            { type: 'url_citation', url: 'https://apple.com/se/iphone', title: 'Apple', start_index: 0, end_index: 20 },
            { type: 'url_citation', url: 'https://example.se/iphone-price', title: 'Example', start_index: 21, end_index: 50 },
            { type: 'url_citation', url: 'https://apple.com/se/iphone', title: 'Apple again', start_index: 0, end_index: 10 },
          ],
        },
      ],
    },
  ],
  output_text: 'The iPhone 17 costs about 9,995 SEK today.',
};

// ---------------- System prompt and parsing ----------------

test('search prompt: web search instructions are added when search is on, and a plain note when it is off', () => {
  const on = buildSystemPrompt('You are a helper.', { search: true, tools: true });
  assert.match(on, /You are a helper\./);
  assert.ok(on.includes(TOOL_INSTRUCTION));
  assert.ok(on.includes(SEARCH_INSTRUCTION));
  assert.match(on, /Google Search/);
  assert.match(on, /source links/);
  assert.match(on, /show the steps/);

  const off = buildSystemPrompt('You are a helper.', { search: false, tools: true });
  assert.ok(off.includes(NO_SEARCH_INSTRUCTION));
  assert.equal(off.includes(SEARCH_INSTRUCTION), false);
  assert.match(off, /Internet search is turned off/);

  // OpenAI (no tools, no search): no tool instruction, plain note about search.
  const plain = buildSystemPrompt('You are a helper.', { search: false, tools: false });
  assert.equal(plain.includes(TOOL_INSTRUCTION), false);
  assert.ok(plain.includes(NO_SEARCH_INSTRUCTION));
});

test('search answer parsing: sources come from url_citation annotations without duplicates', () => {
  const sources = parseSearchSources(SEARCH_REPLY);
  assert.deepEqual(sources, [
    { title: 'Apple', url: 'https://apple.com/se/iphone' },
    { title: 'Example', url: 'https://example.se/iphone-price' },
  ]);
  assert.deepEqual(parseSearchQueries(SEARCH_REPLY), ['iPhone current price']);

  // Legacy grounding chunks and steps-level annotations are also read.
  const legacy = {
    steps: [
      {
        type: 'model_output',
        content: [
          { type: 'text', text: 'Answer.', grounding_chunks: [{ web: { uri: 'https://one.example/a', title: 'One' } }] },
          { type: 'text', text: 'More.', annotations: [{ type: 'url_citation', uri: 'https://two.example/b' }] },
        ],
      },
    ],
  };
  assert.deepEqual(parseSearchSources(legacy), [
    { title: 'One', url: 'https://one.example/a' },
    { title: 'https://two.example/b', url: 'https://two.example/b' },
  ]);

  // Only web links count.
  assert.deepEqual(parseSearchSources({ steps: [{ type: 'model_output', content: [{ type: 'text', text: 'x' }] }] }), []);
  assert.deepEqual(parseSearchSources({}), []);
  assert.deepEqual(parseSearchSources({ steps: [{ type: 'model_output', content: [{ annotations: [{ type: 'url_citation', url: 'javascript:alert(1)' }] }] }] }), []);
});

test('function calls and stateless input steps are read and built correctly', () => {
  const reply = {
    steps: [
      { type: 'thought', signature: 's' },
      { type: 'function_call', id: 'fc_1', name: 'calculate', arguments: { expression: '18% of 4200' } },
      { type: 'function_call', id: 'fc_2', name: 'search_files', arguments: '{"query":"budget"}' },
    ],
  };
  assert.deepEqual(parseFunctionCalls(reply), [
    { id: 'fc_1', name: 'calculate', arguments: { expression: '18% of 4200' } },
    { id: 'fc_2', name: 'search_files', arguments: { query: 'budget' } },
  ]);
  assert.deepEqual(parseFunctionCalls({ steps: [{ type: 'model_output', content: [{ type: 'text', text: 'hi' }] }] }), []);

  const single = buildStepsInput([{ role: 'user', text: 'Hello', images: [{ data: 'AAAA', mimeType: 'image/png' }] }]);
  assert.deepEqual(single, [
    {
      type: 'user_input',
      content: [
        { type: 'text', text: 'Hello' },
        { type: 'image', mime_type: 'image/png', data: 'AAAA' },
      ],
    },
  ]);

  const multi = buildStepsInput([
    { role: 'user', text: 'Hi' },
    { role: 'assistant', text: 'Hello!' },
    { role: 'user', text: 'What is 2+2?' },
  ]);
  assert.equal(multi.length, 3);
  assert.equal(multi[0].type, 'user_input');
  assert.equal(multi[1].type, 'model_output');
  assert.equal(multi[1].content[0].text, 'Hello!');
  assert.equal(multi[2].type, 'user_input');

  const kept = historySteps({
    steps: [
      { type: 'thought', signature: 'x' },
      { type: 'google_search_call', arguments: { queries: ['q'] } },
      { type: 'google_search_result', call_id: 'gs' },
      { type: 'function_call', id: 'fc_1', name: 'calculate', arguments: {} },
    ],
  });
  assert.deepEqual(kept.map((step) => step.type), ['google_search_call', 'function_call']);

  assert.equal(isUnsupportedToolError(Object.assign(new Error('Google Gemini returned an error (400): Unknown name "google_search"'), { code: 'provider_error' })), true);
  assert.equal(isUnsupportedToolError(Object.assign(new Error('The API key was rejected'), { code: 'bad_key' })), false);
  assert.equal(isUnsupportedToolError(Object.assign(new Error('Too many tool calls'), { code: 'provider_error' })), false);
});

// ---------------- Gemini chat with tools and search ----------------

test('gemini chatWithTools: function call round trip, then answer with search sources', async () => {
  const fetchImpl = fakeFetch((url, init) => {
    const body = JSON.parse(init.body);
    const hasResult = body.input.some((step) => step.type === 'function_result');
    if (!hasResult) {
      return jsonResponse({
        steps: [
          { type: 'thought', signature: 't' },
          { type: 'function_call', id: 'fc_1', name: 'calculate', arguments: { expression: '18% of 4200' } },
        ],
      });
    }
    return jsonResponse({
      ...SEARCH_REPLY,
      output_text: '18% of 4200 is 756. Calculation: 18% = 0.18, then 0.18 × 4200 = 756.',
    });
  });
  const provider = createProvider(GEMINI_SETTINGS, { fetchImpl });
  const executed = [];
  const result = await provider.chatWithTools({
    system: 'You are a helper.',
    messages: [{ role: 'user', text: 'What is 18% of 4200?' }],
    tools: TOOL_DECLARATIONS,
    search: true,
    executeTool: async (name, args) => {
      executed.push({ name, args });
      return { ok: true, summary: '18% of 4200 = 756', result: { expression: args.expression, formatted: '756', steps: ['18% = 0.18', '0.18 × 4200 = 756'] } };
    },
  });

  assert.deepEqual(executed, [{ name: 'calculate', args: { expression: '18% of 4200' } }]);
  assert.match(result.text, /756/);
  assert.deepEqual(result.toolRuns, [
    { name: 'calculate', args: { expression: '18% of 4200' }, ok: true, summary: '18% of 4200 = 756', data: null },
  ]);
  assert.deepEqual(result.sources.map((source) => source.url), ['https://apple.com/se/iphone', 'https://example.se/iphone-price']);
  assert.deepEqual(result.queries, ['iPhone current price']);
  assert.equal(result.searchUsed, true);
  assert.equal(result.searchUnavailable, false);

  // Request 1: function tools plus google_search, system prompt with search instructions.
  const first = JSON.parse(fetchImpl.calls[0].init.body);
  assert.equal(first.store, false);
  assert.equal(first.model, 'gemini-3.8-flash');
  assert.equal(first.tools.length, TOOL_DECLARATIONS.length + 1);
  assert.deepEqual(first.tools[first.tools.length - 1], { type: 'google_search' });
  assert.equal(first.tools[0].type, 'function');
  assert.ok(first.system_instruction.includes(SEARCH_INSTRUCTION));
  assert.equal(first.input[0].type, 'user_input');

  // Request 2: carries the function_call and the function_result linked by call_id.
  const second = JSON.parse(fetchImpl.calls[1].init.body);
  const call = second.input.find((step) => step.type === 'function_call');
  const answer = second.input.find((step) => step.type === 'function_result');
  assert.equal(call.id, 'fc_1');
  assert.deepEqual(answer, {
    type: 'function_result',
    call_id: 'fc_1',
    name: 'calculate',
    result: { expression: '18% of 4200', formatted: '756', steps: ['18% = 0.18', '0.18 × 4200 = 756'] },
  });
  assert.ok(!second.input.some((step) => step.type === 'thought'), 'thought steps are not sent back');
});

test('gemini chatWithTools: search off means no google_search tool and a plain note', async () => {
  const fetchImpl = fakeFetch(() => jsonResponse({ steps: [{ type: 'model_output', content: [{ type: 'text', text: 'Answer without web.' }] }] }));
  const provider = createProvider(GEMINI_SETTINGS, { fetchImpl });
  const result = await provider.chatWithTools({
    system: 'You are a helper.',
    messages: [{ role: 'user', text: 'Hello' }],
    tools: TOOL_DECLARATIONS,
    search: false,
    executeTool: async () => ({ ok: true, summary: '', result: {} }),
  });
  assert.equal(result.text, 'Answer without web.');
  assert.deepEqual(result.sources, []);
  assert.equal(result.searchAvailable, false);
  assert.equal(result.searchUnavailable, false);
  const body = JSON.parse(fetchImpl.calls[0].init.body);
  assert.equal(body.tools.some((tool) => tool.type === 'google_search'), false);
  assert.ok(body.system_instruction.includes(NO_SEARCH_INSTRUCTION));
});

test('gemini chatWithTools: if search or tools are refused, the answer still comes from the model alone', async () => {
  const fetchImpl = fakeFetch((url, init) => {
    const body = JSON.parse(init.body);
    if ((body.tools || []).some((tool) => tool.type === 'google_search')) {
      return jsonResponse({ error: { code: 400, message: 'Unknown name "google_search": Cannot find field.', status: 'INVALID_ARGUMENT' } }, 400);
    }
    return jsonResponse({ steps: [{ type: 'model_output', content: [{ type: 'text', text: 'A plain model answer.' }] }] });
  });
  const provider = createProvider(GEMINI_SETTINGS, { fetchImpl });
  const result = await provider.chatWithTools({
    system: 'You are a helper.',
    messages: [{ role: 'user', text: 'What is the current price?' }],
    tools: TOOL_DECLARATIONS,
    search: true,
    executeTool: async () => ({ ok: true, summary: '', result: {} }),
  });
  assert.equal(result.text, 'A plain model answer.');
  assert.equal(result.searchUnavailable, true, 'the app can say plainly that search was not available');
  assert.equal(result.searchAvailable, false);
  assert.deepEqual(result.sources, []);
  // The retry kept the function tools but dropped only the search tool.
  const retry = JSON.parse(fetchImpl.calls[1].init.body);
  assert.equal(retry.tools.some((tool) => tool.type === 'google_search'), false);
  assert.equal(retry.tools.length, TOOL_DECLARATIONS.length);
  assert.ok(retry.system_instruction.includes(NO_SEARCH_INSTRUCTION));
});

test('gemini chatWithTools: a tool failure is passed to the model as a plain message, not thrown', async () => {
  const fetchImpl = fakeFetch((url, init) => {
    const body = JSON.parse(init.body);
    const answer = body.input.find((step) => step.type === 'function_result');
    if (!answer) {
      return jsonResponse({ steps: [{ type: 'function_call', id: 'fc_9', name: 'search_files', arguments: { query: 'budget' } }] });
    }
    return jsonResponse({ steps: [{ type: 'model_output', content: [{ type: 'text', text: 'The file index is empty. Open Files and press Re-index.' }] }] });
  });
  const provider = createProvider(GEMINI_SETTINGS, { fetchImpl });
  const result = await provider.chatWithTools({
    system: 'Helper',
    messages: [{ role: 'user', text: 'Find the budget file' }],
    tools: TOOL_DECLARATIONS,
    search: false,
    executeTool: async () => ({ ok: false, summary: 'The file index is empty. Open Files and press Re-index.', result: { error: 'The file index is empty. Open Files and press Re-index.', code: 'index_empty' } }),
  });
  assert.equal(result.toolRuns.length, 1);
  assert.equal(result.toolRuns[0].ok, false);
  assert.match(result.toolRuns[0].summary, /index is empty/);
  const second = JSON.parse(fetchImpl.calls[1].init.body);
  const answer = second.input.find((step) => step.type === 'function_result');
  assert.equal(answer.result.code, 'index_empty');
});

test('openai chatWithTools gives a plain chat answer and says tools need Gemini', async () => {
  const fetchImpl = fakeFetch(() => jsonResponse({ choices: [{ message: { role: 'assistant', content: 'Plain OpenAI answer.' } }] }));
  const provider = createProvider(OPENAI_SETTINGS, { fetchImpl });
  const result = await provider.chatWithTools({ system: 'Helper', messages: [{ role: 'user', text: 'Hi' }], tools: TOOL_DECLARATIONS, search: true });
  assert.equal(result.text, 'Plain OpenAI answer.');
  assert.equal(result.toolsUnavailable, true);
  assert.deepEqual(result.toolRuns, []);
  const body = JSON.parse(fetchImpl.calls[0].init.body);
  assert.match(body.messages[0].content, /Internet search is turned off/);
});

// ---------------- Office edit plans ----------------

test('office plan parsing: docx, xlsx and pptx edit plans are read from JSON answers', () => {
  const docx = parseOfficePlan(
    '```json\n{"summary":"Add a totals line.","changes":[{"paragraph":3,"text":"New text."},{"paragraph":"x","text":"bad"}],"addParagraphs":[{"after":2,"text":"Inserted."}],"append":["At the end."]}\n```',
    'docx'
  );
  assert.equal(docx.summary, 'Add a totals line.');
  assert.deepEqual(docx.changes, [{ paragraph: 3, text: 'New text.' }]);
  assert.deepEqual(docx.addParagraphs, [{ after: 2, text: 'Inserted.' }]);
  assert.deepEqual(docx.append, ['At the end.']);

  const xlsx = parseOfficePlan(
    JSON.stringify({
      summary: 'Add totals',
      changes: [
        { sheet: 'Sheet1', cell: 'B5', value: 42 },
        { sheet: 'Sheet1', cell: 'B6', formula: '=SUM(B2:B5)' },
        { sheet: 'Sheet1', cell: 'C1', value: '' },
        { cell: '' },
      ],
      addRows: [{ sheet: 'Sheet1', rows: [['Total', '=SUM(B2:B4)'], 'plain'] }, { sheet: 'Sheet1', rows: [] }],
    }),
    'xlsx'
  );
  assert.deepEqual(xlsx.changes, [
    { sheet: 'Sheet1', cell: 'B5', value: 42 },
    { sheet: 'Sheet1', cell: 'B6', formula: '=SUM(B2:B5)' },
    { sheet: 'Sheet1', cell: 'C1', value: '' },
  ]);
  assert.deepEqual(xlsx.addRows, [{ sheet: 'Sheet1', rows: [['Total', '=SUM(B2:B4)'], ['plain']] }]);

  const pptx = parseOfficePlan(
    JSON.stringify({ summary: 'Add a slide', changes: [{ slide: 2, paragraph: 1, text: 'Edited line.' }], addSlides: [{ title: 'Budget', bullets: ['One', ' ', 'Two'] }, { title: '', bullets: [] }] }),
    'pptx'
  );
  assert.deepEqual(pptx.changes, [{ slide: 2, paragraph: 1, text: 'Edited line.' }]);
  assert.deepEqual(pptx.addSlides, [{ title: 'Budget', bullets: ['One', 'Two'] }]);

  assert.equal(describePlan(docx), '1 change, 1 new paragraph, 1 new line at the end');
  assert.equal(describePlan(pptx), '1 change, 1 new slide');
});

test('office plan parsing: unreadable answers and plans with no change give plain errors', () => {
  const aiFailed = (text, kind, pattern) => {
    assert.throws(() => parseOfficePlan(text, kind), (err) => {
      assert.equal(err.code, 'ai_failed');
      assert.match(err.message, pattern || /could not be read as an edit/);
      return true;
    });
  };
  aiFailed('Sorry, I cannot do that.', 'docx');
  aiFailed('', 'xlsx');
  aiFailed('[]', 'pptx');
  aiFailed(JSON.stringify({ summary: 'Nothing to do', changes: [] }), 'docx', /did not suggest any change/);
  aiFailed(JSON.stringify({ changes: [{ paragraph: 'one', text: 'x' }] }), 'docx', /did not suggest any change/);
  aiFailed(JSON.stringify({ changes: [{ cell: '', value: 1 }] }), 'xlsx', /did not suggest any change/);
  aiFailed(JSON.stringify({ addSlides: [{ title: '', bullets: [] }] }), 'pptx', /did not suggest any change/);
  assert.throws(() => parseOfficePlan('{"changes":[]}', 'pdf'), /Only Word, Excel and PowerPoint/);
  assert.equal(extractJson('text before {"a":1} text after').a, 1);
  assert.equal(extractJson('not json'), null);
});

test('office prompts: edit and create prompts describe the file content and the answer shape', () => {
  const edit = buildOfficePrompt({ kind: 'docx', fileName: 'budget.docx', previewText: '[0] [heading 1] Budget\n[1] Text', instruction: 'Add a totals row' });
  assert.match(edit, /File: budget\.docx \(Word document\)/);
  assert.match(edit, /\[0\] \[heading 1\] Budget/);
  assert.match(edit, /Instruction from the user: Add a totals row/);
  assert.match(edit, /"paragraph": 3/);
  assert.match(OFFICE_SYSTEM, /JSON only/);

  const sheet = buildOfficePrompt({ kind: 'xlsx', fileName: 't.xlsx', previewText: 'Sheet "Sheet1"\nA1: Item | B1: Cost', instruction: 'add a totals row' });
  assert.match(sheet, /"formula": "=SUM\(B2:B4\)"/);
  assert.match(sheet, /Never replace a formula/);

  const slides = buildOfficePrompt({ kind: 'pptx', fileName: 'deck.pptx', previewText: 'Slide 1: Budget', instruction: 'add a slide about next year' });
  assert.match(slides, /"addSlides"/);

  assert.match(buildDraftPrompt({ type: 'xlsx', title: 'Totals', instruction: 'two columns' }), /one row per line, cells separated by commas/);
  assert.match(buildDraftPrompt({ type: 'pptx', instruction: 'three slides' }), /# Slide title/);
  assert.match(buildDraftPrompt({ type: 'docx', instruction: 'a memo' }), /# /);
});

test('providers planOfficeEdit: Gemini and OpenAI both return the parsed plan', async () => {
  const plan = { summary: 'Add totals', changes: [{ sheet: 'Sheet1', cell: 'B5', formula: '=SUM(B2:B4)' }] };
  const geminiFetch = fakeFetch(() => jsonResponse({ steps: [{ type: 'model_output', content: [{ type: 'text', text: JSON.stringify(plan) }] }] }));
  const gemini = createProvider(GEMINI_SETTINGS, { fetchImpl: geminiFetch });
  const geminiPlan = await gemini.planOfficeEdit({ kind: 'xlsx', fileName: 'budget.xlsx', previewText: 'Sheet "Sheet1"', instruction: 'add a totals row' });
  assert.deepEqual(geminiPlan.changes, plan.changes);
  const gBody = JSON.parse(geminiFetch.calls[0].init.body);
  assert.equal(gBody.system_instruction, OFFICE_SYSTEM);
  assert.equal(gBody.store, false);
  assert.match(gBody.input[0].text, /add a totals row/);
  assert.equal(gBody.tools, undefined, 'office edits do not use tools');

  const openaiFetch = fakeFetch(() => jsonResponse({ choices: [{ message: { role: 'assistant', content: JSON.stringify(plan) } }] }));
  const openai = createProvider(OPENAI_SETTINGS, { fetchImpl: openaiFetch });
  const openaiPlan = await openai.planOfficeEdit({ kind: 'xlsx', fileName: 'budget.xlsx', previewText: 'Sheet "Sheet1"', instruction: 'add a totals row' });
  assert.deepEqual(openaiPlan.changes, plan.changes);
  const oBody = JSON.parse(openaiFetch.calls[0].init.body);
  assert.equal(oBody.messages[0].content, OFFICE_SYSTEM);

  const broken = createProvider(GEMINI_SETTINGS, { fetchImpl: fakeFetch(() => jsonResponse({ output_text: 'I am not sure.' })) });
  await assert.rejects(broken.planOfficeEdit({ kind: 'docx', fileName: 'a.docx', previewText: '', instruction: 'x' }), (err) => err.code === 'ai_failed');
});
