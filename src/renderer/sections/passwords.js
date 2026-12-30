// Passwords: a local password vault. Entries are encrypted with the master
// password and saved in AutomataData/Passwords/vault.json beside the app.
// Nothing is sent to the AI provider or any other computer.

import { el, clear, sectionHead, setStatus, errorMessage } from '../ui.js';
import { createCategoryManager } from '../categories.js';

let currentRoot = null;
let status = null; // { exists, unlocked, vaultPath }
let entries = []; // summaries: { id, title, category, url, username, hasNotes }
let query = '';
let editing = null; // null | { id, title, url, username, password, notes, isNew }
let view = { message: '', type: '' };
let busy = false;
let loading = true;
let showPassword = false;
let changingMaster = false;
let pollTimer = null;

// Password categories are separate from the guide categories.
const categories = createCategoryManager({
  getApi: () => window.desk.passwords,
  heading: 'Password categories',
  description: 'Add categories here. Then use the Category list on a password or in the password editor. If you delete a category, its passwords become Uncategorized. These categories are separate from the guide categories.',
  newInputLabel: 'New password category name',
  capitalPlural: 'Passwords',
  isBusy: () => busy,
  render,
  onRename: (from, to) => {
    for (const item of entries) {
      if (item.category === from) item.category = to;
    }
    if (editing && editing.category === from) editing.category = to;
  },
  onDelete: (name) => {
    for (const item of entries) {
      if (item.category === name) item.category = '';
    }
    if (editing && editing.category === name) editing.category = '';
  },
});

function setMessage(message, type = 'info') {
  view = { message, type };
  if (currentRoot) render();
}

// Update the status line only, so typed master passwords stay in the boxes.
function showStatus(message, type = 'info') {
  view = { message, type };
  const line = currentRoot ? currentRoot.querySelector('.status') : null;
  if (line) setStatus(line, message, type);
}

async function reloadStatus() {
  status = await window.desk.passwords.status();
  if (status.unlocked) {
    const [list, categoryNames] = await Promise.all([
      window.desk.passwords.list(),
      window.desk.passwords.listCategories(),
    ]);
    entries = list;
    categories.list = categoryNames;
  } else {
    entries = [];
    categories.list = [];
  }
}

async function handleFailure(err) {
  if (err && err.code === 'locked') {
    try {
      status = await window.desk.passwords.status();
    } catch {
      // Keep the old status.
    }
    entries = [];
    categories.list = [];
    categories.reset();
    editing = null;
    showPassword = false;
    changingMaster = false;
    query = '';
    view = { message: 'The vault locked. Enter the master password to open it.', type: 'info' };
  } else if (err && err.code === 'vault_exists') {
    try {
      await reloadStatus();
    } catch {
      // Keep the old status.
    }
    editing = null;
    changingMaster = false;
    view = { message: errorMessage(err), type: 'info' };
  } else {
    view = { message: errorMessage(err), type: 'error' };
  }
  busy = false;
  render();
}

async function onSetup() {
  if (busy || !currentRoot) return;
  const password = currentRoot.querySelector('#setup-password')?.value || '';
  const confirm = currentRoot.querySelector('#setup-confirm')?.value || '';
  if (password.length < 8 || !password.trim()) {
    showStatus('Use at least 8 characters for the master password.', 'error');
    return;
  }
  if (password !== confirm) {
    showStatus('The two master passwords do not match.', 'error');
    return;
  }
  busy = true;
  view = { message: 'Creating the encrypted vault...', type: 'info' };
  render();
  try {
    status = await window.desk.passwords.setup(password);
    await reloadStatus();
    categories.reset();
    editing = null;
    query = '';
    busy = false;
    view = { message: 'Your password vault is ready. It is saved in AutomataData\\Passwords\\vault.json.', type: 'ok' };
    render();
  } catch (err) {
    await handleFailure(err);
  }
}

async function onUnlock() {
  if (busy || !currentRoot) return;
  const password = currentRoot.querySelector('#unlock-password')?.value || '';
  if (!password) {
    showStatus('Write the master password first.', 'error');
    return;
  }
  busy = true;
  view = { message: 'Opening the vault...', type: 'info' };
  render();
  try {
    status = await window.desk.passwords.unlock(password);
    const [list, categoryNames] = await Promise.all([
      window.desk.passwords.list(),
      window.desk.passwords.listCategories(),
    ]);
    entries = list;
    categories.list = categoryNames;
    categories.reset();
    editing = null;
    showPassword = false;
    query = '';
    busy = false;
    view = { message: '', type: '' };
    render();
  } catch (err) {
    await handleFailure(err);
  }
}

async function onBackup() {
  if (busy) return;
  busy = true;
  render();
  try {
    const res = await window.desk.passwords.backup();
    busy = false;
    if (!res.canceled) view = { message: `Backup saved: ${res.path}`, type: 'ok' };
    render();
  } catch (err) {
    await handleFailure(err);
  }
}

async function onRestore() {
  if (busy) return;
  busy = true;
  render();
  try {
    const res = await window.desk.passwords.restore();
    if (res.canceled) {
      busy = false;
      render();
      return;
    }
    entries = [];
    categories.list = [];
    categories.reset();
    editing = null;
    showPassword = false;
    changingMaster = false;
    query = '';
    await reloadStatus();
    busy = false;
    view = { message: 'Backup restored. Unlock the vault with the master password for that backup.', type: 'ok' };
    render();
  } catch (err) {
    await handleFailure(err);
  }
}

async function onChangeMaster() {
  if (busy || !currentRoot) return;
  const current = currentRoot.querySelector('#change-current')?.value || '';
  const next = currentRoot.querySelector('#change-new')?.value || '';
  const confirm = currentRoot.querySelector('#change-confirm')?.value || '';
  if (!current) {
    showStatus('Write the current master password first.', 'error');
    return;
  }
  if (next.length < 8 || !next.trim()) {
    showStatus('Use at least 8 characters for the new master password.', 'error');
    return;
  }
  if (next !== confirm) {
    showStatus('The two new master passwords do not match.', 'error');
    return;
  }
  if (next === current) {
    showStatus('The new master password must be different from the current one.', 'error');
    return;
  }
  busy = true;
  view = { message: 'Encrypting the vault with the new master password...', type: 'info' };
  render();
  try {
    await window.desk.passwords.changeMaster(current, next);
    busy = false;
    changingMaster = false;
    view = { message: 'Master password changed. Use the new master password the next time you unlock the vault.', type: 'ok' };
    render();
  } catch (err) {
    await handleFailure(err);
  }
}

async function onLock() {
  if (busy) return;
  try {
    status = await window.desk.passwords.lock();
  } catch (err) {
    await handleFailure(err);
    return;
  }
  entries = [];
  categories.list = [];
  categories.reset();
  editing = null;
  showPassword = false;
  changingMaster = false;
  query = '';
  view = { message: 'The vault is locked.', type: 'info' };
  render();
}

function onNew() {
  editing = { id: '', title: '', category: '', url: '', username: '', password: '', notes: '', isNew: true };
  showPassword = false;
  view = { message: '', type: '' };
  render();
}

async function onEdit(id) {
  if (busy) return;
  try {
    const full = await window.desk.passwords.open(id);
    editing = {
      id: full.id,
      title: full.title || '',
      category: full.category || '',
      url: full.url || '',
      username: full.username || '',
      password: full.password || '',
      notes: full.notes || '',
      isNew: false,
    };
    showPassword = false;
    view = { message: '', type: '' };
    render();
  } catch (err) {
    await handleFailure(err);
  }
}

async function onSaveEntry() {
  if (busy || !editing) return;
  const draft = {
    title: editing.title,
    category: editing.category || '',
    url: editing.url,
    username: editing.username,
    password: editing.password,
    notes: editing.notes,
  };
  const title = draft.title.trim();
  if (!title) {
    setMessage('Write a name for the password entry first.', 'error');
    return;
  }
  if (!draft.password) {
    setMessage('Write or generate a password first.', 'error');
    return;
  }
  const wasNew = editing.isNew === true;
  const id = editing.id;
  busy = true;
  view = { message: 'Saving...', type: 'info' };
  render();
  try {
    if (wasNew) await window.desk.passwords.add(draft);
    else await window.desk.passwords.update(id, draft);
    editing = null;
    showPassword = false;
    query = '';
    await reloadStatus();
    busy = false;
    view = { message: `Saved "${title}".`, type: 'ok' };
    render();
  } catch (err) {
    await handleFailure(err);
  }
}

async function onDelete(entry) {
  if (busy) return;
  const yes = window.confirm(`Delete the password entry "${entry.title}"?\n\nThis cannot be undone.`);
  if (!yes) return;
  busy = true;
  try {
    await window.desk.passwords.remove(entry.id);
    if (editing && editing.id === entry.id) {
      editing = null;
      showPassword = false;
    }
    await reloadStatus();
    busy = false;
    view = { message: `Deleted "${entry.title}".`, type: 'ok' };
    render();
  } catch (err) {
    await handleFailure(err);
  }
}

async function onCopy(entry, field) {
  if (busy) return;
  try {
    await window.desk.passwords.copy(entry.id, field);
    view = {
      message:
        field === 'password'
          ? 'Password copied to the clipboard. It is cleared after 30 seconds.'
          : 'Username copied to the clipboard.',
      type: 'ok',
    };
    render();
  } catch (err) {
    await handleFailure(err);
  }
}

async function onGenerate(passwordInput, toggleBtn) {
  if (!editing) return;
  try {
    const res = await window.desk.passwords.generate();
    editing.password = res.password;
    showPassword = true;
    passwordInput.type = 'text';
    passwordInput.value = res.password;
    if (toggleBtn) toggleBtn.textContent = 'Hide';
  } catch (err) {
    showStatus(errorMessage(err), 'error');
  }
}

// ---------- Page ----------

function changeEntryCategory(item, value, select) {
  return categories.changeItemCategory({
    id: item.id,
    previous: item.category || '',
    value,
    select,
    onSaved: (category) => {
      item.category = category;
      if (editing && editing.id === item.id) editing.category = category;
    },
    notify: (message) => setMessage(message, 'ok'),
    onError: (err) => handleFailure(err),
  });
}

function buildEditor() {
  const isNew = editing.isNew === true;
  const titleInput = el('input', {
    type: 'text',
    value: editing.title,
    placeholder: 'For example "Work email" or "Bank"',
    maxLength: 200,
    autocomplete: 'off',
    spellcheck: false,
    'aria-label': 'Name',
    oninput: (event) => {
      editing.title = event.target.value;
    },
  });
  const urlInput = el('input', {
    type: 'text',
    value: editing.url,
    placeholder: 'https://example.se',
    maxLength: 500,
    autocomplete: 'off',
    spellcheck: false,
    'aria-label': 'Web address',
    oninput: (event) => {
      editing.url = event.target.value;
    },
  });
  const usernameInput = el('input', {
    type: 'text',
    value: editing.username,
    placeholder: 'Username or email',
    maxLength: 500,
    autocomplete: 'off',
    spellcheck: false,
    'aria-label': 'Username or email',
    oninput: (event) => {
      editing.username = event.target.value;
    },
  });
  const passwordInput = el('input', {
    type: showPassword ? 'text' : 'password',
    value: editing.password,
    placeholder: 'Password',
    maxLength: 1000,
    autocomplete: 'new-password',
    spellcheck: false,
    'aria-label': 'Password',
    oninput: (event) => {
      editing.password = event.target.value;
    },
  });
  const toggleBtn = el('button', {
    class: 'btn small',
    type: 'button',
    text: showPassword ? 'Hide' : 'Show',
    title: 'Show or hide the password on the screen',
    onclick: () => {
      showPassword = !showPassword;
      passwordInput.type = showPassword ? 'text' : 'password';
      toggleBtn.textContent = showPassword ? 'Hide' : 'Show';
    },
  });
  const genBtn = el('button', {
    class: 'btn small',
    type: 'button',
    text: 'Generate',
    title: 'Make a new random password of 16 characters',
    onclick: () => onGenerate(passwordInput, toggleBtn),
  });
  const notesArea = el('textarea', {
    class: 'text-area',
    rows: 3,
    placeholder: 'Notes (optional). They are encrypted with the rest of the entry.',
    'aria-label': 'Notes',
    oninput: (event) => {
      editing.notes = event.target.value;
    },
  });
  notesArea.value = editing.notes;

  const saveBtn = el('button', {
    class: 'btn primary',
    type: 'button',
    text: busy ? 'Saving...' : 'Save password',
    disabled: busy,
    onclick: () => onSaveEntry(),
  });
  const cancelBtn = el('button', {
    class: 'btn',
    type: 'button',
    text: 'Cancel',
    disabled: busy,
    onclick: () => {
      editing = null;
      showPassword = false;
      view = { message: '', type: '' };
      render();
    },
  });

  return el(
    'div',
    { class: 'panel password-form' },
    el('h2', { text: isNew ? 'New password' : `Edit: ${editing.title || 'password'}` }),
    el('div', { class: 'field' }, el('label', { text: 'Name' }), titleInput),
    el(
      'div',
      { class: 'field-row' },
      el('div', { class: 'field' }, el('label', { text: 'Web address (optional)' }), urlInput),
      el('div', { class: 'field' }, el('label', { text: 'Username or email (optional)' }), usernameInput)
    ),
    el('div', { class: 'field' }, el('label', { text: 'Password' }), el('div', { class: 'row password-row' }, passwordInput, toggleBtn, genBtn)),
    el(
      'div',
      { class: 'field' },
      el('label', { text: 'Category' }),
      categories.select(editing.category || '', {
        ariaLabel: 'Password category',
        onChange: (value) => {
          editing.category = value;
        },
      })
    ),
    el('div', { class: 'field' }, el('label', { text: 'Notes (optional)' }), notesArea),
    el('div', { class: 'row' }, saveBtn, cancelBtn)
  );
}

function renderEntryList(box) {
  clear(box);
  const text = query.trim();
  const needle = text.toLowerCase();
  const shown = entries.filter((item) => {
    if (needle && ![item.title, item.username, item.url].some((value) => String(value || '').toLowerCase().includes(needle))) return false;
    if (categories.filter === null) return true;
    if (categories.filter === '') return !item.category;
    return item.category === categories.filter;
  });
  if (entries.length === 0) {
    box.append(el('p', { class: 'muted', text: 'No passwords saved yet. Press "New password" to add the first one.' }));
    return;
  }
  if (shown.length === 0) {
    box.append(el('p', { class: 'muted', text: text ? `No entries match "${text}".` : 'No passwords in this category.' }));
    return;
  }
  for (const item of shown) {
    const actions = [];
    if (item.username) {
      actions.push(el('button', { class: 'btn small', type: 'button', text: 'Copy username', onclick: () => onCopy(item, 'username') }));
    }
    actions.push(el('button', { class: 'btn small', type: 'button', text: 'Copy password', onclick: () => onCopy(item, 'password') }));
    actions.push(el('button', { class: 'btn small', type: 'button', text: 'Edit', onclick: () => onEdit(item.id) }));
    actions.push(el('button', { class: 'btn small danger', type: 'button', text: 'Delete', onclick: () => onDelete(item) }));
    const rowCategorySelect = categories.select(item.category || '', {
      ariaLabel: `Category for ${item.title}`,
      onChange: (value, select) => changeEntryCategory(item, value, select),
    });

    box.append(
      el(
        'div',
        { class: 'entry-row' },
        el(
          'div',
          { class: 'entry-head' },
          el('span', { class: 'entry-title', text: item.title }),
          item.hasNotes ? el('span', { class: 'badge', text: 'Notes' }) : null
        ),
        item.username ? el('div', { class: 'muted small', text: item.username }) : null,
        item.url ? el('div', { class: 'mono-path small', text: item.url }) : null,
        el('div', { class: 'row password-category-row' }, el('span', { class: 'muted small', text: 'Category' }), rowCategorySelect),
        el('div', { class: 'row entry-actions' }, ...actions)
      )
    );
  }
}

function buildChangeMaster() {
  const currentInput = el('input', {
    type: 'password',
    id: 'change-current',
    placeholder: 'Current master password',
    autocomplete: 'current-password',
    'aria-label': 'Current master password',
  });
  const newInput = el('input', {
    type: 'password',
    id: 'change-new',
    placeholder: 'At least 8 characters',
    autocomplete: 'new-password',
    'aria-label': 'New master password',
  });
  const confirmInput = el('input', {
    type: 'password',
    id: 'change-confirm',
    placeholder: 'Type the new master password again',
    autocomplete: 'new-password',
    'aria-label': 'New master password again',
    onkeydown: (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        onChangeMaster();
      }
    },
  });
  const changeBtn = el('button', {
    class: 'btn primary',
    type: 'button',
    text: busy ? 'Changing...' : 'Change master password',
    disabled: busy,
    onclick: () => onChangeMaster(),
  });
  const cancelBtn = el('button', {
    class: 'btn',
    type: 'button',
    text: 'Cancel',
    disabled: busy,
    onclick: () => {
      changingMaster = false;
      view = { message: '', type: '' };
      render();
    },
  });
  return el(
    'div',
    { class: 'panel' },
    el('h2', { text: 'Change master password' }),
    el('p', {
      class: 'muted small',
      text: 'The vault file is encrypted again with the new master password. Your saved entries stay the same. Old backup files still need the master password they were made with.',
    }),
    el('div', { class: 'field' }, el('label', { text: 'Current master password' }), currentInput),
    el('div', { class: 'field' }, el('label', { text: 'New master password' }), newInput),
    el('div', { class: 'field' }, el('label', { text: 'New master password again' }), confirmInput),
    el('div', { class: 'row' }, changeBtn, cancelBtn),
    el('p', { class: 'muted small', text: 'If you forget the new master password, the saved passwords cannot be opened again. Keep a copy of the new master password in a safe place.' })
  );
}

function buildList() {
  const searchInput = el('input', {
    type: 'text',
    value: query,
    placeholder: 'Search by name, username or web address',
    'aria-label': 'Search passwords',
    autocomplete: 'off',
    spellcheck: false,
    oninput: (event) => {
      query = event.target.value;
      renderEntryList(listBox);
    },
  });
  const manageBtn = el('button', {
    class: 'btn',
    type: 'button',
    text: categories.open ? 'Hide categories' : 'Manage categories',
    disabled: busy,
    onclick: () => categories.toggle(),
  });
  const newBtn = el('button', { class: 'btn primary', type: 'button', text: '＋ New password', disabled: busy, onclick: () => onNew() });
  const listBox = el('div', { class: 'entry-list' });
  renderEntryList(listBox);
  const panel = el(
    'div',
    { class: 'panel' },
    el('h2', { text: 'Saved passwords' }),
    el('div', { class: 'row' }, el('div', { class: 'grow-item' }, searchInput), manageBtn, newBtn)
  );
  if (categories.open) panel.append(categories.managerPanel());
  if (entries.length > 0) {
    const shownCount = entries.filter((item) => {
      if (categories.filter === null) return true;
      if (categories.filter === '') return !item.category;
      return item.category === categories.filter;
    }).length;
    panel.append(
      el(
        'div',
        { class: 'row password-category-filter' },
        el('label', { text: 'Category' }),
        categories.select(categories.filter, {
          allOption: true,
          ariaLabel: 'Filter passwords by category',
          onChange: (value) => {
            categories.filter = value;
            render();
          },
        }),
        el('span', { class: 'muted small', text: `${shownCount} ${shownCount === 1 ? 'password' : 'passwords'}` })
      )
    );
  }
  panel.append(listBox);
  return panel;
}

function renderSetup(scroll) {
  const passwordInput = el('input', {
    type: 'password',
    id: 'setup-password',
    placeholder: 'At least 8 characters',
    autocomplete: 'new-password',
    'aria-label': 'Master password',
    onkeydown: (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        onSetup();
      }
    },
  });
  const confirmInput = el('input', {
    type: 'password',
    id: 'setup-confirm',
    placeholder: 'Type the master password again',
    autocomplete: 'new-password',
    'aria-label': 'Master password again',
    onkeydown: (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        onSetup();
      }
    },
  });
  const createBtn = el('button', { class: 'btn primary', type: 'button', text: busy ? 'Creating...' : 'Create vault', disabled: busy, onclick: () => onSetup() });
  scroll.append(
    el(
      'div',
      { class: 'panel' },
      el('h2', { text: 'Create your password vault' }),
      el('p', {
        class: 'muted small',
        text: 'Choose a master password. It encrypts all your saved passwords with AES-256-GCM. The master password is never stored. If you forget it, the saved passwords cannot be opened again. Keep a copy of the master password in a safe place.',
      }),
      el('div', { class: 'field' }, el('label', { text: 'Master password' }), passwordInput),
      el('div', { class: 'field' }, el('label', { text: 'Master password again' }), confirmInput),
      el('div', { class: 'row' }, createBtn),
      el('p', { class: 'muted small', text: 'The encrypted vault is saved in AutomataData\\Passwords\\vault.json beside the app. It moves with the USB drive. Nothing is sent over the internet.' })
    )
  );
}

function renderUnlock(scroll) {
  const passwordInput = el('input', {
    type: 'password',
    id: 'unlock-password',
    placeholder: 'Master password',
    autocomplete: 'current-password',
    'aria-label': 'Master password',
    onkeydown: (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        onUnlock();
      }
    },
  });
  const unlockBtn = el('button', { class: 'btn primary', type: 'button', text: busy ? 'Opening...' : 'Unlock', disabled: busy, onclick: () => onUnlock() });
  scroll.append(
    el(
      'div',
      { class: 'panel' },
      el('h2', { text: 'Unlock the vault' }),
      el('p', { class: 'muted small', text: 'Enter your master password to see and use your saved passwords. The vault locks by itself after 5 minutes without use.' }),
      el('div', { class: 'field' }, el('label', { text: 'Master password' }), passwordInput),
      el('div', { class: 'row' }, unlockBtn),
      status && status.vaultPath ? el('div', { class: 'mono-path small', text: `Vault file: ${status.vaultPath}` }) : null
    )
  );
}

function render() {
  if (!currentRoot) return;
  const root = currentRoot;
  clear(root);

  const statusLine = el('div', { class: 'status' });
  if (view.message) setStatus(statusLine, view.message, view.type);
  const backupBtn = el('button', {
    class: 'btn',
    type: 'button',
    text: 'Back up vault...',
    title: 'Save a copy of the encrypted vault file',
    disabled: busy || !status || !status.exists,
    onclick: () => onBackup(),
  });
  const restoreBtn = el('button', {
    class: 'btn',
    type: 'button',
    text: 'Restore from backup...',
    title: 'Replace the vault with a backup file',
    disabled: busy,
    onclick: () => onRestore(),
  });
  const changeBtn = el('button', {
    class: 'btn',
    type: 'button',
    text: 'Change master password...',
    title: 'Encrypt the vault again with a new master password',
    disabled: busy || !status || !status.unlocked,
    onclick: () => {
      changingMaster = true;
      editing = null;
      showPassword = false;
      view = { message: '', type: '' };
      render();
    },
  });
  const lockBtn = el('button', { class: 'btn', type: 'button', text: '🔒 Lock', disabled: busy || !status || !status.unlocked, onclick: () => onLock() });
  const scroll = el('div', { class: 'scroll stack' });

  root.append(
    sectionHead(
      'Passwords',
      'Keep your passwords in an encrypted vault on this computer. The vault is saved beside the app and moves with the USB drive. It never goes to the AI provider.',
      [el('div', { class: 'head-tools' }, backupBtn, restoreBtn, changeBtn, lockBtn)]
    ),
    statusLine,
    scroll
  );

  if (loading || !status) {
    scroll.append(el('div', { class: 'panel' }, el('p', { class: 'muted', text: 'Checking the vault...' })));
    return;
  }

  if (!status.exists) {
    renderSetup(scroll);
    return;
  }

  if (!status.unlocked) {
    renderUnlock(scroll);
    return;
  }

  if (changingMaster) {
    scroll.append(buildChangeMaster());
  } else {
    if (editing) scroll.append(buildEditor());
    scroll.append(buildList());
  }
  const countText = `${entries.length} saved ${entries.length === 1 ? 'password' : 'passwords'}`;
  scroll.append(
    el(
      'p',
      { class: 'muted small' },
      `${countText} · Vault file: ${status.vaultPath}. The vault locks after 5 minutes without use, or when you press Lock.`
    )
  );
}

function mount(root) {
  currentRoot = root;
  loading = true;
  view = { message: '', type: '' };
  render();
  (async () => {
    try {
      await reloadStatus();
      loading = false;
      render();
    } catch (err) {
      loading = false;
      view = { message: errorMessage(err), type: 'error' };
      render();
    }
  })();

  // Notice when the main process locks the vault after the idle time.
  pollTimer = setInterval(async () => {
    if (!currentRoot || !status || !status.unlocked || busy) return;
    try {
      const now = await window.desk.passwords.status();
      if (!now.unlocked && status && status.unlocked) {
        status = now;
        entries = [];
        categories.list = [];
        categories.reset();
        editing = null;
        showPassword = false;
        query = '';
        view = { message: 'The vault locked after 5 minutes of no activity. Enter the master password to open it.', type: 'info' };
        render();
      }
    } catch {
      // Try again on the next check.
    }
  }, 15000);

  return () => {
    currentRoot = null;
    // Do not keep a revealed password on screen or in a closed form.
    editing = null;
    showPassword = false;
    changingMaster = false;
    query = '';
    categories.reset();
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };
}

export const passwordsSection = {
  id: 'passwords',
  title: 'Passwords',
  icon: '🔑',
  mount,
};
