'use strict';

// Automata main process: portable data folder, one window, no telemetry.

const { app, BrowserWindow, Menu, session, ipcMain, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { getAppDirs } = require('./paths');
const { registerIpc } = require('./ipc');
const { migrateData } = require('./migrations');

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

app.whenReady().then(async () => {
  // Bring the portable data folder to the data version this app expects.
  // Only a newer data folder stops the app. A read-only or unavailable folder
  // gives a warning, and the app still opens.
  let startupWarning = '';
  try {
    const result = await migrateData({ dataDir: dirs.dataDir });
    if (result.warnings.length > 0) startupWarning = result.warnings.join('\n\n');
  } catch (err) {
    if (err && err.code === 'data_newer') {
      dialog.showErrorBox(
        'Automata could not open your data',
        err.message || 'The AutomataData folder uses a newer data version than this app.'
      );
      app.quit();
      return;
    }
    startupWarning = `Automata could not prepare your data folder ${dirs.dataDir}. The folder may be read-only or the drive may not be ready. (${(err && err.message) || 'Unknown error'})`;
  }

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
  const mainWindow = createWindow();
  if (startupWarning) {
    dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: 'Data folder warning',
      message: 'Automata opened, but it could not prepare your data folder.',
      detail: `${startupWarning}\n\nThe app still works. Check that the AutomataData folder is not read-only and that the drive has free space.`,
      buttons: ['OK'],
      noLink: true,
    });
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  app.quit();
});
