'use strict';

// Automata main process: portable data folder, one window, no telemetry.

const { app, BrowserWindow, Menu, session, ipcMain } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { getAppDirs } = require('./paths');
const { registerIpc } = require('./ipc');

// electron-builder removes the "build" block from the packaged package.json.
// Keep the Windows app ID here; it must match build.appId in package.json.
const APP_ID = 'se.svenskainstitutet.automata';

const devRoot = path.resolve(__dirname, '..', '..');

// Find the portable data folder beside the app before anything else uses a path.
const dirs = getAppDirs({
  isPackaged: app.isPackaged,
  execPath: process.execPath,
  env: process.env,
  devRoot,
});

// Keep all Chromium data (cache, local storage, logs) inside the portable data folder,
// never in %APPDATA%.
if (process.platform === 'win32') app.setAppUserModelId(APP_ID);
app.setPath('userData', dirs.profileDir);
app.setPath('sessionData', dirs.profileDir);
app.setPath('logs', path.join(dirs.profileDir, 'logs'));
app.setPath('crashDumps', path.join(dirs.profileDir, 'CrashDumps'));
try {
  fs.mkdirSync(dirs.profileDir, { recursive: true });
} catch {
  // The app still starts; save handlers report a clear error if the drive is read-only.
}

// Turn off Chromium background traffic. The app talks only to the chosen AI provider.
for (const flag of [
  'disable-background-networking',
  'disable-component-update',
  'disable-domain-reliability',
  'disable-sync',
  'no-pings',
  'disable-features',
]) {
  if (flag === 'disable-features') {
    app.commandLine.appendSwitch(flag, 'MediaRouter,OptimizationHints,Translate,AutofillServerCommunication');
  } else {
    app.commandLine.appendSwitch(flag);
  }
}

const iconPath = path.join(__dirname, '..', 'assets', 'icon.png');

function createWindow() {
  const win = new BrowserWindow({
    icon: iconPath,
    width: 1240,
    height: 840,
    minWidth: 960,
    minHeight: 640,
    title: 'Automata',
    backgroundColor: '#f2f4f7',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      webSecurity: true,
    },
  });

  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  return win;
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);

  // The renderer needs no browser permissions except the microphone, and no network access.
  const rendererUrl = pathToFileURL(path.join(__dirname, '..', 'renderer')).toString();
  const isAppPage = (webContents) => {
    try {
      return Boolean(webContents) && String(webContents.getURL() || '').startsWith(rendererUrl);
    } catch {
      return false;
    }
  };
  // Media is allowed only for our own page: the microphone for voice, and the
  // screen or window the user picks for Guides (desktop capture). No remote content is loaded.
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    callback(permission === 'media' && isAppPage(webContents));
  });
  session.defaultSession.setPermissionCheckHandler((webContents, permission) => permission === 'media' && isAppPage(webContents));
  try {
    session.defaultSession.setSpellCheckerEnabled(false);
  } catch {
    // Not critical.
  }

  registerIpc({ ipcMain, dirs });
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  app.quit();
});
