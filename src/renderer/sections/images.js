// Images: create an image from a text prompt, or edit an existing image with an
// instruction. Results are saved to the output folder and shown here.

import { el, clear, sectionHead, setStatus, errorMessage } from '../ui.js';

// Section state stays while the app is open.
let mode = 'create';
let createResult = null; // { data, mimeType, savedPath }
let editSource = null; // { path, name, mimeType, data }
let editResult = null;
let busy = false;

function dataUrl(image) {
  return `data:${image.mimeType || 'image/png'};base64,${image.data}`;
}

function fileNameOf(filePath) {
  return String(filePath || '').replace(/^.*[\\/]/, '') || 'image-result.png';
}

function mount(root) {
  const status = el('div', { class: 'status' });
  const pane = el('div', { class: 'stack' });
  const tabCreate = el('button', { class: 'tab', type: 'button', text: 'Create image' });
  const tabEdit = el('button', { class: 'tab', type: 'button', text: 'Edit image' });

  function setBusy(value) {
    busy = value;
    for (const button of pane.querySelectorAll('button')) button.disabled = value;
  }

  function resultBlock(image) {
    const saveBtn = el('button', { class: 'btn', type: 'button', text: 'Save a copy...', onclick: () => onSaveCopy(image) });
    return el(
      'div',
      { class: 'panel' },
      el('h2', { text: 'Result' }),
      el('div', { class: 'image-frame' }, el('img', { src: dataUrl(image), alt: 'Result image' })),
      el('p', { class: 'mono-path', text: `Saved to: ${image.savedPath}` }),
      el('div', { class: 'row' }, saveBtn),
      el('p', { class: 'muted small', text: 'A new file was made in the output folder. Nothing was replaced.' })
    );
  }

  async function onSaveCopy(image) {
    if (busy) return;
    setStatus(status, '');
    try {
      const picked = await window.desk.images.saveCopy({
        data: image.data,
        mimeType: image.mimeType,
        suggestedName: fileNameOf(image.savedPath),
      });
      if (picked.canceled) return;
      setStatus(status, `Saved a copy: ${picked.path}`, 'ok');
    } catch (err) {
      setStatus(status, errorMessage(err), 'error');
    }
  }

  function renderCreate() {
    clear(pane);
    const prompt = el('textarea', {
      class: 'text-area',
      rows: 4,
      placeholder: 'Describe the image you want. For example: "A simple diagram of a server room, flat design, blue and white colors."',
      'aria-label': 'Image description',
    });
    const createBtn = el('button', { class: 'btn primary', type: 'button', text: 'Create image' });

    async function onCreate() {
      if (busy) return;
      setStatus(status, '');
      const text = prompt.value.trim();
      if (!text) {
        setStatus(status, 'Describe the image you want first.', 'error');
        prompt.focus();
        return;
      }
      setBusy(true);
      createBtn.textContent = 'Creating...';
      setStatus(status, 'Creating the image. This can take up to a minute. Please wait.', 'info');
      try {
        createResult = await window.desk.images.generate({ prompt: text });
        setStatus(status, 'The image is ready and saved to the output folder.', 'ok');
      } catch (err) {
        setStatus(status, errorMessage(err), 'error');
      } finally {
        busy = false;
        renderCreate();
        if (createResult) pane.append(resultBlock(createResult));
      }
    }

    createBtn.addEventListener('click', onCreate);
    pane.append(
      el(
        'div',
        { class: 'panel' },
        el('h2', { text: 'Create an image from a text prompt' }),
        prompt,
        el('div', { class: 'row' }, createBtn, el('span', { class: 'muted small', text: 'Uses the image model from Settings.' }))
      )
    );
    if (busy) {
      createBtn.disabled = true;
      createBtn.textContent = 'Creating...';
    }
    if (createResult) pane.append(resultBlock(createResult));
  }

  function renderEdit() {
    clear(pane);
    const sourceName = el('span', { class: 'muted', text: editSource ? `${editSource.name}  —  ${editSource.path}` : 'No image is open.' });
    const openBtn = el('button', { class: 'btn', type: 'button', text: 'Open image...' });
    const instruction = el('textarea', {
      class: 'text-area',
      rows: 3,
      placeholder: 'Describe the change. For example: "Make the background white and remove the cable on the left."',
      'aria-label': 'Edit instruction',
    });
    const editBtn = el('button', { class: 'btn primary', type: 'button', text: 'Apply edit' });

    async function onOpen() {
      if (busy) return;
      setStatus(status, '');
      try {
        const picked = await window.desk.dialog.pickImage();
        if (picked.canceled) return;
        editSource = await window.desk.images.open(picked.path);
        editResult = null;
        renderEdit();
      } catch (err) {
        setStatus(status, errorMessage(err), 'error');
      }
    }

    async function onEdit() {
      if (busy) return;
      setStatus(status, '');
      if (!editSource) {
        setStatus(status, 'Open an image first.', 'error');
        return;
      }
      const text = instruction.value.trim();
      if (!text) {
        setStatus(status, 'Write an instruction for the edit first.', 'error');
        instruction.focus();
        return;
      }
      setBusy(true);
      editBtn.textContent = 'Working...';
      setStatus(status, 'Editing the image. This can take up to a minute. Please wait.', 'info');
      try {
        editResult = await window.desk.images.edit({
          prompt: text,
          image: { data: editSource.data, mimeType: editSource.mimeType },
          sourceName: editSource.name,
        });
        setStatus(status, 'The edited image is ready and saved as a new file in the output folder.', 'ok');
      } catch (err) {
        setStatus(status, errorMessage(err), 'error');
      } finally {
        busy = false;
        renderEdit();
        if (editResult) pane.append(resultBlock(editResult));
      }
    }

    openBtn.addEventListener('click', onOpen);
    editBtn.addEventListener('click', onEdit);

    pane.append(
      el(
        'div',
        { class: 'panel' },
        el('h2', { text: 'Choose the image to edit' }),
        el('div', { class: 'row' }, openBtn, sourceName),
        editSource ? el('div', { class: 'image-frame' }, el('img', { src: dataUrl(editSource), alt: 'Original image' })) : el('p', { class: 'muted small', text: 'Supported images: png, jpg, webp, gif. The original image is never changed.' })
      ),
      el(
        'div',
        { class: 'panel' },
        el('h2', { text: 'Instruction' }),
        instruction,
        el('div', { class: 'row' }, editBtn, el('span', { class: 'muted small', text: 'The edited image is saved as a new file. The original stays as it is.' }))
      )
    );
    if (busy) {
      openBtn.disabled = true;
      editBtn.disabled = true;
      editBtn.textContent = 'Working...';
    }
    if (editResult) pane.append(resultBlock(editResult));
  }

  function render() {
    tabCreate.classList.toggle('active', mode === 'create');
    tabEdit.classList.toggle('active', mode === 'edit');
    if (mode === 'create') renderCreate();
    else renderEdit();
  }

  tabCreate.addEventListener('click', () => {
    if (busy || mode === 'create') return;
    mode = 'create';
    setStatus(status, '');
    render();
  });
  tabEdit.addEventListener('click', () => {
    if (busy || mode === 'edit') return;
    mode = 'edit';
    setStatus(status, '');
    render();
  });

  root.append(
    sectionHead('Images', 'Create a new image from a text prompt, or edit an existing image with an instruction.'),
    el('div', { class: 'tabs' }, tabCreate, tabEdit),
    status,
    el('div', { class: 'scroll' }, pane)
  );

  render();
}

export const imagesSection = {
  id: 'images',
  title: 'Images',
  icon: '🖼',
  mount,
};
