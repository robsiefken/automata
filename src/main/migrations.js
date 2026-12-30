'use strict';

// Data migrations for AutomataData. Automata keeps its data in JSON files, not
// in a database. data-version.json records the data format version. When a new
// app version needs a different data format, add a step to MIGRATIONS and raise
// CURRENT_DATA_VERSION. Steps run in order on startup, after a backup copy.

const fs = require('node:fs/promises');
const path = require('node:path');
const { normalizeSettings, saveSettings } = require('./settings');

const CURRENT_DATA_VERSION = 1;
const VERSION_FILE = 'data-version.json';

// Files copied to AutomataData/backups before a migration. Large folders
// (Output, Recordings, guide images) are not copied.
const BACKUP_FILES = [
  'settings.json',
  'Guides/categories.json',
  'Passwords/vault.json',
  'index/files-index.json',
];

function versionFile(dataDir) {
  return path.join(dataDir, VERSION_FILE);
}

async function readDataVersion(dataDir) {
  try {
    const raw = JSON.parse(await fs.readFile(versionFile(dataDir), 'utf8'));
    const version = Number(raw && raw.version);
    return Number.isInteger(version) && version > 0 ? version : 0;
  } catch {
    return 0;
  }
}

async function writeDataVersion(dataDir, version, now) {
  await fs.mkdir(dataDir, { recursive: true });
  const file = versionFile(dataDir);
  const tmp = `${file}.tmp`;
  try {
    await fs.writeFile(tmp, JSON.stringify({ version, updatedAt: now().toISOString() }, null, 2), 'utf8');
    await fs.rename(tmp, file);
  } catch (err) {
    try {
      await fs.unlink(tmp);
    } catch {
      // The temp file was not created, or it cannot be removed.
    }
    throw err;
  }
}

async function backupData(dataDir, fromVersion, now) {
  const stamp = now().toISOString().replace(/[:.]/g, '-');
  const backupDir = path.join(dataDir, 'backups', `pre-migration-v${fromVersion}-${stamp}`);
  let copied = 0;
  for (const rel of BACKUP_FILES) {
    const source = path.join(dataDir, ...rel.split('/'));
    try {
      await fs.access(source);
    } catch (err) {
      if (!err || err.code !== 'ENOENT') throw err;
      continue;
    }
    const target = path.join(backupDir, ...rel.split('/'));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.copyFile(source, target);
    copied += 1;
  }
  return copied > 0 ? backupDir : '';
}

async function readJsonFile(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

// Version 1: normalize the settings file to the current shape and clean the
// guide category file (old files could hold duplicates or plain arrays).
async function migration1({ dataDir }) {
  const settingsFile = path.join(dataDir, 'settings.json');
  const rawSettings = await readJsonFile(settingsFile);
  if (rawSettings && typeof rawSettings === 'object' && !Array.isArray(rawSettings)) {
    const normalized = normalizeSettings(rawSettings);
    if (JSON.stringify(normalized) !== JSON.stringify(rawSettings)) {
      await saveSettings(settingsFile, normalized);
    }
  }

  const categoriesFile = path.join(dataDir, 'Guides', 'categories.json');
  const raw = await readJsonFile(categoriesFile);
  if (!raw || typeof raw !== 'object') return;
  const source = Array.isArray(raw) ? raw : Array.isArray(raw.categories) ? raw.categories : [];
  const seen = new Set();
  const list = [];
  for (const item of source) {
    const name = (typeof item === 'string' ? item : '').trim().replace(/\s+/g, ' ').slice(0, 60);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(name);
  }
  const unchanged =
    !Array.isArray(raw) &&
    Array.isArray(raw.categories) &&
    list.length === raw.categories.length &&
    list.every((name, i) => name === raw.categories[i]);
  if (unchanged) return;
  const tmp = `${categoriesFile}.tmp`;
  await fs.writeFile(tmp, JSON.stringify({ categories: list }, null, 2), 'utf8');
  await fs.rename(tmp, categoriesFile);
}

const MIGRATIONS = [
  {
    version: 1,
    name: 'Normalize settings and guide categories',
    up: migration1,
  },
];

/**
 * Bring AutomataData up to the data version this app expects.
 * Returns { from, to, migrated, applied, backupDir, warnings }.
 */
async function migrateData({ dataDir, now = () => new Date() } = {}) {
  if (!dataDir) throw new Error('The data folder path is missing.');
  const from = await readDataVersion(dataDir);
  if (from > CURRENT_DATA_VERSION) {
    const error = new Error(
      `Your AutomataData folder uses data version ${from}, but this app supports version ${CURRENT_DATA_VERSION}. Use a newer Automata app or restore a backup.`
    );
    error.code = 'data_newer';
    throw error;
  }
  if (from === CURRENT_DATA_VERSION) {
    return { from, to: from, migrated: false, applied: [], backupDir: '', warnings: [] };
  }

  // The data folder can be read-only or on a drive that is not ready. The app
  // must still open. In that case, return a clear warning and stop early.
  const steps = [];
  let version = from;
  while (version < CURRENT_DATA_VERSION) {
    const next = MIGRATIONS.find((step) => step.version === version + 1);
    if (!next) throw new Error(`No data migration is defined for data version ${version + 1}.`);
    steps.push(next);
    version = next.version;
  }

  let backupDir = '';
  try {
    backupDir = await backupData(dataDir, from, now);
  } catch (err) {
    const warnings = [
      `Automata could not copy your data files to a backup folder in ${dataDir}. The folder may be read-only or the drive may not be ready. No data was changed. (${(err && err.message) || 'Unknown error'})`,
    ];
    return { from, to: from, migrated: false, applied: [], backupDir: '', warnings };
  }

  const applied = [];
  for (const step of steps) {
    try {
      await step.up({ dataDir, backupDir });
    } catch (err) {
      const warnings = [
        `Automata could not finish the data update to version ${step.version}. The folder may be read-only or the drive may not be ready. (${(err && err.message) || 'Unknown error'})`,
      ];
      return { from, to: version, migrated: applied.length > 0, applied, backupDir, warnings };
    }
    applied.push(step.version);
  }

  try {
    await writeDataVersion(dataDir, CURRENT_DATA_VERSION, now);
  } catch (err) {
    const warnings = [
      `Automata could not write the version file "${VERSION_FILE}" in ${dataDir}. The folder may be read-only or the drive may not be ready. The app still opens, and it may try the data update again at the next start. (${(err && err.message) || 'Unknown error'})`,
    ];
    return { from, to: CURRENT_DATA_VERSION, migrated: true, applied, backupDir, warnings };
  }
  return { from, to: CURRENT_DATA_VERSION, migrated: true, applied, backupDir, warnings: [] };
}

module.exports = {
  CURRENT_DATA_VERSION,
  VERSION_FILE,
  MIGRATIONS,
  readDataVersion,
  migrateData,
};
