// Office: open Word, Excel and PowerPoint files, see a preview, edit them with
// a plain instruction, and create new files. Edits are saved as a new file in
// the output folder unless Rob ticks "Replace the original file" and says yes.

import { el, clear, sectionHead, setStatus, errorMessage } from '../ui.js';

const KIND_LABELS = { docx: 'Word document', xlsx: 'Excel workbook', pptx: 'PowerPoint presentation' };
const CREATE_TYPES = [
  { value: 'docx', label: 'Word document (.docx)' },
  { value: 'xlsx', label: 'Excel spreadsheet (.xlsx)' },
  { value: 'pptx', label: 'PowerPoint presentation (.pptx)' },
];

// State kept while the app is open.
let file = null; // { path, name, kind, size, preview }
let instruction = '';
let replaceOriginal = false;
let createType = 'docx';
let createTitle = '';
let createPrompt = '';
let resultInfo = null; // { kind, path, name, kindLabel, summary, warnings, replacedOriginal, count }
let view = { message: '', type: '' };
let busy = false;
let currentRoot = null;

function formatSize(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(0)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function setMessage(message, type = 'info') {
  view = { message, type };
  if (currentRoot) render();
}

async function reloadFile() {
  if (!file) return;
  try {
    file = await window.desk.office.open(file.path);
  } catch (err) {
    file = null;
    view = { message: errorMessage(err), type: 'error' };
  }
}

async function onPickFile() {
  if (busy) return;
  try {
    const picked = await window.desk.office.pickFile();
    if (picked.canceled) return;
    busy = true;
    view = { message: 'Opening the file...', type: 'info' };
    render();
    try {
      file = await window.desk.office.open(picked.path);
      resultInfo = null;
      view = { message: '', type: '' };
      instruction = '';
      replaceOriginal = false;
    } catch (err) {
      view = { message: errorMessage(err), type: 'error' };
    } finally {
      busy = false;
      render();
    }
  } catch (err) {
    setMessage(errorMessage(err), 'error');
  }
}

async function onApplyEdit() {
  if (busy || !file) return;
  if (!instruction.trim()) {
    setMessage('Write an instruction for the edit first, for example "add a totals row" or "make the headings bold".', 'error');
    return;
  }
  let confirmed = false;
  const replace = replaceOriginal === true;
  if (replace) {
    const yes = window.confirm(
      `Replace the original file "${file.name}"?\n\nThe old content is lost. If you are not sure, press Cancel. The edit will then be saved as a new file instead.`
    );
    if (!yes) return;
    confirmed = true;
  }
  busy = true;
  view = { message: 'The AI is planning the edit...', type: 'info' };
  render();
  try {
    const res = await window.desk.office.edit({
      filePath: file.path,
      instruction: instruction.trim(),
      replaceOriginal: replace,
      confirmed,
    });
    file = { path: res.path, name: res.name, kind: res.kind, size: res.size || 0, preview: res.preview };
    resultInfo = {
      kind: 'edit',
      path: res.path,
      name: res.name,
      kindLabel: KIND_LABELS[res.kind] || res.kind,
      summary: res.summary || res.planSummary || '',
      warnings: Array.isArray(res.warnings) ? res.warnings : [],
      replacedOriginal: res.replacedOriginal === true,
      count: Array.isArray(res.applied) ? res.applied.length : 0,
      originalPath: res.originalPath || '',
    };
    instruction = '';
    replaceOriginal = false;
    view = {
      message: res.replacedOriginal
        ? `The original file was replaced: ${res.path}`
        : `Saved as a new file: ${res.path}`,
      type: 'ok',
    };
  } catch (err) {
    view = { message: errorMessage(err), type: 'error' };
  } finally {
    busy = false;
    render();
  }
}

async function onCreate() {
  if (busy) return;
  if (!createPrompt.trim()) {
    setMessage('Describe what the new file should contain first.', 'error');
    return;
  }
  busy = true;
  view = { message: 'The AI is writing the content...', type: 'info' };
  render();
  try {
    const res = await window.desk.office.create({
      type: createType,
      title: createTitle.trim(),
      prompt: createPrompt.trim(),
    });
    file = { path: res.path, name: res.name, kind: res.kind, size: res.size || 0, preview: res.preview };
    resultInfo = {
      kind: 'create',
      path: res.path,
      name: res.name,
      kindLabel: KIND_LABELS[res.kind] || res.kind,
      summary: '',
      warnings: [],
      replacedOriginal: false,
      count: 0,
    };
    createPrompt = '';
    createTitle = '';
    instruction = '';
    replaceOriginal = false;
    view = { message: `Created a new ${KIND_LABELS[res.kind] || 'file'} in the output folder: ${res.path}`, type: 'ok' };
  } catch (err) {
    view = { message: errorMessage(err), type: 'error' };
  } finally {
    busy = false;
    render();
  }
}

async function onOpenFile(filePath) {
  try {
    await window.desk.files.open(filePath);
    setMessage('Opened the file in its app.', 'ok');
  } catch (err) {
    setMessage(errorMessage(err), 'error');
  }
}

async function onShowInFolder(filePath) {
  try {
    await window.desk.files.showInFolder(filePath);
  } catch (err) {
    setMessage(errorMessage(err), 'error');
  }
}

// ---------- Previews ----------

function renderTable(rows) {
  const table = el('table', { class: 'preview-table' });
  const body = el('tbody');
  for (const row of rows) {
    const tr = el('tr');
    for (const cell of row) tr.append(el('td', { text: cell === null || cell === undefined ? '' : String(cell) }));
    body.append(tr);
  }
  table.append(body);
  return table;
}

function renderDocxPreview(preview) {
  const box = el('div', { class: 'office-preview' });
  const paragraphs = Array.isArray(preview.paragraphs) ? preview.paragraphs : [];
  const shown = paragraphs.slice(0, 100);
  if (shown.length === 0) {
    box.append(el('p', { class: 'muted', text: 'This document has no text.' }));
  } else {
    const list = el('div', { class: 'docx-paragraphs' });
    for (const p of shown) {
      const text = p.text && p.text.trim() ? p.text : '';
      if (!text) continue;
      list.append(
        el(
          'div',
          { class: `docx-paragraph${p.heading ? ' heading' : ''}${p.inTable ? ' in-table' : ''}` },
          el('span', { class: 'paragraph-index', text: String(p.index), title: 'Paragraph number used for edits' }),
          el('span', { class: 'paragraph-text', text })
        )
      );
    }
    box.append(list);
    if (paragraphs.length > shown.length) {
      box.append(el('p', { class: 'muted small', text: `Showing the first ${shown.length} of ${paragraphs.length} paragraphs.` }));
    }
  }
  const tables = Array.isArray(preview.tables) ? preview.tables : [];
  tables.forEach((rows, index) => {
    box.append(el('div', { class: 'muted small', text: `Table ${index + 1}` }), renderTable(rows));
  });
  return box;
}

function renderXlsxPreview(preview) {
  const box = el('div', { class: 'office-preview' });
  const sheets = Array.isArray(preview.sheets) ? preview.sheets : [];
  if (sheets.length === 0) {
    box.append(el('p', { class: 'muted', text: 'This workbook has no sheets.' }));
    return box;
  }
  for (const sheet of sheets) {
    const wrap = el('div', { class: 'xlsx-sheet' });
    const info = `${sheet.rowCount} ${sheet.rowCount === 1 ? 'row' : 'rows'}, ${sheet.columnCount} ${sheet.columnCount === 1 ? 'column' : 'columns'}`;
    wrap.append(el('h3', { text: sheet.name }), el('div', { class: 'muted small', text: info }));
    const columns = Array.isArray(sheet.columns) ? sheet.columns : [];
    const rows = Array.isArray(sheet.rows) ? sheet.rows : [];
    if (rows.length === 0) {
      wrap.append(el('p', { class: 'muted small', text: 'This sheet is empty.' }));
    } else {
      const table = el('table', { class: 'preview-table' });
      if (columns.length > 0) {
        const head = el('tr');
        for (const letter of columns) head.append(el('th', { text: letter }));
        table.append(el('thead', {}, head));
      }
      const body = el('tbody');
      for (const row of rows) {
        const tr = el('tr');
        for (const cell of row) tr.append(el('td', { text: cell === null || cell === undefined ? '' : String(cell) }));
        body.append(tr);
      }
      table.append(body);
      wrap.append(table);
      if (sheet.rowCount > rows.length || sheet.columnCount > columns.length) {
        wrap.append(el('p', { class: 'muted small', text: `Showing the first ${Math.min(rows.length, 20)} rows and ${Math.min(columns.length, 12)} columns.` }));
      }
    }
    box.append(wrap);
  }
  const formulas = Array.isArray(preview.formulas) ? preview.formulas : [];
  if (formulas.length > 0) {
    const list = el('div', { class: 'formula-list' });
    for (const item of formulas.slice(0, 40)) {
      list.append(el('div', { class: 'mono-path small', text: `${item.sheet}!${item.cell} ${item.formula}` }));
    }
    box.append(el('div', { class: 'muted small', text: 'Formulas in the workbook (kept as formulas when you edit other cells):' }), list);
  }
  return box;
}

function renderPptxPreview(preview) {
  const box = el('div', { class: 'office-preview' });
  const slides = Array.isArray(preview.slides) ? preview.slides : [];
  if (slides.length === 0) {
    box.append(el('p', { class: 'muted', text: 'This presentation has no slides.' }));
    return box;
  }
  for (const slide of slides) {
    const card = el('div', { class: 'slide-preview' });
    card.append(el('div', { class: 'slide-head' }, el('span', { class: 'badge', text: `Slide ${slide.number}` }), el('span', { class: 'slide-title', text: slide.title || '(no title text)' })));
    const lines = (slide.texts || []).slice(1);
    if (lines.length > 0) {
      const list = el('ul', { class: 'slide-lines' });
      for (const line of lines) list.append(el('li', { text: line }));
      card.append(list);
    }
    if (slide.notes) card.append(el('div', { class: 'muted small slide-notes', text: `Speaker notes: ${slide.notes}` }));
    box.append(card);
  }
  return box;
}

function renderPreview(preview) {
  if (!file) return null;
  if (file.kind === 'docx') return renderDocxPreview(preview);
  if (file.kind === 'xlsx') return renderXlsxPreview(preview);
  return renderPptxPreview(preview);
}

// ---------- Page ----------

function renderResult() {
  if (!resultInfo) return null;
  const lines = [];
  if (resultInfo.kind === 'edit') {
    if (resultInfo.summary) lines.push(resultInfo.summary);
    lines.push(`${resultInfo.count} ${resultInfo.count === 1 ? 'change' : 'changes'} applied.`);
    if (resultInfo.replacedOriginal) lines.push('The original file was replaced.');
    else lines.push(`Saved as a new file: ${resultInfo.path}`);
  } else {
    lines.push(`New ${resultInfo.kindLabel}: ${resultInfo.path}`);
  }
  const panel = el('div', { class: 'panel result-panel' });
  panel.append(el('h2', { text: resultInfo.kind === 'edit' ? 'Edit result' : 'New file' }));
  for (const line of lines) panel.append(el('p', { text: line }));
  if (resultInfo.warnings && resultInfo.warnings.length > 0) {
    panel.append(el('p', { class: 'muted small', text: `Notes: ${resultInfo.warnings.join(' ')}` }));
  }
  panel.append(
    el(
      'div',
      { class: 'row' },
      el('button', { class: 'btn small primary', type: 'button', text: 'Open file', onclick: () => onOpenFile(resultInfo.path) }),
      el('button', { class: 'btn small', type: 'button', text: 'Show folder', onclick: () => onShowInFolder(resultInfo.path) })
    )
  );
  return panel;
}

function render() {
  if (!currentRoot) return;
  const root = currentRoot;
  clear(root);

  const statusLine = el('div', { class: 'status' });
  if (view.message) setStatus(statusLine, view.message, view.type);

  const pickBtn = el('button', { class: 'btn primary', type: 'button', text: file ? 'Open another file...' : 'Open file...', disabled: busy, onclick: () => onPickFile() });
  const outputBtn = el('button', {
    class: 'btn',
    type: 'button',
    text: 'Open output folder',
    onclick: async () => {
      try {
        await window.desk.app.openOutputFolder();
      } catch (err) {
        setMessage(errorMessage(err), 'error');
      }
    },
  });
  const scroll = el('div', { class: 'scroll stack' });

  root.append(
    sectionHead(
      'Office',
      'Open a Word, Excel or PowerPoint file to see its content. Type an instruction and let the AI edit it. You can also create a new file from a description. Edits are saved as a new file by default.',
      [el('div', { class: 'head-tools' }, pickBtn, outputBtn)]
    ),
    statusLine,
    scroll
  );

  // 1. Open file and preview
  const openPanel = el('div', { class: 'panel' });
  if (!file) {
    openPanel.append(
      el('h2', { text: '1. Open a file' }),
      el('p', {
        class: 'muted small',
        text: 'Pick a Word (.docx), Excel (.xlsx) or PowerPoint (.pptx) file. Automata shows paragraphs and tables, sheets with cell values and formulas, or the slide text and speaker notes. The file is read only; nothing changes until you ask for an edit.',
      })
    );
  } else {
    openPanel.append(
      el(
        'div',
        { class: 'office-file-head' },
        el('div', { class: 'grow-item' }, el('h2', { text: file.name }), el('div', { class: 'muted small', text: `${KIND_LABELS[file.kind] || file.kind} · ${formatSize(file.size)}` }), el('div', { class: 'mono-path small', text: file.path }))
      ),
      renderPreview(file.preview)
    );
  }
  scroll.append(openPanel);

  // 2. Edit
  if (file) {
    const editText = el('textarea', {
      class: 'text-area',
      rows: 2,
      placeholder: 'For example: "add a totals row", "make the headings bold", "add a slide about the budget", "change the date to 1 June".',
      'aria-label': 'Instruction for the edit',
      oninput: (event) => {
        instruction = event.target.value;
      },
    });
    editText.value = instruction;
    const replaceBox = el('input', {
      type: 'checkbox',
      'aria-label': 'Replace the original file',
      onchange: (event) => {
        replaceOriginal = event.target.checked;
      },
    });
    replaceBox.checked = replaceOriginal === true;
    const applyBtn = el('button', { class: 'btn primary', type: 'button', text: busy ? 'Working...' : 'Apply edit', disabled: busy, onclick: () => onApplyEdit() });
    const ext = file.kind;
    scroll.append(
      el(
        'div',
        { class: 'panel' },
        el('h2', { text: '2. Edit the file' }),
        el('div', { class: 'field' }, el('label', { text: 'What should change?' }), editText),
        el('label', { class: 'check-row' }, replaceBox, el('span', { text: 'Replace the original file instead of saving a copy' })),
        el('p', {
          class: 'muted small',
          text: `By default the result is a NEW file in the output folder (for example "${file.name.replace(/\.[^.]+$/, '')}-edited.${ext}"). If you tick the box, the app asks you to confirm before the original is replaced. The AI only receives the content shown above.`,
        }),
        el('div', { class: 'row' }, applyBtn, el('span', { class: 'muted small', text: 'The original file is never changed without your yes.' }))
      )
    );
  }

  const resultPanel = renderResult();
  if (resultPanel) scroll.append(resultPanel);

  // 3. Create a new file
  const typeSelect = el('select', { 'aria-label': 'File type' });
  for (const option of CREATE_TYPES) typeSelect.append(el('option', { value: option.value, text: option.label }));
  typeSelect.value = createType;
  typeSelect.addEventListener('change', () => {
    createType = typeSelect.value;
  });
  const titleInput = el('input', {
    type: 'text',
    value: createTitle,
    placeholder: 'File name (optional), for example "Travel budget"',
    'aria-label': 'File name',
    maxLength: 80,
    oninput: (event) => {
      createTitle = event.target.value;
    },
  });
  const promptArea = el('textarea', {
    class: 'text-area',
    rows: 3,
    placeholder: 'Describe what the file should contain. For example: "A table with costs for the trip: train 900, hotel 3300, food 450, with a total formula." or "A memo to the team about the new travel rules, three short paragraphs."',
    'aria-label': 'Description of the new file',
    oninput: (event) => {
      createPrompt = event.target.value;
    },
  });
  promptArea.value = createPrompt;
  const createBtn = el('button', { class: 'btn primary', type: 'button', text: busy ? 'Working...' : 'Create file', disabled: busy, onclick: () => onCreate() });
  scroll.append(
    el(
      'div',
      { class: 'panel' },
      el('h2', { text: '3. Create a new file' }),
      el('div', { class: 'field-row' }, el('div', { class: 'field' }, el('label', { text: 'File type' }), typeSelect), el('div', { class: 'field' }, el('label', { text: 'File name' }), titleInput)),
      el('div', { class: 'field' }, el('label', { text: 'What should the file contain?' }), promptArea),
      el('div', { class: 'row' }, createBtn, el('span', { class: 'muted small', text: 'The new file is saved in the output folder. Nothing existing is changed.' }))
    )
  );
}

function mount(root) {
  currentRoot = root;
  render();
  return () => {
    currentRoot = null;
  };
}

export const officeSection = {
  id: 'office',
  title: 'Office',
  icon: '📊',
  mount,
};
