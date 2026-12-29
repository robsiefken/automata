'use strict';

// Password vault. Entries are kept in one encrypted file in the portable data
// folder (AutomataData/Passwords/vault.json). The master password is never
// stored. A key is derived from it with scrypt, and the entries are sealed with
// AES-256-GCM. The unlocked vault lives in memory only; locking clears the key.

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { AiError } = require('./providers/errors');

const VAULT_VERSION = 1;
const KDF = { N: 32768, r: 8, p: 1, keyLength: 32 };
const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const MIN_MASTER_LENGTH = 8;
const DEFAULT_IDLE_MS = 5 * 60 * 1000;
const PASSWORD_LENGTH = 16;
const GENERATOR_SETS = ['abcdefghijkmnopqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789', '!@#$%^&*()-_=+[]{};:,.?'];
const MAX_LENGTHS = { title: 200, category: 60, url: 500, username: 500, password: 1000, notes: 5000 };

function cleanText(value, max) {
  const text = typeof value === 'string' ? value.trim() : '';
  return text.length > max ? text.slice(0, max) : text;
}

/** Category names are short labels. An empty value means "Uncategorized". */
function cleanCategory(value) {
  return (typeof value === 'string' ? value : '').trim().replace(/\s+/g, ' ').slice(0, MAX_LENGTHS.category);
}

function cleanCategoryName(value) {
  const name = cleanCategory(value);
  if (!name) throw new AiError('error', 'Write a category name first.');
  return name;
}

function normalizeCategories(source) {
  const seen = new Set();
  const list = [];
  for (const item of Array.isArray(source) ? source : []) {
    const name = cleanCategory(item);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(name);
  }
  return list;
}

function scryptAsync(password, salt, params) {
  return new Promise((resolve, reject) => {
    const maxmem = 128 * params.N * params.r + 1024 * 1024;
    crypto.scrypt(String(password), salt, params.keyLength, { N: params.N, r: params.r, p: params.p, maxmem }, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
}

function damagedVault() {
  return new AiError('damaged_vault', 'The password vault file is damaged. Restore a copy of vault.json from a backup, or delete it to start a new vault.');
}

function badMasterPassword() {
  return new AiError('bad_password', 'The master password is not correct. Try again.');
}

function invalidBackup() {
  return new AiError('invalid_backup', 'That file is not a password vault backup. Choose a vault.json file saved with "Back up vault".');
}

/** Seal a vault object with an already derived key. Returns the JSON-safe vault file data. */
function sealVault(vault, key, salt) {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  const data = Buffer.concat([cipher.update(JSON.stringify(vault), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    version: VAULT_VERSION,
    kdf: 'scrypt',
    kdfParams: { N: KDF.N, r: KDF.r, p: KDF.p, keyLength: KDF.keyLength, salt: Buffer.from(salt).toString('base64') },
    cipher: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: data.toString('base64'),
  };
}

// Accept only the exact format this version writes. A damaged or edited file
// cannot make scrypt use huge memory or another algorithm.
function readKdfParams(data) {
  const kdfParams = data && data.kdfParams;
  const valid =
    data &&
    data.version === VAULT_VERSION &&
    data.kdf === 'scrypt' &&
    data.cipher === 'aes-256-gcm' &&
    kdfParams &&
    kdfParams.N === KDF.N &&
    kdfParams.r === KDF.r &&
    kdfParams.p === KDF.p &&
    kdfParams.keyLength === KDF.keyLength &&
    typeof kdfParams.salt === 'string' &&
    typeof data.iv === 'string' &&
    typeof data.tag === 'string' &&
    typeof data.data === 'string';
  if (!valid) throw damagedVault();
  const salt = Buffer.from(kdfParams.salt, 'base64');
  const iv = Buffer.from(data.iv, 'base64');
  const tag = Buffer.from(data.tag, 'base64');
  if (salt.length < 8 || iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw damagedVault();
  return { salt, iv, tag };
}

/**
 * Open vault file data with a master password.
 * Returns { vault, key, salt }. The caller must zero key when done.
 */
async function openVault(data, password) {
  const { salt, iv, tag } = readKdfParams(data);
  const key = await scryptAsync(password, salt, KDF);
  let plain;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
    decipher.setAuthTag(tag);
    plain = Buffer.concat([decipher.update(Buffer.from(data.data, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    key.fill(0);
    throw badMasterPassword();
  }
  let vault;
  try {
    vault = JSON.parse(plain);
  } catch {
    key.fill(0);
    throw damagedVault();
  }
  if (!vault || typeof vault !== 'object' || !Array.isArray(vault.entries)) {
    key.fill(0);
    throw damagedVault();
  }
  const opened = { version: VAULT_VERSION, entries: vault.entries };
  if (Array.isArray(vault.categories)) opened.categories = normalizeCategories(vault.categories);
  return { vault: opened, key, salt };
}

/** Encrypt a vault object with a master password and a new random salt. For tests and tools. */
async function encryptVault(vault, password) {
  const salt = crypto.randomBytes(SALT_BYTES);
  const key = await scryptAsync(password, salt, KDF);
  try {
    return sealVault(vault, key, salt);
  } finally {
    key.fill(0);
  }
}

/** Decrypt vault file data with a master password and return the vault object. For tests and tools. */
async function decryptVault(data, password) {
  const opened = await openVault(data, password);
  try {
    return opened.vault;
  } finally {
    opened.key.fill(0);
  }
}

function normalizeEntry(input) {
  const source = input && typeof input === 'object' ? input : {};
  const title = cleanText(source.title, MAX_LENGTHS.title);
  if (!title) throw new AiError('empty_title', 'Write a name for the password entry first.');
  const password = typeof source.password === 'string' ? source.password : '';
  if (!password) throw new AiError('empty_password', 'Write or generate a password first.');
  if (password.length > MAX_LENGTHS.password) {
    throw new AiError('error', `The password is too long. Keep it under ${MAX_LENGTHS.password} characters.`);
  }
  return {
    title,
    category: cleanCategory(source.category),
    url: cleanText(source.url, MAX_LENGTHS.url),
    username: cleanText(source.username, MAX_LENGTHS.username),
    password,
    notes: cleanText(source.notes, MAX_LENGTHS.notes),
  };
}

function summaryOf(entry) {
  return {
    id: entry.id,
    title: entry.title,
    category: entry.category || '',
    url: entry.url,
    username: entry.username,
    hasNotes: Boolean(entry.notes),
  };
}

/**
 * Create the password store. The vault file is read and written here; the
 * unlocked state stays in memory. After idleMs without use, the vault locks.
 */
function createPasswordStore({ vaultFile, idleMs = DEFAULT_IDLE_MS } = {}) {
  if (!vaultFile) throw new Error('vaultFile is required');

  let session = null; // { key, entries, categories, salt, timer }

  function clearSession() {
    if (!session) return;
    if (session.timer) clearTimeout(session.timer);
    if (Buffer.isBuffer(session.key)) session.key.fill(0);
    session = null;
  }

  function touch() {
    if (!session) return;
    if (session.timer) clearTimeout(session.timer);
    if (idleMs > 0) {
      session.timer = setTimeout(() => clearSession(), idleMs);
      if (typeof session.timer.unref === 'function') session.timer.unref();
    }
  }

  function requireUnlocked() {
    if (!session) {
      throw new AiError('locked', 'The password vault is locked. Enter the master password to open it.');
    }
    touch();
    return session;
  }

  async function fileExists() {
    try {
      await fs.access(vaultFile);
      return true;
    } catch {
      return false;
    }
  }

  async function readVaultFile() {
    let text;
    try {
      text = await fs.readFile(vaultFile, 'utf8');
    } catch (err) {
      if (err && err.code === 'ENOENT') return null;
      throw new AiError('error', 'Could not read the password vault file. Check that the disk is connected and try again.');
    }
    try {
      return JSON.parse(text);
    } catch {
      throw damagedVault();
    }
  }

  async function writeVaultFile(sealed) {
    try {
      await fs.mkdir(path.dirname(vaultFile), { recursive: true });
      const tmp = `${vaultFile}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(sealed, null, 2), { encoding: 'utf8', mode: 0o600 });
      await fs.rename(tmp, vaultFile);
    } catch {
      throw new AiError('save_failed', 'Could not save the password vault. Check that the disk has free space and try again.');
    }
  }

  async function saveVault(current, entries, categories) {
    const sealed = sealVault({ version: VAULT_VERSION, entries, categories }, current.key, current.salt);
    await writeVaultFile(sealed);
    if (session === current) {
      current.entries = entries;
      current.categories = categories;
    }
  }

  async function status() {
    return { exists: await fileExists(), unlocked: Boolean(session), vaultPath: vaultFile };
  }

  async function setup({ password } = {}) {
    const master = typeof password === 'string' ? password : '';
    if (master.length < MIN_MASTER_LENGTH || !master.trim()) {
      throw new AiError('weak_password', `Use at least ${MIN_MASTER_LENGTH} characters for the master password.`);
    }
    if (await fileExists()) {
      throw new AiError('vault_exists', 'A password vault already exists. Unlock it with the master password.');
    }
    const salt = crypto.randomBytes(SALT_BYTES);
    const key = await scryptAsync(master, salt, KDF);
    const entries = [];
    const categories = [];
    try {
      await writeVaultFile(sealVault({ version: VAULT_VERSION, entries, categories }, key, salt));
    } catch (err) {
      key.fill(0);
      throw err;
    }
    clearSession();
    session = { key, entries, categories, salt, timer: null };
    touch();
    return status();
  }

  async function unlock(password) {
    const master = typeof password === 'string' ? password : '';
    if (!master) throw new AiError('empty_password', 'Write the master password first.');
    const data = await readVaultFile();
    if (!data) throw new AiError('no_vault', 'No password vault exists yet. Create one first.');
    const opened = await openVault(data, master);
    clearSession();
    session = { key: opened.key, entries: opened.vault.entries, categories: opened.vault.categories || [], salt: opened.salt, timer: null };
    touch();
    return status();
  }

  async function lock() {
    clearSession();
    return status();
  }

  function list() {
    const current = requireUnlocked();
    return current.entries.map(summaryOf).sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
  }

  function open(id) {
    const current = requireUnlocked();
    const entry = current.entries.find((item) => item.id === id);
    if (!entry) throw new AiError('not_found', 'That password entry was not found. It may have been deleted.');
    return { ...entry };
  }

  async function add(input) {
    const current = requireUnlocked();
    const fields = normalizeEntry(input);
    if (fields.category && !current.categories.includes(fields.category)) {
      throw new AiError('error', 'That category no longer exists. Choose another category.');
    }
    const entry = { id: crypto.randomBytes(8).toString('hex'), ...fields };
    await saveVault(current, current.entries.concat([entry]), current.categories);
    return { ...entry };
  }

  async function update(id, input) {
    const current = requireUnlocked();
    const index = current.entries.findIndex((item) => item.id === id);
    if (index < 0) throw new AiError('not_found', 'That password entry was not found. It may have been deleted.');
    const fields = normalizeEntry(input);
    const existing = current.entries[index];
    if (fields.category && !current.categories.includes(fields.category) && fields.category !== existing.category) {
      throw new AiError('error', 'That category no longer exists. Choose another category.');
    }
    const entry = { ...existing, ...fields, id };
    const entries = current.entries.slice();
    entries[index] = entry;
    await saveVault(current, entries, current.categories);
    return { ...entry };
  }

  async function remove(id) {
    const current = requireUnlocked();
    if (!current.entries.some((item) => item.id === id)) {
      throw new AiError('not_found', 'That password entry was not found. It may have been deleted.');
    }
    await saveVault(current, current.entries.filter((item) => item.id !== id), current.categories);
    return { id };
  }

  // ---------- Categories (separate from the guide categories) ----------

  function listCategories() {
    return requireUnlocked().categories.slice();
  }

  async function addCategory({ name } = {}) {
    const current = requireUnlocked();
    const clean = cleanCategoryName(name);
    if (current.categories.some((item) => item.toLowerCase() === clean.toLowerCase())) {
      throw new AiError('error', `The category "${clean}" already exists.`);
    }
    const categories = current.categories.concat([clean]);
    await saveVault(current, current.entries, categories);
    return categories.slice();
  }

  async function renameCategory({ from, to } = {}) {
    const current = requireUnlocked();
    const oldName = cleanCategory(from);
    const newName = cleanCategoryName(to);
    const index = current.categories.indexOf(oldName);
    if (index < 0) throw new AiError('not_found', 'That category could not be found. It may have been deleted.');
    if (current.categories.some((item, i) => i !== index && item.toLowerCase() === newName.toLowerCase())) {
      throw new AiError('error', `The category "${newName}" already exists.`);
    }
    if (oldName === newName) return current.categories.slice();
    const categories = current.categories.slice();
    categories[index] = newName;
    const entries = current.entries.map((entry) =>
      entry.category === oldName ? { ...entry, category: newName } : entry
    );
    await saveVault(current, entries, categories);
    return categories.slice();
  }

  async function deleteCategory({ name } = {}) {
    const current = requireUnlocked();
    const target = cleanCategory(name);
    if (!current.categories.includes(target)) {
      throw new AiError('not_found', 'That category could not be found. It may have been deleted.');
    }
    const categories = current.categories.filter((item) => item !== target);
    const entries = current.entries.map((entry) =>
      entry.category === target ? { ...entry, category: '' } : entry
    );
    await saveVault(current, entries, categories);
    return categories.slice();
  }

  async function setCategory({ id, category } = {}) {
    const current = requireUnlocked();
    const clean = cleanCategory(category);
    if (clean && !current.categories.includes(clean)) {
      throw new AiError('error', 'That category no longer exists. Choose another category.');
    }
    const index = current.entries.findIndex((item) => item.id === id);
    if (index < 0) throw new AiError('not_found', 'That password entry was not found. It may have been deleted.');
    const entries = current.entries.slice();
    entries[index] = { ...entries[index], category: clean };
    await saveVault(current, entries, current.categories);
    return { ...entries[index] };
  }

  // Encrypt the vault again with a new master password. The current master
  // password is checked first. The old key is kept until the new file is saved.
  async function changeMasterPassword(currentPassword, newPassword) {
    const current = requireUnlocked();
    const oldPassword = typeof currentPassword === 'string' ? currentPassword : '';
    const next = typeof newPassword === 'string' ? newPassword : '';
    if (!oldPassword) throw new AiError('empty_password', 'Write the current master password first.');
    if (next.length < MIN_MASTER_LENGTH || !next.trim()) {
      throw new AiError('weak_password', 'Use at least 8 characters for the new master password.');
    }
    const derived = await scryptAsync(oldPassword, current.salt, KDF);
    const matches = session === current && derived.length === current.key.length && crypto.timingSafeEqual(derived, current.key);
    derived.fill(0);
    if (!matches) throw new AiError('bad_password', 'The current master password is not correct.');
    if (next === oldPassword) {
      throw new AiError('same_password', 'The new master password must be different from the current one.');
    }
    const salt = crypto.randomBytes(SALT_BYTES);
    const key = await scryptAsync(next, salt, KDF);
    if (session !== current) {
      key.fill(0);
      throw new AiError('locked', 'The password vault is locked. Enter the master password to open it.');
    }
    try {
      await writeVaultFile(sealVault({ version: VAULT_VERSION, entries: current.entries, categories: current.categories }, key, salt));
    } catch (err) {
      key.fill(0);
      throw err;
    }
    if (session === current) {
      current.key.fill(0);
      current.key = key;
      current.salt = salt;
      touch();
    } else {
      key.fill(0);
    }
    return status();
  }

  // Copy the encrypted vault file to a backup file. The vault can be locked.
  async function backupTo(targetPath) {
    if (!(await fileExists())) throw new AiError('no_vault', 'No password vault exists yet. Create one first.');
    try {
      const data = await fs.readFile(vaultFile);
      await fs.mkdir(path.dirname(targetPath), { recursive: true });
      const tmp = `${targetPath}.tmp`;
      await fs.writeFile(tmp, data, { mode: 0o600 });
      await fs.rename(tmp, targetPath);
    } catch {
      throw new AiError('backup_failed', 'Could not save the backup. Check the folder and try again.');
    }
    return { path: targetPath };
  }

  // Replace the vault file with a backup. The vault is locked afterwards, because
  // the backup can have another master password.
  async function restoreFrom(sourcePath) {
    let data;
    try {
      data = JSON.parse(await fs.readFile(sourcePath, 'utf8'));
    } catch {
      throw invalidBackup();
    }
    try {
      readKdfParams(data);
    } catch {
      throw invalidBackup();
    }
    await writeVaultFile(data);
    clearSession();
    return status();
  }

  return {
    status,
    setup,
    unlock,
    lock,
    list,
    open,
    add,
    update,
    remove,
    listCategories,
    addCategory,
    renameCategory,
    deleteCategory,
    setCategory,
    changeMasterPassword,
    backupTo,
    restoreFrom,
  };
}

/** Make a random 16-character password with at least one letter, digit and symbol. */
function generatePassword() {
  const chars = GENERATOR_SETS.map((set) => set[crypto.randomInt(0, set.length)]);
  const pool = GENERATOR_SETS.join('');
  while (chars.length < PASSWORD_LENGTH) chars.push(pool[crypto.randomInt(0, pool.length)]);
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }
  return chars.join('');
}

module.exports = { createPasswordStore, generatePassword, encryptVault, decryptVault };
