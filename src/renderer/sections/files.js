// Files: pick folders to search (default: Documents), build a local index of
// file names and text (.txt, .md, .csv, .docx), and find files by name or by
// words in the content. The index lives in AutomataData/index.

import { el, clear, sectionHead, setStatus, errorMessage } from '../ui.js';

// State kept while the app is open, so the last search is still there when Rob comes back.
let status = null; // { folders, fileCount, textCount, builtAt, stale, ageMs, building }
let query = '';
let scope = 'all';
let results = null; // { query, total, results, stale }
let view = { message: '', type: '' };
let busy = false;
let currentRoot = null;

function formatSize(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(0)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return date.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return date.toISOString().slice(0, 16).replace('T', ' ');
  }
}

function formatAge(ms) {
  const days = Math.floor((Number(ms) || 0) / (24 * 3600 * 1000));
  if (days <= 0) return 'today';
  if (days === 1) return '1 day ago';
  return `${days} days ago`;
}

function setMessage(message, type = 'info') {
  view = { message, type };
  if (currentRoot) render();
}

async function reloadStatus() {
  try {
    status = await window.desk.files.status();
  } catch (err) {
    setMessage(errorMessage(err), 'error');
  }
  if (currentRoot) render();
}

async function onAddFolders() {
  if (busy) return;
  try {
    const picked = await window.desk.files.pickFolders(status ? status.folders : []);
    if (picked.canceled || picked.folders.length === 0) return;
    const existing = status ? status.folders : [];
    const merged = [...existing];
    for (const folder of picked.folders) {
      if (!merged.some((item) => item.toLowerCase() === folder.toLowerCase())) merged.push(folder);
    }
    status = await window.desk.files.setFolders(merged);
    results = null;
    render();
    // A new folder list clears the old index, so build it again right away.
    await onRebuild();
  } catch (err) {
    setMessage(errorMessage(err), 'error');
  }
}

async function onRemoveFolder(folder) {
  if (busy) return;
  try {
    const remaining = (status ? status.folders : []).filter((item) => item !== folder);
    status = await window.desk.files.setFolders(remaining);
    results = null;
    setMessage(remaining.length > 0 ? 'Folder removed. Press Re-index to build the index again for the remaining folders.' : 'No folder is picked. Press "Add folders..." and choose a folder to search.', 'info');
  } catch (err) {
    setMessage(errorMessage(err), 'error');
  }
}

async function onRebuild() {
  if (busy) return;
  if (!status || status.folders.length === 0) {
    setMessage('No folder is picked. Press "Add folders..." and choose a folder to search first.', 'error');
    return;
  }
  busy = true;
  setMessage('Indexing the folders... This can take a moment for large folders.', 'info');
  render();
  try {
    status = await window.desk.files.rebuild();
    results = null;
    const texts = status.textCount > 0 ? ` (${status.textCount} with searchable text)` : '';
    setMessage(`Index ready: ${status.fileCount} ${status.fileCount === 1 ? 'file' : 'files'}${texts}.`, 'ok');
  } catch (err) {
    try {
      status = await window.desk.files.status();
    } catch {
      // Keep the old status.
    }
    setMessage(errorMessage(err), 'error');
  } finally {
    busy = false;
    render();
  }
}

async function onSearch() {
  if (busy) return;
  if (!query.trim()) {
    setMessage('Write a word or a name to search for first.', 'error');
    return;
  }
  busy = true;
  view = { message: 'Searching...', type: 'info' };
  render();
  try {
    results = await window.desk.files.search({ query, scope });
    view = { message: '', type: '' };
  } catch (err) {
    results = null;
    view = { message: errorMessage(err), type: 'error' };
  } finally {
    busy = false;
    render();
  }
}

async function onOpen(filePath) {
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

function renderIndexInfo() {
  const box = el('div', { class: 'index-info' });
  if (!status) {
    box.append(el('span', { class: 'muted', text: 'Reading the index...' }));
    return box;
  }
  if (status.folders.length === 0) {
    box.append(el('span', { class: 'badge warn', text: 'No folder picked' }));
    return box;
  }
  if (status.fileCount === 0) {
    box.append(el('span', { class: 'badge warn', text: 'Index empty' }), el('span', { class: 'muted small', text: ' Press "Re-index" to build the index for the folders above.' }));
    return box;
  }
  const texts = status.textCount > 0 ? `, ${status.textCount} with searchable text` : '';
  box.append(
    el('span', {
      text: `${status.fileCount} ${status.fileCount === 1 ? 'file' : 'files'} indexed${texts} · Last indexed: ${formatDate(status.builtAt)}`,
    })
  );
  if (status.stale) {
    box.append(
      el('div', { class: 'index-old' }, el('span', { class: 'badge warn', text: 'Index is old' }), el('span', { class: 'muted small', text: ` The index is from ${formatAge(status.ageMs)}. Press "Re-index" to see new and changed files.` }))
    );
  }
  return box;
}

function renderResults(scroll) {
  if (!results) return;
  const panel = el('div', { class: 'panel' });
  if (results.results.length === 0) {
    panel.append(el('h2', { text: `No files found for "${results.query}"` }), el('p', { class: 'muted small', text: 'Try other words, or press "Re-index" if the file was added recently.' }));
    scroll.append(panel);
    return;
  }
  panel.append(el('h2', { text: `${results.total} ${results.total === 1 ? 'result' : 'results'} for "${results.query}"` }));
  if (results.stale) {
    panel.append(el('p', { class: 'muted small', text: 'Note: the index is old. Press "Re-index" to search new and changed files.' }));
  }
  const listBox = el('div', { class: 'file-results' });
  for (const item of results.results) {
    const row = el(
      'div',
      { class: 'file-result' },
      el(
        'div',
        { class: 'file-result-head' },
        el('span', { class: 'file-icon', text: item.ext === 'docx' ? '📝' : item.ext === 'csv' ? '📊' : item.ext === 'png' || item.ext === 'jpg' || item.ext === 'jpeg' ? '🖼' : '📄' }),
        el('span', { class: 'file-name', text: item.name }),
        el('span', { class: 'badge', text: item.matchedIn === 'content' ? 'In the text' : item.matchedIn === 'name' ? 'In the name' : 'Name and text' })
      ),
      el('div', { class: 'muted small file-meta', text: `${item.ext ? `.${item.ext}` : 'file'} · ${formatSize(item.size)} · Changed ${formatDate(item.modified)}` }),
      el('div', { class: 'mono-path file-path', text: item.path }),
      item.snippet ? el('div', { class: 'file-snippet', text: item.snippet }) : null,
      el(
        'div',
        { class: 'row' },
        el('button', { class: 'btn small', type: 'button', text: 'Open file', onclick: () => onOpen(item.path) }),
        el('button', { class: 'btn small', type: 'button', text: 'Show folder', onclick: () => onShowInFolder(item.path) })
      )
    );
    listBox.append(row);
  }
  panel.append(listBox);
  scroll.append(panel);
}

function render() {
  if (!currentRoot) return;
  const root = currentRoot;
  clear(root);

  const statusLine = el('div', { class: 'status' });
  if (view.message) setStatus(statusLine, view.message, view.type);
  const addBtn = el('button', { class: 'btn primary', type: 'button', text: 'Add folders...', disabled: busy, onclick: () => onAddFolders() });
  const reindexBtn = el('button', { class: 'btn', type: 'button', text: busy ? 'Working...' : 'Re-index', disabled: busy || !status || status.folders.length === 0, onclick: () => onRebuild() });
  const scroll = el('div', { class: 'scroll stack' });

  root.append(
    sectionHead('Files', 'Find files on this computer by name or by words inside them. Pick the folders to search; Automata never scans the whole disk. The assistant in Ask can use the same index when you ask it to find a file.', [
      el('div', { class: 'head-tools' }, addBtn, reindexBtn),
    ]),
    statusLine,
    scroll
  );

  // Folders and index status
  const foldersBox = el('div', { class: 'folder-chips' });
  if (status && status.folders.length > 0) {
    for (const folder of status.folders) {
      foldersBox.append(
        el(
          'span',
          { class: 'folder-chip', title: folder },
          el('span', { class: 'folder-path', text: folder }),
          el('button', { class: 'chip-remove', type: 'button', title: 'Remove this folder', text: '×', disabled: busy, onclick: () => onRemoveFolder(folder) })
        )
      );
    }
  } else if (status) {
    foldersBox.append(el('span', { class: 'muted small', text: 'No folder is picked yet. Press "Add folders..." and choose one or more folders (for example your Documents folder).' }));
  }
  scroll.append(
    el(
      'div',
      { class: 'panel' },
      el('h2', { text: 'Folders to search' }),
      foldersBox,
      renderIndexInfo(),
      el('p', {
        class: 'muted small',
        text: 'Automata stores file names, sizes, dates, types and the text of .txt, .md, .csv and .docx files. Hidden folders, node_modules and files that look binary are skipped. The index is kept in AutomataData\\index\\files-index.json beside the app.',
      })
    )
  );

  // Search
  const searchInput = el('input', {
    type: 'text',
    value: query,
    placeholder: 'Search by file name or words in the text, for example "budget" or "last month"',
    'aria-label': 'Search files',
    oninput: (event) => {
      query = event.target.value;
    },
    onkeydown: (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        onSearch();
      }
    },
  });
  const scopeSelect = el('select', { 'aria-label': 'Where to search' });
  scopeSelect.append(el('option', { value: 'all', text: 'Name and text' }));
  scopeSelect.append(el('option', { value: 'name', text: 'File name only' }));
  scopeSelect.append(el('option', { value: 'content', text: 'File text only' }));
  scopeSelect.value = scope;
  scopeSelect.addEventListener('change', () => {
    scope = scopeSelect.value;
  });
  const searchBtn = el('button', { class: 'btn primary', type: 'button', text: busy ? 'Working...' : 'Search', disabled: busy, onclick: () => onSearch() });
  scroll.append(
    el(
      'div',
      { class: 'panel' },
      el('h2', { text: 'Search' }),
      el('div', { class: 'row' }, el('div', { class: 'grow-item' }, searchInput), scopeSelect, searchBtn),
      el('p', { class: 'muted small', text: 'Write words in quotes to search for an exact phrase, for example "last month".' })
    )
  );

  renderResults(scroll);
}

function mount(root) {
  currentRoot = root;
  render();
  (async () => {
    await reloadStatus();
  })();
  return () => {
    currentRoot = null;
  };
}

export const filesSection = {
  id: 'files',
  title: 'Files',
  icon: '📁',
  mount,
};
