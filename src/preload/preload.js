'use strict';

// The only bridge between the UI and the main process. The UI has no Node access
// and no network access. Each call returns data or throws an Error with a clear message.

const { contextBridge, ipcRenderer } = require('electron');

async function invoke(channel, ...args) {
  const response = await ipcRenderer.invoke(channel, ...args);
  if (!response || response.ok !== true) {
    const info = (response && response.error) || { code: 'error', message: 'Something went wrong. Try again.' };
    const error = new Error(info.message);
    error.code = info.code;
    throw error;
  }
  return response.data;
}

contextBridge.exposeInMainWorld('desk', {
  settings: {
    get: () => invoke('settings:get'),
    save: (settings) => invoke('settings:save', settings),
    setReadAloud: (value) => invoke('settings:setReadAloud', value),
    pickOutputDir: (current) => invoke('settings:pickOutputDir', current),
  },
  dialog: {
    pickDocument: () => invoke('dialog:pickDocument'),
    pickImage: () => invoke('dialog:pickImage'),
    saveFile: (options) => invoke('dialog:saveFile', options),
    confirmOverwrite: (filePath) => invoke('dialog:confirmOverwrite', filePath),
  },
  attachments: {
    pick: () => invoke('attachments:pick'),
  },
  docs: {
    open: (filePath) => invoke('docs:open', filePath),
    save: (options) => invoke('docs:save', options),
  },
  images: {
    open: (filePath) => invoke('images:open', filePath),
    generate: (options) => invoke('images:generate', options),
    edit: (options) => invoke('images:edit', options),
    saveCopy: (options) => invoke('images:saveCopy', options),
  },
  voice: {
    transcribe: (options) => invoke('voice:transcribe', options),
    pickAudioFile: () => invoke('voice:pickAudioFile'),
    openRecordingsFolder: () => invoke('voice:openRecordingsFolder'),
  },
  ai: {
    chat: (options) => invoke('ai:chat', options),
    test: (options) => invoke('ai:test', options),
  },
  guides: {
    sources: () => invoke('guides:sources'),
    start: (options) => invoke('guides:start', options),
    frame: (options) => invoke('guides:frame', options),
    videoChunk: (options) => invoke('guides:videoChunk', options),
    finishRecording: (options) => invoke('guides:finishRecording', options),
    cancelRecording: (options) => invoke('guides:cancelRecording', options),
    build: (options) => invoke('guides:build', options),
    list: () => invoke('guides:list'),
    listCategories: () => invoke('guides:listCategories'),
    addCategory: (options) => invoke('guides:addCategory', options),
    renameCategory: (options) => invoke('guides:renameCategory', options),
    deleteCategory: (name) => invoke('guides:deleteCategory', { name }),
    setCategory: (options) => invoke('guides:setCategory', options),
    get: (id) => invoke('guides:get', { id }),
    save: (options) => invoke('guides:save', options),
    rename: (options) => invoke('guides:rename', options),
    moveStep: (options) => invoke('guides:moveStep', options),
    deleteStep: (options) => invoke('guides:deleteStep', options),
    addStep: (options) => invoke('guides:addStep', options),
    delete: (id) => invoke('guides:delete', { id }),
    pickImage: () => invoke('guides:pickImage'),
    image: (options) => invoke('guides:image', options),
    video: (id) => invoke('guides:video', { id }),
    export: (options) => invoke('guides:export', options),
  },
  files: {
    status: () => invoke('files:status'),
    pickFolders: (current) => invoke('files:pickFolders', current),
    setFolders: (folders) => invoke('files:setFolders', { folders }),
    rebuild: () => invoke('files:rebuild'),
    search: (options) => invoke('files:search', options),
    open: (filePath) => invoke('files:open', { path: filePath }),
    showInFolder: (filePath) => invoke('files:showInFolder', { path: filePath }),
  },
  passwords: {
    status: () => invoke('passwords:status'),
    setup: (password) => invoke('passwords:setup', { password }),
    unlock: (password) => invoke('passwords:unlock', { password }),
    lock: () => invoke('passwords:lock'),
    list: () => invoke('passwords:list'),
    listCategories: () => invoke('passwords:listCategories'),
    addCategory: (options) => invoke('passwords:addCategory', options),
    renameCategory: (options) => invoke('passwords:renameCategory', options),
    deleteCategory: (name) => invoke('passwords:deleteCategory', { name }),
    setCategory: (options) => invoke('passwords:setCategory', options),
    open: (id) => invoke('passwords:open', { id }),
    add: (entry) => invoke('passwords:add', { entry }),
    update: (id, entry) => invoke('passwords:update', { id, entry }),
    remove: (id) => invoke('passwords:delete', { id }),
    copy: (id, field) => invoke('passwords:copy', { id, field }),
    generate: () => invoke('passwords:generate'),
    changeMaster: (currentPassword, newPassword) => invoke('passwords:changeMaster', { currentPassword, newPassword }),
    backup: () => invoke('passwords:backup'),
    restore: () => invoke('passwords:restore'),
  },
  office: {
    pickFile: () => invoke('office:pickFile'),
    open: (filePath) => invoke('office:open', { path: filePath }),
    edit: (options) => invoke('office:edit', options),
    create: (options) => invoke('office:create', options),
  },
  app: {
    openOutputFolder: () => invoke('app:openOutputFolder'),
    openExternal: (url) => invoke('app:openExternal', url),
    updateCheck: () => invoke('app:updateCheck'),
    updateInstall: () => invoke('app:updateInstall'),
  },
});
