// Fake window.desk bridge for the browser preview of the Automata UI.
// It returns sample data only. Nothing here talks to the network or the disk.
// The real app uses src/preload/preload.js and the Electron main process.

(function () {
  'use strict';

  const DATA_DIR = 'E:\\Automata\\AutomataData';
  const OUTPUT_DIR = DATA_DIR + '\\Output';
  const DOCS = 'E:\\Users\\Rob\\Documents';

  // ---------- Sample pictures (SVG data URLs) ----------

  function esc(text) {
    return String(text === null || text === undefined ? '' : text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // A fake screenshot of a Word-like window.
  function shot(windowTitle, heading, lines, accent) {
    const rows = (lines || [])
      .map((line, i) => `<rect x="250" y="${300 + i * 54}" width="${Math.min(760, 90 + String(line).length * 13)}" height="18" rx="4" fill="${i === 0 ? (accent || '#1a5fb4') : '#c3ccd8'}"/>`)
      .join('');
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">` +
      `<rect width="1280" height="720" fill="#dfe5ee"/>` +
      `<rect x="0" y="0" width="1280" height="58" fill="#1f2a37"/>` +
      `<circle cx="30" cy="29" r="9" fill="#43536a"/><circle cx="58" cy="29" r="9" fill="#43536a"/><circle cx="86" cy="29" r="9" fill="#43536a"/>` +
      `<text x="118" y="36" font-family="Segoe UI, Arial" font-size="20" fill="#ffffff">${esc(windowTitle)}</text>` +
      `<rect x="0" y="58" width="1280" height="92" fill="#ffffff"/>` +
      `<rect x="24" y="82" width="66" height="40" rx="6" fill="#eef1f5" stroke="#c3ccd8"/><rect x="104" y="82" width="66" height="40" rx="6" fill="#eef1f5" stroke="#c3ccd8"/><rect x="184" y="82" width="66" height="40" rx="6" fill="#eef1f5" stroke="#c3ccd8"/>` +
      `<rect x="186" y="150" width="104" height="34" rx="4" fill="#1a5fb4"/><text x="206" y="173" font-family="Segoe UI, Arial" font-size="16" fill="#ffffff">Insert</text>` +
      `<rect x="90" y="236" width="1100" height="440" rx="6" fill="#ffffff" stroke="#c3ccd8"/>` +
      `<text x="250" y="278" font-family="Segoe UI, Arial" font-size="30" font-weight="700" fill="#1c2430">${esc(heading)}</text>` +
      rows +
      `<rect x="250" y="${300 + (lines || []).length * 54 + 20}" width="280" height="120" rx="8" fill="${accent ? '#e8f1fb' : '#f4f6f9'}" stroke="${accent || '#c3ccd8'}" stroke-dasharray="8 6"/>` +
      `<text x="272" y="${300 + (lines || []).length * 54 + 80}" font-family="Segoe UI, Arial" font-size="17" fill="#3a4656">${esc(lines && lines.length ? lines[lines.length - 1] : '')}</text>` +
      `</svg>`;
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  const SHOT_WORD = shot('Budget 2026 - Word', 'Budget 2026', ['The budget for the year', 'Income and costs', 'To add a table:'], '');
  const SHOT_INSERT = shot('Budget 2026 - Word', 'Budget 2026', ['Insert tab is open', 'Choose Table', 'Pick 3 x 3 cells'], '#1a5fb4');
  const SHOT_TABLE = shot('Budget 2026 - Word', 'Budget 2026', ['Table 3 x 3 is in the page', 'Type the numbers', 'Save the file'], '#2e7d32');

  // ---------- Settings ----------

  const DEFAULT_SETTINGS = {
    provider: 'gemini',
    openai: { apiKey: '', chatModel: 'gpt-6.2-sol', imageModel: 'gpt-image-2.6-flare', transcribeModel: 'gpt-transcribe' },
    gemini: { apiKey: '', chatModel: 'gemini-3.8-flash', imageModel: 'gemini-nano-banana-2.1', transcribeModel: 'gemini-transcribe-1' },
    outputDir: '',
    voice: { micDeviceId: '', readAloud: false, narrationVoice: '', rate: 1, keepRecordings: false, language: 'en' },
    capture: { frameWidth: 1280, maxFrames: 60 },
    search: { enabled: true },
  };
  let settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));

  function dirs() {
    return {
      portableDir: 'E:\\Automata',
      dataDir: DATA_DIR,
      settingsFile: DATA_DIR + '\\settings.json',
      defaultOutputDir: OUTPUT_DIR,
      outputDir: OUTPUT_DIR,
      recordingsDir: DATA_DIR + '\\Recordings',
      guidesDir: DATA_DIR + '\\Guides',
      indexFile: DATA_DIR + '\\index\\files-index.json',
    };
  }

  function info() {
    return { appVersion: '1.6.5', settings: JSON.parse(JSON.stringify(settings)), dirs: dirs() };
  }

  function plainError(message) {
    return new Error(message);
  }

  // ---------- Guides sample data ----------

  const GUIDE_A = {
    id: 'guide-20261221-141500-a1b2',
    title: 'Make a table in Word',
    intro: 'This guide shows how to add a table in Word and fill it with numbers.',
    category: 'Office',
    status: 'ready',
    sourceName: 'Screen 1',
    createdAt: '2026-12-21T14:15:00.000Z',
    updatedAt: '2026-12-21T14:22:00.000Z',
    frames: [
      { file: 'frame-0001.png', windowTitle: 'Budget 2026 - Word', capturedAt: '2026-12-21T14:15:20.000Z', width: 1280, height: 720 },
      { file: 'frame-0002.png', windowTitle: 'Insert Table - Word', capturedAt: '2026-12-21T14:15:50.000Z', width: 1280, height: 720 },
      { file: 'frame-0003.png', windowTitle: 'Budget 2026 - Word', capturedAt: '2026-12-21T14:16:25.000Z', width: 1280, height: 720 },
    ],
    steps: [
      { id: 's-1a2b3c4d', title: 'Open the Insert tab', instruction: 'Click Insert at the top of Word.', image: 'frame-0001.png' },
      { id: 's-2b3c4d5e', title: 'Choose a table', instruction: 'Click Table and pick 3 x 3 cells.', image: 'frame-0002.png' },
      { id: 's-3c4d5e6f', title: 'Type the numbers', instruction: 'Click in a cell and type the numbers. Press Tab to go to the next cell.', image: 'frame-0003.png' },
    ],
    video: 'video.webm',
  };

  const GUIDE_B = {
    id: 'guide-20261227-090000-c3d4',
    title: 'Save a file as PDF',
    intro: 'How to save a Word document as a PDF file.',
    category: 'Office',
    status: 'ready',
    sourceName: 'Word - Screen 1',
    createdAt: '2026-12-27T09:00:00.000Z',
    updatedAt: '2026-12-27T09:05:00.000Z',
    frames: [{ file: 'pdf-1.png', windowTitle: 'Save As - Word', capturedAt: '2026-12-27T09:00:40.000Z', width: 1280, height: 720 }],
    steps: [{ id: 's-4d5e6f70', title: 'Pick PDF', instruction: 'Open Save As and choose PDF in the file type list.', image: 'pdf-1.png' }],
    video: '',
  };

  let guides = [GUIDE_A, GUIDE_B];
  let guideCategories = ['Office', 'Windows'];
  const guideShots = {
    'frame-0001.png': SHOT_WORD,
    'frame-0002.png': SHOT_INSERT,
    'frame-0003.png': SHOT_TABLE,
    'pdf-1.png': shot('Save As - Word', 'Save As', ['Choose PDF', 'Press Save'], '#1a5fb4'),
  };

  function guideSummary(guide) {
    return {
      id: guide.id,
      title: guide.title,
      intro: guide.intro,
      category: guide.category || '',
      status: guide.status,
      stepCount: guide.steps.length,
      frameCount: guide.frames.length,
      hasVideo: Boolean(guide.video),
      createdAt: guide.createdAt,
      updatedAt: guide.updatedAt,
    };
  }

  function findGuide(id) {
    const guide = guides.find((item) => item.id === id);
    if (!guide) throw plainError('That guide could not be found. It may have been deleted.');
    return guide;
  }

  function saveGuide(guide) {
    guide.updatedAt = new Date().toISOString();
    guides = guides.map((item) => (item.id === guide.id ? guide : item));
    return JSON.parse(JSON.stringify(guide));
  }

  // ---------- Files sample data ----------

  const INDEX_FILE_COUNT = 1284;
  let fileFolders = [DOCS + '\\Ekonomi', DOCS];
  let fileBuiltAt = '2026-12-20T09:15:00.000Z';

  const SEARCH_SAMPLES = [
    {
      path: DOCS + '\\Budget 2026.xlsx',
      name: 'Budget 2026.xlsx',
      dir: DOCS,
      ext: 'xlsx',
      size: 24112,
      modified: '2026-12-18T10:12:00.000Z',
      matchedIn: 'name',
      snippet: '',
    },
    {
      path: DOCS + '\\Anteckningar\\budget-planering.txt',
      name: 'budget-planering.txt',
      dir: DOCS + '\\Anteckningar',
      ext: 'txt',
      size: 1840,
      modified: '2026-12-11T08:30:00.000Z',
      matchedIn: 'content',
      snippet: '... the budget for the trip is 4200 kronor. We must send it to the board before Friday ...',
    },
    {
      path: DOCS + '\\Ekonomi\\Utgifter 2026-11.docx',
      name: 'Utgifter 2026-11.docx',
      dir: DOCS + '\\Ekonomi',
      ext: 'docx',
      size: 18432,
      modified: '2026-12-02T15:40:00.000Z',
      matchedIn: 'content',
      snippet: '... last month budget summary: costs 12,400 kr and travel 3,100 kr ...',
    },
  ];

  function fileStatus() {
    const built = fileBuiltAt ? Date.parse(fileBuiltAt) : NaN;
    const ageMs = Number.isFinite(built) ? Math.max(0, Date.now() - built) : null;
    const hasIndex = Boolean(fileBuiltAt) && fileFolders.length > 0;
    return {
      folders: fileFolders.slice(),
      fileCount: hasIndex ? INDEX_FILE_COUNT : 0,
      textCount: hasIndex ? 214 : 0,
      builtAt: hasIndex ? fileBuiltAt : '',
      ageMs: hasIndex ? ageMs : null,
      stale: hasIndex ? ageMs > 7 * 24 * 3600 * 1000 : false,
      building: false,
      contentExts: 'txt, md, csv, docx',
    };
  }

  // ---------- Office sample data ----------

  const XLSX_PREVIEW_BASE = {
    sheets: [
      {
        name: 'Budget',
        rowCount: 5,
        columnCount: 3,
        columns: ['A', 'B', 'C'],
        rows: [
          ['Item', 'Cost', 'Note'],
          ['Train', '900', ''],
          ['Hotel', '3300', ''],
          ['Food', '450', ''],
          ['Total', '4650', '=SUM(B2:B4)'],
        ],
      },
    ],
    formulas: [{ sheet: 'Budget', cell: 'B5', formula: '=SUM(B2:B4)' }],
  };

  const DOCX_PREVIEW_BASE = {
    paragraphs: [
      { index: 0, text: 'Travel rules 2026', style: 'Heading1', heading: true, level: 1, inTable: false },
      { index: 1, text: 'This memo explains the new travel rules for all staff.', style: '', heading: false, level: 0, inTable: false },
      { index: 2, text: 'Book train tickets at least 14 days before the trip.', style: '', heading: false, level: 0, inTable: false },
      { index: 3, text: 'Send the receipt to ekonomi@example.se within one week.', style: '', heading: false, level: 0, inTable: false },
    ],
    tables: [],
    text: 'Travel rules 2026\nThis memo explains the new travel rules for all staff.\nBook train tickets at least 14 days before the trip.\nSend the receipt to ekonomi@example.se within one week.',
  };

  const PPTX_PREVIEW_BASE = {
    slides: [
      { number: 1, title: 'Kickoff 2026', texts: ['Kickoff 2026', 'Welcome', 'Plan for the spring'], notes: 'Say hello and thank everyone for coming.' },
      { number: 2, title: 'Budget', texts: ['Budget', 'Income: 1,200,000 kr', 'Costs: 900,000 kr'], notes: 'Mention the surplus.' },
    ],
  };

  let officeCurrent = null; // { path, name, kind, size, preview }

  function officeFile(kind, edited) {
    if (kind === 'docx') {
      const preview = JSON.parse(JSON.stringify(DOCX_PREVIEW_BASE));
      if (edited) {
        preview.paragraphs[1].text = 'This memo explains the new travel rules for all staff. (edited)';
        preview.paragraphs.push({ index: 4, text: 'New line added by the edit.', style: '', heading: false, level: 0, inTable: false });
      }
      return { name: 'Travel rules 2026.docx', kind: 'docx', preview };
    }
    if (kind === 'xlsx') {
      const preview = JSON.parse(JSON.stringify(XLSX_PREVIEW_BASE));
      if (edited) {
        preview.sheets[0].rows[2][1] = '3500';
        preview.sheets[0].rows.push(['Taxi', '250', '']);
        preview.sheets[0].rowCount = 6;
      }
      return { name: 'Budget 2026.xlsx', kind: 'xlsx', preview };
    }
    const preview = JSON.parse(JSON.stringify(PPTX_PREVIEW_BASE));
    if (edited) {
      preview.slides.push({ number: 3, title: 'The budget in short', texts: ['The budget in short', 'We have a surplus', 'More training in autumn'], notes: '' });
    }
    return { name: 'Kickoff 2026.pptx', kind: 'pptx', preview };
  }

  function kindOf(filePath) {
    const ext = String(filePath || '').toLowerCase().split('.').pop();
    return ext === 'xlsx' || ext === 'pptx' ? ext : 'docx';
  }

  function officeOpen(filePath) {
    const kind = kindOf(filePath);
    const sample = officeFile(kind, false);
    const name = String(filePath || '').split(/[\\/]/).pop() || sample.name;
    officeCurrent = { path: filePath, name, kind, size: kind === 'xlsx' ? 24112 : kind === 'docx' ? 18944 : 34210, preview: sample.preview };
    return JSON.parse(JSON.stringify(officeCurrent));
  }

  // ---------- AI with tools (sample answers) ----------

  function lastUserText(messages) {
    const list = Array.isArray(messages) ? messages : [];
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (list[i] && list[i].role === 'user') return String(list[i].text || '');
    }
    return '';
  }

  async function mockChat(options) {
    const text = lastUserText(options && options.messages).toLowerCase();
    const has = (word) => text.includes(word);
    if (has('18%') || has('%') || has('math') || has('calculate') || has('plus') || has('minus')) {
      return {
        text: '18% of 4200 is 756.\n\nSteps:\n- 18% = 0.18\n- 0.18 x 4200 = 756',
        toolRuns: [{ name: 'calculate', args: { expression: '18% of 4200' }, ok: true, summary: '18% of 4200 = 756', data: null }],
        sources: [],
        queries: [],
        searchUsed: false,
        searchAvailable: true,
        searchUnavailable: false,
      };
    }
    if (has('price') || has('current') || has('latest') || has('news') || has('today')) {
      return {
        text: 'The iPhone 17 with 256 GB costs about 11,995 kr at Apple in Sweden today. Prices differ between shops, so check the links below.',
        toolRuns: [],
        sources: [
          { title: 'Apple (Sverige) - iPhone', url: 'https://www.apple.com/se/shop/buy-iphone' },
          { title: 'Prisjakt - iPhone 17', url: 'https://www.prisjakt.nu/kategori.php?k=1234' },
        ],
        queries: ['iPhone pris idag'],
        searchUsed: true,
        searchAvailable: true,
        searchUnavailable: false,
        toolsUnavailable: false,
      };
    }
    if (has('spreadsheet') || has('excel') || has('create') || has('make a')) {
      return {
        text: 'I made a new spreadsheet with the totals in the output folder: E:\\Automata\\AutomataData\\Output\\Trip totals.xlsx. Open the Office section to look at it.',
        toolRuns: [{ name: 'create_office_file', args: { type: 'xlsx', title: 'Trip totals' }, ok: true, summary: 'Created "Trip totals.xlsx" in the output folder', data: { path: OUTPUT_DIR + '\\Trip totals.xlsx', kind: 'xlsx', name: 'Trip totals.xlsx' } }],
        sources: [],
        queries: [],
        searchUsed: false,
        searchAvailable: true,
        searchUnavailable: false,
      };
    }
    if (has('find') || has('file') || has('budget')) {
      return {
        text: 'I found 3 files for "budget". The most likely one is Budget 2026.xlsx in Documents. Open the Files section to search and open them.',
        toolRuns: [{ name: 'search_files', args: { query: 'budget' }, ok: true, summary: 'Found 3 files for "budget"', data: { total: 3, files: SEARCH_SAMPLES, stale: true } }],
        sources: [],
        queries: [],
        searchUsed: false,
        searchAvailable: true,
        searchUnavailable: false,
      };
    }
    if (has('hello') || has('hi') || has('hej')) {
      return {
        text: 'Hello Rob! This is the preview with sample data. Try: "What is 18% of 4200?", "What is the current price of the iPhone?", "Find the file with last month\'s budget", or "Make a spreadsheet of these totals".',
        toolRuns: [],
        sources: [],
        queries: [],
        searchUsed: false,
        searchAvailable: true,
        searchUnavailable: false,
      };
    }
    return {
      text: 'This is the preview with sample data, so I answer from a small set of examples. Try: "What is 18% of 4200?", "What is the current price of the iPhone?", "Find the file with last month\'s budget", or "Make a spreadsheet of these totals". Open Files and Office in the sidebar to see those pages with sample data.',
      toolRuns: [],
      sources: [],
      queries: [],
      searchUsed: false,
      searchAvailable: true,
      searchUnavailable: false,
    };
  }

  // ---------- Passwords (sample vault in memory) ----------

  const PASSWORD_SAMPLES = [
    { id: 'p-1', title: 'Work email', category: 'Work', url: 'https://outlook.office.com', username: 'rob@example.se', password: 'Preview-Passw0rd!23', notes: 'Sign in with the work account.' },
    { id: 'p-2', title: 'Office Wi-Fi', category: 'Work', url: '', username: '', password: 'Guest-2026-wifi', notes: 'Guest network in the meeting room.' },
  ];
  const passwordState = { exists: false, unlocked: false, master: '', entries: [], categories: ['Work', 'Personal'] };
  const PASSWORD_CHARS = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!@#$%^&*()-_=+[]{};:,.?';
  function passwordSummary(item) {
    return { id: item.id, title: item.title, category: item.category || '', url: item.url, username: item.username, hasNotes: Boolean(item.notes) };
  }
  function passwordCategoryName(value) {
    const name = String(value === null || value === undefined ? '' : value).trim().replace(/\s+/g, ' ').slice(0, 60);
    if (!name) throw plainError('Write a category name first.');
    return name;
  }
  function passwordStatus() {
    return { exists: passwordState.exists, unlocked: passwordState.unlocked, vaultPath: DATA_DIR + '\\Passwords\\vault.json' };
  }
  function passwordFields(entry) {
    const title = String((entry && entry.title) || '').trim();
    if (!title) throw plainError('Write a name for the password entry first.');
    if (!entry || !entry.password) throw plainError('Write or generate a password first.');
    return {
      title,
      category: String((entry && entry.category) || '').trim().replace(/\s+/g, ' ').slice(0, 60),
      url: String(entry.url || '').trim(),
      username: String(entry.username || '').trim(),
      password: entry.password,
      notes: String(entry.notes || '').trim(),
    };
  }

  // ---------- window.desk ----------

  window.desk = {
    settings: {
      get: async () => info(),
      save: async (raw) => {
        settings = Object.assign({}, settings, raw);
        if (raw && raw.voice) settings.voice = Object.assign({}, DEFAULT_SETTINGS.voice, raw.voice);
        if (raw && raw.capture) settings.capture = Object.assign({}, DEFAULT_SETTINGS.capture, raw.capture);
        if (raw && raw.search) settings.search = { enabled: raw.search.enabled !== false };
        return info();
      },
      setReadAloud: async (value) => {
        settings.voice.readAloud = value === true;
        return info();
      },
      pickOutputDir: async () => ({ canceled: true, path: '' }),
    },
    dialog: {
      pickDocument: async () => ({ canceled: true, path: '' }),
      pickImage: async () => ({ canceled: true, path: '' }),
      saveFile: async () => ({ canceled: true, path: '' }),
      confirmOverwrite: async () => false,
    },
    attachments: { pick: async () => ({ canceled: true, items: [] }) },
    docs: {
      open: async () => {
        throw plainError('The preview uses sample data. Opening real documents works in Automata on Windows.');
      },
      save: async () => ({ canceled: true, path: '' }),
    },
    images: {
      open: async () => ({ canceled: true }),
      generate: async () => {
        throw plainError('The preview uses sample data. Image generation works in Automata with your API key.');
      },
      edit: async () => {
        throw plainError('The preview uses sample data. Image editing works in Automata with your API key.');
      },
      saveCopy: async () => ({ canceled: true, path: '' }),
    },
    voice: {
      transcribe: async () => {
        throw plainError('The preview uses sample data. Voice transcription works in Automata on Windows.');
      },
      pickAudioFile: async () => ({ canceled: true, path: '', name: '' }),
      openRecordingsFolder: async () => ({ path: DATA_DIR + '\\Recordings' }),
    },
    ai: {
      chat: mockChat,
      test: async () => ({ ok: true, message: 'Connected to Google Gemini. The API key works (preview: no real request was made).' }),
    },
    guides: {
      sources: async () => [
        { id: 'screen:0:0', name: 'Screen 1', type: 'screen', thumbnail: SHOT_WORD },
        { id: 'window:101', name: 'Budget 2026 - Word', type: 'window', thumbnail: SHOT_INSERT },
        { id: 'window:202', name: 'Budget 2026.xlsx - Excel', type: 'window', thumbnail: SHOT_TABLE },
      ],
      start: async () => {
        throw plainError('Screen capture needs Windows. This preview shows sample guides only.');
      },
      frame: async () => ({ kept: true, count: 1, limitReached: false, file: 'frame-0001.png' }),
      videoChunk: async () => ({}),
      finishRecording: async () => GUIDE_A,
      cancelRecording: async () => ({ id: GUIDE_A.id }),
      build: async () => ({ guide: GUIDE_A, dropped: 0 }),
      list: async () => guides.map(guideSummary).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))),
      listCategories: async () => guideCategories.slice(),
      addCategory: async (options) => {
        const name = String(options.name || '').trim().replace(/\s+/g, ' ').slice(0, 60);
        if (!name) throw plainError('Write a category name first.');
        if (guideCategories.some((item) => item.toLowerCase() === name.toLowerCase())) {
          throw plainError('The category "' + name + '" already exists.');
        }
        guideCategories = guideCategories.concat([name]);
        return guideCategories.slice();
      },
      renameCategory: async (options) => {
        const index = guideCategories.indexOf(options.from);
        if (index < 0) throw plainError('That category could not be found. It may have been deleted.');
        const name = String(options.to || '').trim().replace(/\s+/g, ' ').slice(0, 60);
        if (!name) throw plainError('Write a category name first.');
        if (guideCategories.some((item, i) => i !== index && item.toLowerCase() === name.toLowerCase())) {
          throw plainError('The category "' + name + '" already exists.');
        }
        guideCategories[index] = name;
        guides = guides.map((guide) => (guide.category === options.from ? { ...guide, category: name } : guide));
        return guideCategories.slice();
      },
      deleteCategory: async (name) => {
        if (!guideCategories.includes(name)) throw plainError('That category could not be found. It may have been deleted.');
        guideCategories = guideCategories.filter((item) => item !== name);
        guides = guides.map((guide) => (guide.category === name ? { ...guide, category: '' } : guide));
        return guideCategories.slice();
      },
      setCategory: async (options) => {
        const guide = findGuide(options.id);
        const category = String(options.category || '');
        if (category && !guideCategories.includes(category)) throw plainError('That category no longer exists. Choose another category.');
        guide.category = category;
        return JSON.parse(JSON.stringify(guide));
      },
      get: async (id) => JSON.parse(JSON.stringify(findGuide(id))),
      save: async (options) => {
        const guide = findGuide(options.id);
        guide.title = options.title || guide.title;
        guide.intro = options.intro || '';
        if (options.category !== undefined) guide.category = options.category || '';
        if (Array.isArray(options.steps)) {
          guide.steps = guide.steps.map((step) => {
            const match = options.steps.find((item) => item.id === step.id);
            return match ? Object.assign({}, step, { title: match.title || step.title, instruction: match.instruction || '' }) : step;
          });
        }
        return saveGuide(guide);
      },
      rename: async (options) => {
        const guide = findGuide(options.id);
        guide.title = options.title || guide.title;
        return saveGuide(guide);
      },
      moveStep: async (options) => {
        const guide = findGuide(options.id);
        const index = guide.steps.findIndex((step) => step.id === options.stepId);
        const target = options.direction === 'up' ? index - 1 : index + 1;
        if (index >= 0 && target >= 0 && target < guide.steps.length) {
          const steps = guide.steps.slice();
          const moved = steps.splice(index, 1)[0];
          steps.splice(target, 0, moved);
          guide.steps = steps;
        }
        return saveGuide(guide);
      },
      deleteStep: async (options) => {
        const guide = findGuide(options.id);
        guide.steps = guide.steps.filter((step) => step.id !== options.stepId);
        guide.status = guide.steps.length > 0 ? 'ready' : 'draft';
        return saveGuide(guide);
      },
      addStep: async (options) => {
        const guide = findGuide(options.id);
        const id = 's-' + Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0');
        const step = { id, title: options.title || 'New step', instruction: options.instruction || '', image: options.imagePath ? 'manual.png' : '' };
        guide.steps = guide.steps.concat([step]);
        saveGuide(guide);
        return { guide: JSON.parse(JSON.stringify(guide)), stepId: id };
      },
      delete: async (id) => {
        findGuide(id);
        guides = guides.filter((item) => item.id !== id);
        return { id };
      },
      pickImage: async () => ({ canceled: true, path: '', name: '' }),
      image: async (options) => ({ dataUrl: guideShots[options.file] || SHOT_WORD, file: options.file }),
      video: async () => {
        throw plainError('The preview has no video file. The real app plays the recording here.');
      },
      export: async (options) => {
        const guide = findGuide(options.id);
        const ext = options.format === 'markdown' ? 'md' : options.format === 'docx' ? 'docx' : options.format;
        const safe = String(guide.title).replace(/[\\/:*?"<>|]+/g, '-');
        return {
          canceled: false,
          path: OUTPUT_DIR + '\\' + safe + '.' + ext,
          imagesDir: options.format === 'markdown' ? OUTPUT_DIR + '\\' + safe + '-images' : '',
        };
      },
    },
    files: {
      status: async () => fileStatus(),
      pickFolders: async () => ({ canceled: true, folders: [] }),
      setFolders: async (nextFolders) => {
        fileFolders = Array.isArray(nextFolders) ? nextFolders.slice() : [];
        fileBuiltAt = '';
        return fileStatus();
      },
      rebuild: async () => {
        if (fileFolders.length === 0) throw plainError('No folder is picked. Choose a folder to search first.');
        fileBuiltAt = new Date().toISOString();
        return fileStatus();
      },
      search: async (options) => {
        if (!String(options && options.query || '').trim()) throw plainError('Write a word or a name to search for first.');
        if (fileFolders.length === 0) throw plainError('No folder is picked. Open Files and choose a folder to search.');
        if (!fileBuiltAt) throw plainError('The file index is empty. Open Files and press Re-index to build it.');
        const scope = options.scope || 'all';
        const results = SEARCH_SAMPLES.filter((item) => (scope === 'name' ? item.matchedIn !== 'content' : scope === 'content' ? item.matchedIn !== 'name' : true)).map((item) => Object.assign({}, item, { score: 10 }));
        const status = fileStatus();
        return { query: String(options.query), total: results.length, results, folders: status.folders, builtAt: status.builtAt, stale: status.stale };
      },
      open: async (filePath) => ({ path: filePath }),
      showInFolder: async (filePath) => ({ path: filePath }),
    },
    passwords: {
      status: async () => passwordStatus(),
      setup: async (password) => {
        if (passwordState.exists) throw plainError('A password vault already exists. Unlock it with the master password.');
        if (String(password || '').length < 8) throw plainError('Use at least 8 characters for the master password.');
        passwordState.exists = true;
        passwordState.unlocked = true;
        passwordState.master = String(password);
        passwordState.entries = PASSWORD_SAMPLES.map((item) => Object.assign({}, item));
        return passwordStatus();
      },
      unlock: async (password) => {
        if (!passwordState.exists) throw plainError('No password vault exists yet. Create one first.');
        if (!String(password || '')) throw plainError('Write the master password first.');
        passwordState.unlocked = true;
        passwordState.master = String(password);
        return passwordStatus();
      },
      lock: async () => {
        passwordState.unlocked = false;
        return passwordStatus();
      },
      list: async () => {
        if (!passwordState.unlocked) throw plainError('The password vault is locked. Enter the master password to open it.');
        return passwordState.entries.map(passwordSummary).sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
      },
      listCategories: async () => {
        if (!passwordState.unlocked) throw plainError('The password vault is locked. Enter the master password to open it.');
        return passwordState.categories.slice();
      },
      addCategory: async (options) => {
        if (!passwordState.unlocked) throw plainError('The password vault is locked. Enter the master password to open it.');
        const name = passwordCategoryName(options && options.name);
        if (passwordState.categories.some((item) => item.toLowerCase() === name.toLowerCase())) {
          throw plainError('The category "' + name + '" already exists.');
        }
        passwordState.categories = passwordState.categories.concat([name]);
        return passwordState.categories.slice();
      },
      renameCategory: async (options) => {
        if (!passwordState.unlocked) throw plainError('The password vault is locked. Enter the master password to open it.');
        const from = String((options && options.from) || '').trim();
        const to = passwordCategoryName(options && options.to);
        const index = passwordState.categories.indexOf(from);
        if (index < 0) throw plainError('That category could not be found. It may have been deleted.');
        if (passwordState.categories.some((item, i) => i !== index && item.toLowerCase() === to.toLowerCase())) {
          throw plainError('The category "' + to + '" already exists.');
        }
        if (from === to) return passwordState.categories.slice();
        passwordState.categories = passwordState.categories.map((item, i) => (i === index ? to : item));
        passwordState.entries = passwordState.entries.map((entry) => (entry.category === from ? Object.assign({}, entry, { category: to }) : entry));
        return passwordState.categories.slice();
      },
      deleteCategory: async (name) => {
        if (!passwordState.unlocked) throw plainError('The password vault is locked. Enter the master password to open it.');
        const target = String(name || '').trim();
        if (!passwordState.categories.includes(target)) throw plainError('That category could not be found. It may have been deleted.');
        passwordState.categories = passwordState.categories.filter((item) => item !== target);
        passwordState.entries = passwordState.entries.map((entry) => (entry.category === target ? Object.assign({}, entry, { category: '' }) : entry));
        return passwordState.categories.slice();
      },
      setCategory: async (options) => {
        if (!passwordState.unlocked) throw plainError('The password vault is locked. Enter the master password to open it.');
        const category = String((options && options.category) || '').trim();
        if (category && !passwordState.categories.includes(category)) throw plainError('That category no longer exists. Choose another category.');
        const found = passwordState.entries.find((item) => item.id === (options && options.id));
        if (!found) throw plainError('That password entry was not found. It may have been deleted.');
        found.category = category;
        return Object.assign({}, found);
      },
      open: async (id) => {
        if (!passwordState.unlocked) throw plainError('The password vault is locked. Enter the master password to open it.');
        const found = passwordState.entries.find((item) => item.id === id);
        if (!found) throw plainError('That password entry was not found. It may have been deleted.');
        return Object.assign({}, found);
      },
      add: async (entry) => {
        if (!passwordState.unlocked) throw plainError('The password vault is locked. Enter the master password to open it.');
        const fields = passwordFields(entry);
        if (fields.category && !passwordState.categories.includes(fields.category)) throw plainError('That category no longer exists. Choose another category.');
        const item = Object.assign({ id: 'p-' + Date.now().toString(16) }, fields);
        passwordState.entries.push(item);
        return Object.assign({}, item);
      },
      update: async (id, entry) => {
        if (!passwordState.unlocked) throw plainError('The password vault is locked. Enter the master password to open it.');
        const found = passwordState.entries.find((item) => item.id === id);
        if (!found) throw plainError('That password entry was not found. It may have been deleted.');
        const fields = passwordFields(entry);
        if (fields.category && !passwordState.categories.includes(fields.category) && fields.category !== found.category) throw plainError('That category no longer exists. Choose another category.');
        Object.assign(found, fields);
        return Object.assign({}, found);
      },
      remove: async (id) => {
        if (!passwordState.unlocked) throw plainError('The password vault is locked. Enter the master password to open it.');
        const before = passwordState.entries.length;
        passwordState.entries = passwordState.entries.filter((item) => item.id !== id);
        if (passwordState.entries.length === before) throw plainError('That password entry was not found. It may have been deleted.');
        return { id };
      },
      copy: async (id, field) => {
        if (!passwordState.unlocked) throw plainError('The password vault is locked. Enter the master password to open it.');
        const found = passwordState.entries.find((item) => item.id === id);
        if (!found) throw plainError('That password entry was not found. It may have been deleted.');
        return { field: field === 'username' ? 'username' : 'password' };
      },
      generate: async () => {
        let out = '';
        for (let i = 0; i < 16; i += 1) out += PASSWORD_CHARS[Math.floor(Math.random() * PASSWORD_CHARS.length)];
        return { password: out };
      },
      changeMaster: async (currentPassword, newPassword) => {
        if (!passwordState.unlocked) throw plainError('The password vault is locked. Enter the master password to open it.');
        if (!currentPassword || currentPassword !== passwordState.master) throw plainError('The current master password is not correct.');
        if (String(newPassword || '').length < 8) throw plainError('Use at least 8 characters for the new master password.');
        if (newPassword === currentPassword) throw plainError('The new master password must be different from the current one.');
        passwordState.master = newPassword;
        return passwordStatus();
      },
      backup: async () => ({ canceled: false, path: OUTPUT_DIR + '\\Passwords-backup.json' }),
      restore: async () => {
        passwordState.exists = true;
        passwordState.unlocked = false;
        passwordState.entries = PASSWORD_SAMPLES.map((item) => Object.assign({}, item));
        passwordState.categories = ['Work', 'Personal'];
        return { canceled: false, path: DATA_DIR + '\\Passwords\\vault.json' };
      },
    },
    office: {
      pickFile: async () => ({ canceled: false, path: DOCS + '\\Budget 2026.xlsx' }),
      open: async (filePath) => officeOpen(filePath),
      edit: async (options) => {
        const current = officeCurrent || officeOpen(DOCS + '\\Budget 2026.xlsx');
        const kind = current.kind;
        const sample = officeFile(kind, true);
        const ext = '.' + kind;
        const base = current.name.replace(/\.[^.]+$/, '');
        const replace = options && options.replaceOriginal === true && options.confirmed === true;
        const name = replace ? current.name : base + '-edited' + ext;
        const targetPath = replace ? current.path : OUTPUT_DIR + '\\' + name;
        officeCurrent = { path: targetPath, name, kind, size: 25000, preview: sample.preview };
        const summary = kind === 'xlsx' ? 'Changed the hotel cost to 3500 and added a row for Taxi.' : kind === 'docx' ? 'Updated the first paragraph and added one line at the end.' : 'Added a new slide about the budget.';
        return {
          path: targetPath,
          kind,
          name,
          size: 25000,
          replacedOriginal: replace,
          summary,
          planSummary: summary,
          applied: [{ kind: 'change' }],
          warnings: [],
          preview: sample.preview,
          originalPath: replace ? targetPath : current.path,
        };
      },
      create: async (options) => {
        const kind = ['docx', 'xlsx', 'pptx'].includes(options && options.type) ? options.type : 'docx';
        const sample = officeFile(kind, false);
        const base = String((options && options.title) || 'New ' + kind).replace(/[\\/:*?"<>|]+/g, '-');
        const name = base + '.' + kind;
        const targetPath = OUTPUT_DIR + '\\' + name;
        officeCurrent = { path: targetPath, name, kind, size: 20000, preview: sample.preview };
        return { path: targetPath, kind, name, size: 20000, created: true, applied: [{ kind: 'create', format: kind }], warnings: [], preview: sample.preview };
      },
    },
    app: {
      openOutputFolder: async () => ({ path: OUTPUT_DIR }),
      openExternal: async (url) => ({ url }),
      updateCheck: async () => ({
        currentVersion: '1.6.5',
        latestVersion: '1.6.5',
        available: false,
        tag: 'v1.6.5',
        releaseUrl: 'https://github.com/robsiefken/automata/releases/tag/v1.6.5',
        notes: '',
        publishedAt: '',
        asset: null,
        supported: false,
        reason: 'Updates are available only in the built Automata app.',
      }),
      updateInstall: async () => {
        throw plainError('The preview cannot install updates. Use the Windows app.');
      },
    },
  };

  // Preview only: a small stand-in for the Windows voice, so guide narration can
  // be seen in the browser. It "reads" a text for a short time, then reports that
  // it finished (or stops when the narration is stopped). It makes no sound.
  try {
    const pending = [];
    const fake = {
      speaking: false,
      getVoices: () => [{ voiceURI: 'preview-voice', name: 'Preview voice', lang: 'en-US', default: true }],
      addEventListener: () => {},
      cancel() {
        for (const item of pending.splice(0)) clearTimeout(item.timer);
        fake.speaking = false;
      },
      speak(utterance) {
        const words = String(utterance.text || '').split(/\s+/).filter(Boolean).length;
        const ms = Math.max(700, words * 70);
        const item = {};
        item.timer = setTimeout(() => {
          const index = pending.indexOf(item);
          if (index >= 0) pending.splice(index, 1);
          if (typeof utterance.onend === 'function') utterance.onend();
        }, ms);
        pending.push(item);
      },
    };
    const FakeUtterance = class {
      constructor(text) {
        this.text = text;
        this.voice = null;
        this.lang = '';
        this.rate = 1;
        this.onstart = null;
        this.onend = null;
        this.onerror = null;
      }
    };
    Object.defineProperty(window, 'speechSynthesis', { value: fake, configurable: true });
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { value: FakeUtterance, configurable: true });
  } catch {
    // Keep the browser voice when the page does not allow the stand-in.
  }
})();
