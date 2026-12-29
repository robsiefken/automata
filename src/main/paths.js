'use strict';

// Portable path rules for Automata.
// All settings, keys and working data live in AutomataData beside the app.
// Nothing is written to %APPDATA%.

const path = require('node:path');

const DATA_FOLDER_NAME = 'AutomataData';

/**
 * Find the folder that holds the app.
 * - Portable exe made by electron-builder: PORTABLE_EXECUTABLE_DIR is set to the exe folder.
 * - Unpacked / zipped build: the folder that holds the exe.
 * - Development (npm start): the project folder.
 */
function resolvePortableDir({ isPackaged, execPath, env, devRoot }) {
  if (env && typeof env.PORTABLE_EXECUTABLE_DIR === 'string' && env.PORTABLE_EXECUTABLE_DIR.trim()) {
    return env.PORTABLE_EXECUTABLE_DIR;
  }
  if (isPackaged && execPath) {
    return path.dirname(execPath);
  }
  return devRoot;
}

function getAppDirs({ isPackaged, execPath, env, devRoot }) {
  const portableDir = resolvePortableDir({ isPackaged, execPath, env, devRoot });
  const dataDir = path.join(portableDir, DATA_FOLDER_NAME);
  return {
    portableDir,
    dataDir,
    settingsFile: path.join(dataDir, 'settings.json'),
    profileDir: path.join(dataDir, 'app-data'),
    defaultOutputDir: path.join(dataDir, 'Output'),
    recordingsDir: path.join(dataDir, 'Recordings'),
    guidesDir: path.join(dataDir, 'Guides'),
    passwordsDir: path.join(dataDir, 'Passwords'),
    passwordVaultFile: path.join(dataDir, 'Passwords', 'vault.json'),
    indexFile: path.join(dataDir, 'index', 'files-index.json'),
  };
}

module.exports = { DATA_FOLDER_NAME, resolvePortableDir, getAppDirs };
