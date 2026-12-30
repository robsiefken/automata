// Shared category dropdown and category manager for the Passwords and Guides
// sections. Each section keeps its own controller and its own category list.

import { el, setStatus, errorMessage } from './ui.js';

/** Dropdown of categories. value is null for "All categories", '' for Uncategorized. */
export function categorySelect(categories, value, { allOption = false, ariaLabel = 'Category', onChange } = {}) {
  const select = el('select', { 'aria-label': ariaLabel });
  const current = value === null ? null : String(value || '');
  const seen = new Set(['']);
  if (allOption) {
    select.append(el('option', { value: 'all', text: 'All categories' }));
    select.append(el('option', { value: 'none', text: 'Uncategorized' }));
  } else {
    select.append(el('option', { value: '', text: 'Uncategorized' }));
  }
  for (const name of categories) {
    if (seen.has(name)) continue;
    seen.add(name);
    select.append(el('option', { value: allOption ? `cat:${name}` : name, text: name }));
  }
  // Keep an item's old category visible if its name is not in the list.
  if (current && !seen.has(current)) {
    select.append(el('option', { value: allOption ? `cat:${current}` : current, text: current }));
  }
  if (allOption) {
    select.value = current === null ? 'all' : current === '' ? 'none' : `cat:${current}`;
  } else {
    select.value = current;
  }
  if (onChange) {
    select.addEventListener('change', () => {
      const raw = select.value;
      const decoded = allOption ? (raw === 'all' ? null : raw === 'none' ? '' : raw.slice(4)) : raw;
      onChange(decoded, select);
    });
  }
  return select;
}

/**
 * Category list, filter, open state, rename and delete handling for one section.
 * Config: getApi, heading, description, newInputLabel, capitalPlural,
 * isBusy, render, refresh, onRename, onDelete.
 */
export function createCategoryManager(config) {
  const {
    getApi,
    heading,
    description,
    newInputLabel = 'New category name',
    capitalPlural,
    isBusy = () => false,
    render,
    refresh = render,
    onRename = () => {},
    onDelete = () => {},
  } = config;

  const state = {
    list: [],
    filter: null, // null = all, '' = Uncategorized, or a category name
    open: false,
    editing: null, // null | { from, value }
    newName: '',
    error: '',
  };

  function reset() {
    state.filter = null;
    state.open = false;
    state.editing = null;
    state.newName = '';
    state.error = '';
  }

  function select(value, options = {}) {
    return categorySelect(state.list, value, options);
  }

  async function changeItemCategory({ id, previous, value, select: selectNode, onSaved, notify, onError }) {
    try {
      const saved = await getApi().setCategory({ id, category: value });
      const category = saved.category || '';
      onSaved(category);
      if (state.filter !== null && state.filter !== category) {
        render();
        return;
      }
      notify(category ? `Category set to ${category}.` : 'Category cleared.');
    } catch (err) {
      if (selectNode) selectNode.value = previous || '';
      onError(err);
    }
  }

  async function addFromForm() {
    const name = state.newName.trim();
    if (!name) {
      state.error = 'Write a name for the new category first.';
      render();
      return;
    }
    try {
      state.list = await getApi().addCategory({ name });
      state.newName = '';
      state.error = '';
      state.open = true;
      render();
    } catch (err) {
      state.error = errorMessage(err);
      render();
    }
  }

  async function saveRename() {
    if (!state.editing) return;
    const from = state.editing.from;
    const to = state.editing.value;
    if (!to.trim()) {
      state.error = 'Write a name for the category first.';
      render();
      return;
    }
    try {
      const index = state.list.indexOf(from);
      const list = await getApi().renameCategory({ from, to });
      state.list = list;
      const newName = index >= 0 && list[index] ? list[index] : to.trim();
      if (state.filter === from) state.filter = newName;
      onRename(from, newName);
      state.editing = null;
      state.error = '';
      refresh();
    } catch (err) {
      state.error = errorMessage(err);
      render();
    }
  }

  async function deleteByName(name) {
    if (!window.confirm(`Delete the category "${name}"? ${capitalPlural} in it become Uncategorized.`)) return;
    try {
      state.list = await getApi().deleteCategory(name);
      if (state.filter === name) state.filter = null;
      onDelete(name);
      state.error = '';
      refresh();
    } catch (err) {
      state.error = errorMessage(err);
      render();
    }
  }

  function managerPanel() {
    const busy = isBusy();
    const panel = el('div', { class: 'panel category-manager' });
    const statusLine = el('div', { class: 'status' });
    if (state.error) setStatus(statusLine, state.error, 'error');
    const newInput = el('input', {
      type: 'text',
      value: state.newName,
      placeholder: 'New category name',
      'aria-label': newInputLabel,
      maxLength: 60,
      oninput: (event) => {
        state.newName = event.target.value;
      },
      onkeydown: (event) => {
        if (event.key === 'Enter') addFromForm();
      },
    });
    panel.append(
      el('h2', { text: heading }),
      el('p', { class: 'muted small', text: description }),
      statusLine,
      el('div', { class: 'row' }, newInput,
        el('button', { class: 'btn small primary', type: 'button', text: 'Add category', disabled: busy, onclick: () => addFromForm() })),
      el('div', { class: 'category-list' })
    );
    const listBox = panel.querySelector('.category-list');
    if (state.list.length === 0) {
      listBox.append(el('p', { class: 'muted small', text: 'No categories yet.' }));
      return panel;
    }
    for (const name of state.list) {
      const isEditing = state.editing && state.editing.from === name;
      if (isEditing) {
        const input = el('input', {
          type: 'text',
          value: state.editing.value,
          'aria-label': `New name for ${name}`,
          maxLength: 60,
          oninput: (event) => {
            state.editing.value = event.target.value;
          },
          onkeydown: (event) => {
            if (event.key === 'Enter') saveRename();
            if (event.key === 'Escape') {
              state.editing = null;
              render();
            }
          },
        });
        listBox.append(
          el('div', { class: 'category-row' },
            input,
            el('button', { class: 'btn small primary', type: 'button', text: 'Save', disabled: busy, onclick: () => saveRename() }),
            el('button', { class: 'btn small', type: 'button', text: 'Cancel', disabled: busy, onclick: () => { state.editing = null; state.error = ''; render(); } })
          )
        );
        input.focus();
      } else {
        listBox.append(
          el('div', { class: 'category-row' },
            el('span', { class: 'grow-item', text: name }),
            el('button', { class: 'btn small', type: 'button', text: 'Rename', disabled: busy, onclick: () => { state.editing = { from: name, value: name }; state.error = ''; render(); } }),
            el('button', { class: 'btn small danger', type: 'button', text: 'Delete', disabled: busy, onclick: () => deleteByName(name) })
          )
        );
      }
    }
    return panel;
  }

  function toggle() {
    state.open = !state.open;
    state.error = '';
    state.editing = null;
    render();
  }

  return {
    get list() { return state.list; },
    set list(value) { state.list = value; },
    get filter() { return state.filter; },
    set filter(value) { state.filter = value; },
    get open() { return state.open; },
    set open(value) { state.open = value; },
    toggle,
    reset,
    select,
    managerPanel,
    changeItemCategory,
  };
}
