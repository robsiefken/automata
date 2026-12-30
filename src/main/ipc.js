'use strict';

// IPC handlers. The renderer calls these through the preload bridge.
// Every handler returns { ok: true, data } or { ok: false, error: { code, message } }.

const path = require('node:path');
const fs = require('node:fs/promises');
const { app, dialog, shell, BrowserWindow, desktopCapturer, clipboard } = require('electron');
const { normalizeSettings, loadSettings, saveSettings, resolveOutputDir } = require('./settings');
const { createProvider } = require('./providers');
const { AiError } = require('./providers/errors');
const files = require('./files');
const voice = require('./voice');
const { createGuideStore } = require('./guides');
const { EXPORT_FORMATS } = require('./export');
const { createIndexer } = require('./indexer');
const office = require('./office');
const { DRAFT_SYSTEM, buildDraftPrompt } = require('./office/prompt');
const { TOOL_DECLARATIONS, createToolRunner } = require('./tools');
const { createPasswordStore, generatePassword } = require('./passwords');
const { createUpdater } = require('./updater');

// Long documents are cut here before they go to the AI provider.
const MAX_AI_CHARS = 300000;

function toClientError(err) {
  if (err && typeof err.code === 'string' && typeof err.message === 'string') {
    return { code: err.code, message: err.message };
  }
  return { code: 'error', message: 'Something went wrong. Try again.' };
}

/** Cut very long text so requests stay inside provider limits. */
function capText(text) {
  const value = typeof text === 'string' ? text : '';
  if (value.length <= MAX_AI_CHARS) return value;
  return `${value.slice(0, MAX_AI_CHARS)}\n\n[The text was shortened because it is very long.]`;
}

function cleanPrompt(value, what) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new AiError('empty_prompt', `Write ${what} first.`);
  return text;
}

function documentsFolder() {
  try {
    const dir = app.getPath('documents');
    return dir ? [dir] : [];
  } catch {
    return [];
  }
}

function registerIpc({ ipcMain, dirs }) {
  let cachedSettings = null;
  const guideStore = createGuideStore({ guidesDir: dirs.guidesDir });
  // File index for the Files section and the search_files tool. Default folder: Documents.
  const indexer = createIndexer({
    indexFile: path.join(dirs.dataDir, 'index', 'files-index.json'),
    defaultFolders: documentsFolder(),
  });
  // Password vault. The unlocked vault stays in memory in this process only.
  const passwordStore = createPasswordStore({ vaultFile: dirs.passwordVaultFile });
  let passwordCopyTimer = null;
  const updater = createUpdater({
    dirs,
    currentVersion: app.getVersion(),
    isPackaged: app.isPackaged,
    execPath: process.execPath,
    env: process.env,
    quit: () => app.quit(),
  });

  async function getSettings() {
    if (!cachedSettings) cachedSettings = await loadSettings(dirs.settingsFile);
    return cachedSettings;
  }

  async function getInfo() {
    const settings = await getSettings();
    return {
      appVersion: app.getVersion(),
      settings,
      dirs: {
        portableDir: dirs.portableDir,
        dataDir: dirs.dataDir,
        settingsFile: dirs.settingsFile,
        defaultOutputDir: dirs.defaultOutputDir,
        outputDir: resolveOutputDir(settings, dirs),
        recordingsDir: dirs.recordingsDir,
        guidesDir: dirs.guidesDir,
        passwordsDir: dirs.passwordsDir,
        indexFile: path.join(dirs.dataDir, 'index', 'files-index.json'),
      },
    };
  }

  function windowFor(event) {
    if (event && event.sender) {
      const win = BrowserWindow.fromWebContents(event.sender);
      if (win) return win;
    }
    return BrowserWindow.getFocusedWindow() || undefined;
  }

  function handle(channel, fn) {
    ipcMain.handle(channel, async (event, ...args) => {
      try {
        return { ok: true, data: await fn(event, ...args) };
      } catch (err) {
        return { ok: false, error: toClientError(err) };
      }
    });
  }

  // ---- Settings ----

  handle('settings:get', () => getInfo());

  handle('settings:save', async (_event, raw) => {
    cachedSettings = await saveSettings(dirs.settingsFile, raw);
    return getInfo();
  });

  // Quick toggle used by the "Read aloud" checkbox in Ask and Documents.
  handle('settings:setReadAloud', async (_event, value) => {
    const current = await getSettings();
    cachedSettings = await saveSettings(dirs.settingsFile, {
      ...current,
      voice: { ...current.voice, readAloud: value === true },
    });
    return getInfo();
  });

  handle('settings:pickOutputDir', async (event, current) => {
    const result = await dialog.showOpenDialog(windowFor(event), {
      title: 'Choose a folder for output files',
      defaultPath: typeof current === 'string' && current ? current : dirs.dataDir,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) return { canceled: true, path: '' };
    return { canceled: false, path: result.filePaths[0] };
  });

  // ---- Dialogs ----

  handle('dialog:pickDocument', async (event) => {
    const result = await dialog.showOpenDialog(windowFor(event), {
      title: 'Open a document',
      properties: ['openFile'],
      filters: files.DOCUMENT_FILTERS,
    });
    if (result.canceled || !result.filePaths[0]) return { canceled: true, path: '' };
    return { canceled: false, path: result.filePaths[0] };
  });

  handle('dialog:pickImage', async (event) => {
    const result = await dialog.showOpenDialog(windowFor(event), {
      title: 'Open an image',
      properties: ['openFile'],
      filters: files.IMAGE_FILTERS,
    });
    if (result.canceled || !result.filePaths[0]) return { canceled: true, path: '' };
    return { canceled: false, path: result.filePaths[0] };
  });

  handle('dialog:saveFile', async (event, options = {}) => {
    const result = await dialog.showSaveDialog(windowFor(event), {
      title: options.title || 'Save as new file',
      defaultPath: options.defaultPath || undefined,
      filters: Array.isArray(options.filters) ? options.filters : undefined,
    });
    if (result.canceled || !result.filePath) return { canceled: true, path: '' };
    return { canceled: false, path: result.filePath };
  });

  handle('dialog:confirmOverwrite', async (event, filePath) => {
    const name = path.basename(String(filePath || ''));
    const result = await dialog.showMessageBox(windowFor(event), {
      type: 'warning',
      title: 'Replace the original file?',
      message: 'Replace the original file?',
      detail: `"${name}" is the file you opened. If you replace it, the old content is lost.`,
      buttons: ['Cancel', 'Replace the original'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    return result.response === 1;
  });

  handle('attachments:pick', async (event) => {
    const result = await dialog.showOpenDialog(windowFor(event), {
      title: 'Attach files',
      properties: ['openFile', 'multiSelections'],
      filters: files.ATTACHMENT_FILTERS,
    });
    if (result.canceled) return { canceled: true, items: [] };
    const items = [];
    for (const filePath of result.filePaths) {
      try {
        const attachment = await files.readAttachment(filePath);
        items.push({ ok: true, ...attachment });
      } catch (err) {
        items.push({ ok: false, name: path.basename(filePath), path: filePath, error: toClientError(err).message });
      }
    }
    return { canceled: false, items };
  });

  // ---- Documents ----

  handle('docs:open', async (_event, filePath) => files.readDocument(String(filePath || '')));

  handle('docs:save', async (_event, options = {}) => {
    const targetPath = String(options.path || '').trim();
    if (!targetPath) throw new AiError('error', 'Choose a file name first.');
    const text = typeof options.text === 'string' ? options.text : '';
    if (!text.trim()) throw new AiError('empty_result', 'There is no text to save yet.');
    const saved = await files.writeDocument(targetPath, {
      format: options.format,
      text,
      original: options.original || {},
    });
    return saved;
  });

  // ---- Images ----

  handle('images:open', async (_event, filePath) => files.readImage(String(filePath || '')));

  handle('images:generate', async (_event, options = {}) => {
    const prompt = cleanPrompt(options.prompt, 'an image description');
    const settings = await getSettings();
    const provider = createProvider(settings);
    const image = await provider.generateImage({ prompt });
    const outputDir = resolveOutputDir(settings, dirs);
    const saved = await files.saveImageBytes({
      dir: outputDir,
      baseName: `image-${files.timestampForName()}`,
      data: image.data,
      mimeType: image.mimeType,
    });
    return { data: image.data, mimeType: image.mimeType, savedPath: saved.path };
  });

  handle('images:edit', async (_event, options = {}) => {
    const prompt = cleanPrompt(options.prompt, 'an instruction for the edit');
    const settings = await getSettings();
    const provider = createProvider(settings);
    const image = await provider.editImage({
      prompt,
      image: { data: options.image && options.image.data, mimeType: options.image && options.image.mimeType },
    });
    const outputDir = resolveOutputDir(settings, dirs);
    const sourceName = path.parse(String(options.sourceName || 'image')).name;
    const saved = await files.saveImageBytes({
      dir: outputDir,
      baseName: `edited-${sourceName}-${files.timestampForName()}`,
      data: image.data,
      mimeType: image.mimeType,
    });
    return { data: image.data, mimeType: image.mimeType, savedPath: saved.path };
  });

  handle('images:saveCopy', async (event, options = {}) => {
    const settings = await getSettings();
    const outputDir = resolveOutputDir(settings, dirs);
    const ext = files.safeBaseName(options.suggestedName || 'image.png');
    const result = await dialog.showSaveDialog(windowFor(event), {
      title: 'Save image as',
      defaultPath: path.join(outputDir, ext),
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'webp', 'gif'] }],
    });
    if (result.canceled || !result.filePath) return { canceled: true, path: '' };
    const data = String(options.data || '');
    if (!data) throw new AiError('error', 'There is no image to save.');
    const buffer = Buffer.from(data, 'base64');
    await fs.mkdir(path.dirname(result.filePath), { recursive: true });
    await fs.writeFile(result.filePath, buffer);
    return { canceled: false, path: result.filePath, size: buffer.length };
  });

  // ---- Voice ----

  handle('voice:pickAudioFile', async (event) => {
    const result = await dialog.showOpenDialog(windowFor(event), {
      title: 'Choose an audio file',
      properties: ['openFile'],
      filters: voice.AUDIO_FILTERS,
    });
    if (result.canceled || !result.filePaths[0]) return { canceled: true };
    const file = await voice.readAudioFile(result.filePaths[0]);
    return { canceled: false, file };
  });

  handle('voice:transcribe', async (_event, options = {}) => {
    const settings = await getSettings();
    const provider = createProvider(settings);
    return voice.transcribeClip({
      provider,
      recordingsDir: dirs.recordingsDir,
      data: options.data,
      mimeType: options.mimeType,
      ext: options.ext,
      name: options.name,
      source: options.source === 'file' ? 'file' : 'recording',
      keep: settings.voice.keepRecordings === true,
      language: settings.voice.language,
    });
  });

  handle('voice:openRecordingsFolder', async () => {
    await fs.mkdir(dirs.recordingsDir, { recursive: true });
    const problem = await shell.openPath(dirs.recordingsDir);
    if (problem) throw new AiError('error', `Could not open the folder: ${problem}`);
    return { path: dirs.recordingsDir };
  });

  // ---- Guides ----

  handle('guides:sources', async () => {
    let sources;
    try {
      sources = await desktopCapturer.getSources({
        types: ['screen', 'window'],
        thumbnailSize: { width: 320, height: 180 },
        fetchWindowIcons: false,
      });
    } catch {
      throw new AiError('screen_capture_failed', 'Screen capture failed. Try again, or choose another screen or window.');
    }
    const list = (sources || []).map((source) => ({
      id: source.id,
      name: source.name || 'Screen',
      type: String(source.id).startsWith('screen') ? 'screen' : 'window',
      thumbnail: source.thumbnail && !source.thumbnail.isEmpty() ? source.thumbnail.toDataURL() : '',
    }));
    if (list.length === 0) {
      throw new AiError('screen_capture_failed', 'No screen or window was found to record. Check Windows screen capture permissions and try again.');
    }
    return list;
  });

  handle('guides:start', async (_event, options = {}) => guideStore.startRecording({ sourceName: options.sourceName }));

  handle('guides:frame', async (_event, options = {}) => {
    const settings = await getSettings();
    return guideStore.addFrame({
      id: options.id,
      sig: options.sig,
      data: options.data,
      width: options.width,
      height: options.height,
      maxFrames: settings.capture.maxFrames,
    });
  });

  handle('guides:videoChunk', async (_event, options = {}) => {
    await guideStore.appendVideoChunk({ id: options.id, data: options.data });
    return {};
  });

  handle('guides:finishRecording', async (_event, options = {}) => guideStore.finishRecording({ id: options.id }));

  handle('guides:cancelRecording', async (_event, options = {}) => guideStore.cancelRecording({ id: options.id }));

  handle('guides:build', async (_event, options = {}) => {
    const settings = await getSettings();
    const provider = createProvider(settings);
    return guideStore.buildSteps({
      id: options.id,
      provider,
      language: settings.voice.language,
      maxFrames: settings.capture.maxFrames,
    });
  });

  handle('guides:list', async () => guideStore.listGuides());

  handle('guides:listCategories', async () => guideStore.listCategories());

  handle('guides:addCategory', async (_event, options = {}) => guideStore.addCategory({ name: options.name }));

  handle('guides:renameCategory', async (_event, options = {}) => guideStore.renameCategory({ from: options.from, to: options.to }));

  handle('guides:deleteCategory', async (_event, options = {}) => guideStore.deleteCategory({ name: options.name }));

  handle('guides:setCategory', async (_event, options = {}) => guideStore.setCategory({ id: options.id, category: options.category }));

  handle('guides:get', async (_event, options = {}) => guideStore.loadGuide(options.id));

  handle('guides:save', async (_event, options = {}) => guideStore.saveEdits({
    id: options.id,
    title: options.title,
    intro: options.intro,
    steps: Array.isArray(options.steps) ? options.steps : [],
    category: options.category,
  }));

  handle('guides:rename', async (_event, options = {}) => guideStore.rename({ id: options.id, title: options.title }));

  handle('guides:moveStep', async (_event, options = {}) =>
    guideStore.moveStep({ id: options.id, stepId: options.stepId, direction: options.direction })
  );

  handle('guides:deleteStep', async (_event, options = {}) => guideStore.deleteStep({ id: options.id, stepId: options.stepId }));

  handle('guides:addStep', async (_event, options = {}) =>
    guideStore.addStep({ id: options.id, title: options.title, instruction: options.instruction, imagePath: options.imagePath })
  );

  handle('guides:delete', async (_event, options = {}) => guideStore.deleteGuide(options.id));

  handle('guides:pickImage', async (event) => {
    const result = await dialog.showOpenDialog(windowFor(event), {
      title: 'Choose a screenshot for the step',
      properties: ['openFile'],
      filters: files.IMAGE_FILTERS,
    });
    if (result.canceled || !result.filePaths[0]) return { canceled: true, path: '', name: '' };
    return { canceled: false, path: result.filePaths[0], name: path.basename(result.filePaths[0]) };
  });

  handle('guides:image', async (_event, options = {}) => guideStore.getImage({ id: options.id, file: options.file }));

  handle('guides:video', async (_event, options = {}) => guideStore.getVideo({ id: options.id }));

  handle('guides:export', async (event, options = {}) => {
    const format = String(options.format || '');
    const formatInfo = EXPORT_FORMATS[format];
    if (!formatInfo) throw new AiError('error', 'Choose an export format first.');
    const guide = await guideStore.loadGuide(options.id);
    if (guide.steps.length === 0) throw new AiError('error', 'Add at least one step before you export.');
    const settings = await getSettings();
    const outputDir = resolveOutputDir(settings, dirs);
    await fs.mkdir(outputDir, { recursive: true });
    const base = files.safeBaseName(guide.title || 'guide', 'guide');
    const picked = await dialog.showSaveDialog(windowFor(event), {
      title: 'Export guide',
      defaultPath: path.join(outputDir, `${base}.${formatInfo.ext}`),
      filters: [{ name: formatInfo.label, extensions: [formatInfo.ext] }],
    });
    if (picked.canceled || !picked.filePath) return { canceled: true, path: '', imagesDir: '' };
    const result = await guideStore.exportGuide({
      id: options.id,
      format,
      targetPath: picked.filePath,
      tempDir: guideStore.guideDir(guide.id),
    });
    return { canceled: false, path: result.path, imagesDir: result.imagesDir || '' };
  });

  // ---- Files (local file search) ----

  handle('files:status', async () => indexer.status());

  handle('files:pickFolders', async (event, current) => {
    const state = await indexer.status();
    const start = Array.isArray(current) && current[0] ? current[0] : state.folders[0] || dirs.dataDir;
    const result = await dialog.showOpenDialog(windowFor(event), {
      title: 'Choose folders to search',
      defaultPath: start,
      properties: ['openDirectory', 'multiSelections'],
    });
    if (result.canceled || result.filePaths.length === 0) return { canceled: true, folders: [] };
    return { canceled: false, folders: result.filePaths };
  });

  handle('files:setFolders', async (_event, options = {}) => indexer.setFolders(Array.isArray(options.folders) ? options.folders : []));

  handle('files:rebuild', async () => indexer.rebuild());

  handle('files:search', async (_event, options = {}) => {
    const scope = ['all', 'name', 'content'].includes(options.scope) ? options.scope : 'all';
    return indexer.search(options.query, { scope, limit: 50 });
  });

  handle('files:open', async (_event, options = {}) => {
    const filePath = String(options.path || '');
    try {
      await fs.access(filePath);
    } catch {
      throw new AiError('file_not_found', `The file "${path.basename(filePath)}" could not be found. It may have been moved or deleted. Re-index the folders.`);
    }
    const problem = await shell.openPath(filePath);
    if (problem) throw new AiError('error', `Could not open the file: ${problem}`);
    return { path: filePath };
  });

  handle('files:showInFolder', async (_event, options = {}) => {
    const target = String(options.path || '');
    if (!target) throw new AiError('error', 'No file was given.');
    try {
      await fs.access(target);
    } catch {
      throw new AiError('file_not_found', `The file or folder could not be found: ${target}`);
    }
    shell.showItemInFolder(target);
    return { path: target };
  });

  // ---- Office files (Word, Excel, PowerPoint) ----

  handle('office:pickFile', async (event) => {
    const result = await dialog.showOpenDialog(windowFor(event), {
      title: 'Open a Word, Excel or PowerPoint file',
      properties: ['openFile'],
      filters: office.OFFICE_FILTERS,
    });
    if (result.canceled || !result.filePaths[0]) return { canceled: true, path: '' };
    return { canceled: false, path: result.filePaths[0] };
  });

  handle('office:open', async (_event, options = {}) => office.readOffice(String(options.path || '')));

  handle('office:edit', async (_event, options = {}) => {
    const filePath = String(options.filePath || '');
    const instruction = String(options.instruction || '').trim();
    if (!instruction) throw new AiError('empty_prompt', 'Write an instruction for the edit first, for example "add a totals row".');
    const settings = await getSettings();
    const loaded = await office.readOffice(filePath);
    const provider = createProvider(settings);
    const previewText = office.promptTextFor(loaded.kind, loaded.preview);
    const plan = await provider.planOfficeEdit({ kind: loaded.kind, fileName: loaded.name, previewText, instruction });
    const outputDir = resolveOutputDir(settings, dirs);
    const result = await office.applyOfficeEdit({
      filePath,
      plan,
      replaceOriginal: options.replaceOriginal === true,
      confirmed: options.confirmed === true,
      outputDir,
    });
    return { ...result, planSummary: plan.summary || '', summary: plan.summary || '', originalPath: filePath };
  });

  handle('office:create', async (_event, options = {}) => {
    const type = String(options.type || 'docx').toLowerCase();
    if (!['docx', 'xlsx', 'pptx'].includes(type)) {
      throw new AiError('unsupported_file', 'Choose Word, Excel or PowerPoint first.');
    }
    const prompt = String(options.prompt || '').trim();
    if (!prompt) throw new AiError('empty_prompt', 'Describe what the new file should contain first.');
    const title = String(options.title || '').trim();
    const settings = await getSettings();
    const provider = createProvider(settings);
    const answer = await provider.chat({
      system: DRAFT_SYSTEM,
      messages: [{ role: 'user', text: capText(buildDraftPrompt({ type, title, instruction: prompt })) }],
    });
    const outputDir = resolveOutputDir(settings, dirs);
    const result = await office.createOfficeFromContent({ type, title: title || prompt.slice(0, 40), content: answer.text, outputDir });
    return result;
  });

  // ---- Passwords ----

  handle('passwords:status', async () => passwordStore.status());

  handle('passwords:setup', async (_event, options = {}) => passwordStore.setup({ password: options.password }));

  handle('passwords:unlock', async (_event, options = {}) => passwordStore.unlock(options.password));

  handle('passwords:lock', async () => passwordStore.lock());

  handle('passwords:list', async () => passwordStore.list());

  handle('passwords:listCategories', async () => passwordStore.listCategories());

  handle('passwords:addCategory', async (_event, options = {}) => passwordStore.addCategory({ name: options.name }));

  handle('passwords:renameCategory', async (_event, options = {}) => passwordStore.renameCategory({ from: options.from, to: options.to }));

  handle('passwords:deleteCategory', async (_event, options = {}) => passwordStore.deleteCategory({ name: options.name }));

  handle('passwords:setCategory', async (_event, options = {}) => passwordStore.setCategory({ id: options.id, category: options.category }));

  handle('passwords:open', async (_event, options = {}) => passwordStore.open(options.id));

  handle('passwords:add', async (_event, options = {}) => passwordStore.add(options.entry));

  handle('passwords:update', async (_event, options = {}) => passwordStore.update(options.id, options.entry));

  handle('passwords:delete', async (_event, options = {}) => passwordStore.remove(options.id));

  handle('passwords:copy', async (_event, options = {}) => {
    const entry = passwordStore.open(options.id);
    const field = options.field === 'username' ? 'username' : 'password';
    const value = field === 'username' ? entry.username : entry.password;
    if (!value) {
      throw new AiError('error', field === 'username' ? 'This entry has no username.' : 'This entry has no password.');
    }
    clipboard.writeText(value);
    // Clear the clipboard after 30 seconds if it still holds the copied value.
    if (passwordCopyTimer) clearTimeout(passwordCopyTimer);
    passwordCopyTimer = setTimeout(() => {
      try {
        if (clipboard.readText() === value) clipboard.writeText('');
      } catch {
        // Clipboard not available.
      }
    }, 30000);
    if (typeof passwordCopyTimer.unref === 'function') passwordCopyTimer.unref();
    return { field };
  });

  handle('passwords:generate', async () => ({ password: generatePassword() }));

  handle('passwords:changeMaster', async (_event, options = {}) =>
    passwordStore.changeMasterPassword(options.currentPassword, options.newPassword)
  );

  handle('passwords:backup', async (event) => {
    const current = await passwordStore.status();
    if (!current.exists) throw new AiError('no_vault', 'No password vault exists yet. Create one first.');
    const settings = await getSettings();
    const outputDir = resolveOutputDir(settings, dirs);
    await fs.mkdir(outputDir, { recursive: true });
    const picked = await dialog.showSaveDialog(windowFor(event), {
      title: 'Save a backup of the password vault',
      defaultPath: path.join(outputDir, `Passwords-backup-${files.timestampForName()}.json`),
      filters: [{ name: 'Password vault backup', extensions: ['json'] }],
    });
    if (picked.canceled || !picked.filePath) return { canceled: true, path: '' };
    await passwordStore.backupTo(picked.filePath);
    return { canceled: false, path: picked.filePath };
  });

  handle('passwords:restore', async (event) => {
    const current = await passwordStore.status();
    const settings = await getSettings();
    const outputDir = resolveOutputDir(settings, dirs);
    await fs.mkdir(outputDir, { recursive: true });
    const picked = await dialog.showOpenDialog(windowFor(event), {
      title: 'Choose a password vault backup',
      defaultPath: outputDir,
      properties: ['openFile'],
      filters: [{ name: 'Password vault backup', extensions: ['json'] }],
    });
    if (picked.canceled || !picked.filePaths[0]) return { canceled: true, path: '' };
    const source = picked.filePaths[0];
    if (current.exists) {
      const answer = await dialog.showMessageBox(windowFor(event), {
        type: 'warning',
        title: 'Restore the password vault?',
        message: 'Restore the password vault from this backup?',
        detail: 'The current vault file is replaced. Your current saved passwords are lost unless you have another backup. The vault is then locked and opens with the master password for the backup.',
        buttons: ['Cancel', 'Restore backup'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (answer.response !== 1) return { canceled: true, path: '' };
    }
    await passwordStore.restoreFrom(source);
    return { canceled: false, path: source };
  });

  // ---- AI ----

  handle('ai:chat', async (_event, options = {}) => {
    const settings = await getSettings();
    const provider = createProvider(settings);
    const messages = (Array.isArray(options.messages) ? options.messages : []).map((message) => ({
      role: message.role === 'assistant' ? 'assistant' : 'user',
      text: capText(message.text),
      images: Array.isArray(message.images) ? message.images : undefined,
    }));
    const runner = createToolRunner({
      indexer,
      getOutputDir: async () => resolveOutputDir(await getSettings(), dirs),
    });
    return provider.chatWithTools({
      system: capText(options.system),
      messages,
      tools: TOOL_DECLARATIONS,
      executeTool: (name, args) => runner.run(name, args),
      search: settings.search.enabled !== false,
    });
  });

  handle('ai:test', async (_event, options = {}) => {
    const settings = normalizeSettings(options.settings);
    const provider = createProvider(settings);
    const model = settings[settings.provider].chatModel;
    return provider.testConnection({ model });
  });

  // ---- App ----

  handle('app:updateCheck', async () => updater.check());

  handle('app:updateInstall', async () => updater.install());

  handle('app:openExternal', async (_event, url) => {
    const target = String(url || '');
    if (!/^https?:\/\//i.test(target)) throw new AiError('error', 'Only web links can be opened.');
    await shell.openExternal(target);
    return { url: target };
  });

  handle('app:openOutputFolder', async () => {
    const settings = await getSettings();
    const outputDir = resolveOutputDir(settings, dirs);
    await fs.mkdir(outputDir, { recursive: true });
    const problem = await shell.openPath(outputDir);
    if (problem) throw new AiError('error', `Could not open the folder: ${problem}`);
    return { path: outputDir };
  });
}

module.exports = { registerIpc, capText, toClientError, MAX_AI_CHARS };
