'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { createPasswordStore, generatePassword, encryptVault, decryptVault } = require('../src/main/passwords');

const MASTER = 'correct horse battery';

async function tempVault() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'desk-passwords-'));
  return { dir, vaultFile: path.join(dir, 'AutomataData', 'Passwords', 'vault.json') };
}

test('passwords crypto: encrypt and decrypt round trip, wrong password fails', async () => {
  const input = {
    version: 1,
    entries: [{ id: 'a1', title: 'Email', url: 'https://example.se', username: 'rob', password: 'S3cret!', notes: 'work' }],
  };
  const sealed = await encryptVault(input, MASTER);
  assert.equal(sealed.version, 1);
  assert.equal(sealed.kdf, 'scrypt');
  assert.equal(sealed.cipher, 'aes-256-gcm');
  assert.equal(JSON.stringify(sealed).includes('S3cret!'), false);
  assert.equal(JSON.stringify(sealed).includes('Email'), false);

  const opened = await decryptVault(sealed, MASTER);
  assert.deepEqual(opened, input);

  await assert.rejects(() => decryptVault(sealed, 'wrong password'), (err) => err.code === 'bad_password');

  const tampered = { ...sealed, data: Buffer.from('tampered').toString('base64') };
  await assert.rejects(() => decryptVault(tampered, MASTER), (err) => err.code === 'bad_password');

  const broken = { version: 1, kdf: 'scrypt' };
  await assert.rejects(() => decryptVault(broken, MASTER), (err) => err.code === 'damaged_vault');
});

test('passwords crypto: same password gives different files (random salt and IV)', async () => {
  const vault = { version: 1, entries: [] };
  const first = await encryptVault(vault, MASTER);
  const second = await encryptVault(vault, MASTER);
  assert.notEqual(first.kdfParams.salt, second.kdfParams.salt);
  assert.notEqual(first.iv, second.iv);
  assert.notEqual(first.data, second.data);
});

test('passwords store: setup, add, list, open, update, delete, and unlock after restart', async () => {
  const { dir, vaultFile } = await tempVault();
  try {
    const store = createPasswordStore({ vaultFile });
    const before = await store.status();
    assert.equal(before.exists, false);
    assert.equal(before.unlocked, false);

    const after = await store.setup({ password: MASTER });
    assert.equal(after.exists, true);
    assert.equal(after.unlocked, true);

    const added = await store.add({ title: ' Email ', url: 'https://example.se', username: ' rob ', password: 'S3cret!', notes: ' work ' });
    assert.equal(added.title, 'Email');
    assert.equal(added.username, 'rob');
    assert.equal(added.password, 'S3cret!');
    assert.equal(added.notes, 'work');
    assert.ok(added.id);

    const bank = await store.add({ title: 'Bank', username: 'rob2', password: 'Bank-1234' });

    const listed = store.list();
    assert.deepEqual(listed.map((item) => item.title), ['Bank', 'Email']);
    assert.equal('password' in listed[0], false);
    assert.equal('notes' in listed[0], false);
    assert.equal(listed[1].hasNotes, true);

    const full = store.open(added.id);
    assert.equal(full.password, 'S3cret!');
    assert.equal(full.notes, 'work');

    const updated = await store.update(added.id, { title: 'Work email', url: 'https://mail.example.se', username: 'rob', password: 'New-Pass-9', notes: '' });
    assert.equal(updated.title, 'Work email');
    assert.equal(updated.password, 'New-Pass-9');
    assert.equal(updated.notes, '');
    assert.equal(store.open(added.id).password, 'New-Pass-9');

    await store.remove(added.id);
    assert.equal(store.list().length, 1);
    await assert.rejects(() => store.remove('missing'), (err) => err.code === 'not_found');

    // The file on disk holds no plain text.
    const text = await fs.readFile(vaultFile, 'utf8');
    assert.equal(text.includes('Bank'), false);
    assert.equal(text.includes('Bank-1234'), false);
    assert.equal(text.includes(MASTER), false);

    // Lock, then open again with the master password from a new store (app restart).
    const locked = await store.lock();
    assert.equal(locked.unlocked, false);
    assert.throws(() => store.list(), (err) => err.code === 'locked');
    await assert.rejects(() => store.unlock('not the password'), (err) => err.code === 'bad_password');
    const reopened = await store.unlock(MASTER);
    assert.equal(reopened.unlocked, true);
    assert.equal(store.list().length, 1);
    assert.equal(store.open(bank.id).password, 'Bank-1234');

    const other = createPasswordStore({ vaultFile });
    await other.unlock(MASTER);
    assert.equal(other.list().length, 1);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('passwords store: categories are separate, survive lock, and move or clear entries', async () => {
  const { dir, vaultFile } = await tempVault();
  try {
    const store = createPasswordStore({ vaultFile });
    await store.setup({ password: MASTER });
    assert.deepEqual(store.listCategories(), []);

    await assert.rejects(() => store.addCategory({ name: '   ' }), (err) => err.code === 'error');
    assert.deepEqual(await store.addCategory({ name: '  Work   team  ' }), ['Work team']);
    await assert.rejects(() => store.addCategory({ name: 'work TEAM' }), (err) => err.code === 'error');
    assert.deepEqual(await store.addCategory({ name: 'Personal' }), ['Work team', 'Personal']);

    const email = await store.add({ title: 'Email', category: 'Work team', username: 'rob', password: 'S3cret!' });
    assert.equal(email.category, 'Work team');
    const bank = await store.add({ title: 'Bank', password: 'Bank-1234' });
    assert.equal(bank.category, '');
    await assert.rejects(
      () => store.add({ title: 'Other', category: 'Missing', password: 'x' }),
      (err) => err.code === 'error'
    );

    // The summary has the category, and a category change is saved in the vault.
    assert.equal(store.list().find((item) => item.id === email.id).category, 'Work team');
    assert.equal((await store.setCategory({ id: email.id, category: 'Personal' })).category, 'Personal');
    assert.equal(store.open(email.id).category, 'Personal');
    await assert.rejects(() => store.setCategory({ id: email.id, category: 'Missing' }), (err) => err.code === 'error');
    await assert.rejects(() => store.setCategory({ id: 'missing', category: '' }), (err) => err.code === 'not_found');

    // Rename moves the entries and rejects empty, duplicate or missing names.
    await assert.rejects(() => store.renameCategory({ from: 'Personal', to: '  ' }), (err) => err.code === 'error');
    await assert.rejects(() => store.renameCategory({ from: 'Personal', to: 'work team' }), (err) => err.code === 'error');
    await assert.rejects(() => store.renameCategory({ from: 'Missing', to: 'Other' }), (err) => err.code === 'not_found');
    assert.deepEqual(await store.renameCategory({ from: 'Personal', to: '  Private   life  ' }), ['Work team', 'Private life']);
    assert.equal(store.open(email.id).category, 'Private life');

    // Delete clears the category from its entries.
    assert.deepEqual(await store.deleteCategory({ name: 'Work team' }), ['Private life']);
    await assert.rejects(() => store.deleteCategory({ name: 'Work team' }), (err) => err.code === 'not_found');
    assert.equal(store.open(email.id).category, 'Private life');
    assert.equal(store.open(bank.id).category, '');

    // Restore a category on an entry, then check that the categories survive lock and reload.
    await store.setCategory({ id: bank.id, category: 'Private life' });
    await store.lock();
    assert.throws(() => store.listCategories(), (err) => err.code === 'locked');
    await assert.rejects(() => store.addCategory({ name: 'New' }), (err) => err.code === 'locked');

    const reopened = createPasswordStore({ vaultFile });
    await reopened.unlock(MASTER);
    assert.deepEqual(reopened.listCategories(), ['Private life']);
    assert.equal(reopened.open(email.id).category, 'Private life');
    assert.equal(reopened.open(bank.id).category, 'Private life');

    // The category names are encrypted in the vault file.
    const text = await fs.readFile(vaultFile, 'utf8');
    assert.equal(text.includes('Private life'), false);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('passwords store: an old vault without categories opens with no categories', async () => {
  const { dir, vaultFile } = await tempVault();
  try {
    const sealed = await encryptVault({
      version: 1,
      entries: [{ id: 'a1', title: 'Email', url: '', username: 'rob', password: 'S3cret!', notes: '' }],
    }, MASTER);
    await fs.mkdir(path.dirname(vaultFile), { recursive: true });
    await fs.writeFile(vaultFile, JSON.stringify(sealed), 'utf8');
    const store = createPasswordStore({ vaultFile });
    await store.unlock(MASTER);
    assert.deepEqual(store.listCategories(), []);
    assert.equal(store.list()[0].category, '');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('passwords store: category edits through update, locked checks, and old vault cleanup', async () => {
  const { dir, vaultFile } = await tempVault();
  try {
    const store = createPasswordStore({ vaultFile });
    await store.setup({ password: MASTER });
    await store.addCategory({ name: 'Work' });
    const entry = await store.add({ title: 'Mail', category: 'Work', password: 'x' });

    // update rejects a missing category and can keep, move or clear the category.
    await assert.rejects(() => store.update(entry.id, { title: 'Mail', category: 'Missing', password: 'x' }), (err) => err.code === 'error');
    assert.equal((await store.update(entry.id, { title: 'Mail', category: 'Work', password: 'x' })).category, 'Work');
    assert.equal((await store.update(entry.id, { title: 'Mail', category: '', password: 'x' })).category, '');

    // All category changes need an unlocked vault.
    await store.lock();
    await assert.rejects(() => store.renameCategory({ from: 'Work', to: 'Job' }), (err) => err.code === 'locked');
    await assert.rejects(() => store.deleteCategory({ name: 'Work' }), (err) => err.code === 'locked');
    await assert.rejects(() => store.setCategory({ id: entry.id, category: 'Work' }), (err) => err.code === 'locked');

    // Old or damaged category lists are cleaned when the vault opens.
    const oldFile = path.join(dir, 'old', 'vault.json');
    const sealed = await encryptVault({
      version: 1,
      entries: [{ id: 'a1', title: 'Mail', category: 'Work', url: '', username: '', password: 'x', notes: '' }],
      categories: [' Work ', '', 'work', 42, 'Private   life', 'Private life'],
    }, MASTER);
    await fs.mkdir(path.dirname(oldFile), { recursive: true });
    await fs.writeFile(oldFile, JSON.stringify(sealed), 'utf8');
    const old = createPasswordStore({ vaultFile: oldFile });
    await old.unlock(MASTER);
    assert.deepEqual(old.listCategories(), ['Work', 'Private life']);
    assert.deepEqual(await old.addCategory({ name: 'New' }), ['Work', 'Private life', 'New']);
    await old.lock();
    await old.unlock(MASTER);
    assert.deepEqual(old.listCategories(), ['Work', 'Private life', 'New']);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('passwords store: categories survive a new master password and backup restore', async () => {
  const { dir, vaultFile } = await tempVault();
  try {
    const store = createPasswordStore({ vaultFile });
    await store.setup({ password: MASTER });
    await store.addCategory({ name: 'Work' });
    const entry = await store.add({ title: 'Mail', category: 'Work', password: 'x' });

    const NEW_MASTER = 'a brand new master';
    await store.changeMasterPassword(MASTER, NEW_MASTER);
    await store.lock();
    await store.unlock(NEW_MASTER);
    assert.deepEqual(store.listCategories(), ['Work']);
    assert.equal(store.open(entry.id).category, 'Work');

    const backupPath = path.join(dir, 'backup.json');
    await store.backupTo(backupPath);
    const other = createPasswordStore({ vaultFile: path.join(dir, 'other', 'vault.json') });
    await other.restoreFrom(backupPath);
    await other.unlock(NEW_MASTER);
    assert.deepEqual(other.listCategories(), ['Work']);
    assert.equal(other.open(entry.id).category, 'Work');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('passwords store: master password rules and existing vault', async () => {
  const { dir, vaultFile } = await tempVault();
  try {
    const store = createPasswordStore({ vaultFile });
    await assert.rejects(() => store.setup({ password: 'short' }), (err) => err.code === 'weak_password');
    await assert.rejects(() => store.setup({ password: '        ' }), (err) => err.code === 'weak_password');
    await assert.rejects(() => store.unlock(MASTER), (err) => err.code === 'no_vault');

    await store.setup({ password: MASTER });
    await store.lock();
    await assert.rejects(() => store.setup({ password: 'another password' }), (err) => err.code === 'vault_exists');
    await assert.rejects(() => store.unlock(''), (err) => err.code === 'empty_password');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('passwords store: entry rules, damaged file, save error, and auto-lock after idle time', async () => {
  const { dir, vaultFile } = await tempVault();
  try {
    const store = createPasswordStore({ vaultFile, idleMs: 300 });
    await store.setup({ password: MASTER });
    await assert.rejects(() => store.add({ title: '', password: 'x' }), (err) => err.code === 'empty_title');
    await assert.rejects(() => store.add({ title: 'No password', password: '' }), (err) => err.code === 'empty_password');
    const added = await store.add({ title: 'Keep', password: 'value' });

    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal((await store.status()).unlocked, false);
    assert.throws(() => store.list(), (err) => err.code === 'locked');
    await assert.rejects(() => store.add({ title: 'Late', password: 'x' }), (err) => err.code === 'locked');
    await store.unlock(MASTER);
    assert.equal(store.open(added.id).password, 'value');

    // A file in place of the Passwords folder gives a plain save error.
    await fs.writeFile(path.join(dir, 'blocked'), 'not a folder', 'utf8');
    const blocked = createPasswordStore({ vaultFile: path.join(dir, 'blocked', 'vault.json') });
    await assert.rejects(() => blocked.setup({ password: MASTER }), (err) => err.code === 'save_failed');

    await fs.writeFile(vaultFile, '{ not json', 'utf8');
    await assert.rejects(() => store.unlock(MASTER), (err) => err.code === 'damaged_vault');

    const wrong = JSON.stringify({ version: 1, kdf: 'scrypt', cipher: 'aes-256-gcm', kdfParams: { N: 4, r: 8, p: 1, keyLength: 32, salt: 'AAAA' }, iv: 'AAAA', tag: 'AAAA', data: 'AAAA' });
    await fs.writeFile(vaultFile, wrong, 'utf8');
    await assert.rejects(() => store.unlock(MASTER), (err) => err.code === 'damaged_vault');

    // Only this app's exact key settings are accepted (a huge N would use a lot of memory).
    const huge = JSON.stringify({ version: 1, kdf: 'scrypt', cipher: 'aes-256-gcm', kdfParams: { N: 1048576, r: 8, p: 1, keyLength: 32, salt: 'AAAA' }, iv: 'AAAA', tag: 'AAAA', data: 'AAAA' });
    await fs.writeFile(vaultFile, huge, 'utf8');
    await assert.rejects(() => store.unlock(MASTER), (err) => err.code === 'damaged_vault');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('passwords store: backup and restore', async () => {
  const { dir, vaultFile } = await tempVault();
  try {
    const store = createPasswordStore({ vaultFile });
    await assert.rejects(() => store.backupTo(path.join(dir, 'backup.json')), (err) => err.code === 'no_vault');

    await store.setup({ password: MASTER });
    await store.add({ title: 'First', password: 'one' });
    const backupPath = path.join(dir, 'backups', 'vault-copy.json');
    const made = await store.backupTo(backupPath);
    assert.equal(made.path, backupPath);
    assert.deepEqual(await fs.readFile(backupPath), await fs.readFile(vaultFile));

    // A backup works while the vault is locked.
    await store.lock();
    await fs.writeFile(path.join(dir, 'blocked-backup'), 'not a folder', 'utf8');
    await assert.rejects(() => store.backupTo(path.join(dir, 'blocked-backup', 'copy.json')), (err) => err.code === 'backup_failed');
    const lockedBackup = path.join(dir, 'backups', 'locked-copy.json');
    await store.backupTo(lockedBackup);
    assert.deepEqual(await fs.readFile(lockedBackup), await fs.readFile(backupPath));

    await store.unlock(MASTER);
    await store.add({ title: 'Second', password: 'two' });
    assert.equal(store.list().length, 2);

    // Restore into another vault location, as on a new computer.
    const otherFile = path.join(dir, 'new-computer', 'AutomataData', 'Passwords', 'vault.json');
    const other = createPasswordStore({ vaultFile: otherFile });
    const restored = await other.restoreFrom(backupPath);
    assert.equal(restored.exists, true);
    assert.equal(restored.unlocked, false);
    assert.throws(() => other.list(), (err) => err.code === 'locked');
    await other.unlock(MASTER);
    assert.deepEqual(other.list().map((item) => item.title), ['First']);
    assert.equal(other.open(other.list()[0].id).password, 'one');

    // Restore into the unlocked store replaces the entries and locks it.
    const replaced = await store.restoreFrom(backupPath);
    assert.equal(replaced.unlocked, false);
    await store.unlock(MASTER);
    assert.deepEqual(store.list().map((item) => item.title), ['First']);

    // Bad files are rejected and do not change the vault.
    const bad = path.join(dir, 'not-a-vault.json');
    await fs.writeFile(bad, '{ not json', 'utf8');
    await assert.rejects(() => store.restoreFrom(bad), (err) => err.code === 'invalid_backup');
    await assert.rejects(() => store.restoreFrom(path.join(dir, 'missing.json')), (err) => err.code === 'invalid_backup');
    await fs.writeFile(bad, JSON.stringify({ version: 1, kdf: 'nope' }), 'utf8');
    await assert.rejects(() => store.restoreFrom(bad), (err) => err.code === 'invalid_backup');
    assert.equal(store.list().length, 1);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('passwords store: change master password re-encrypts the vault', async () => {
  const { dir, vaultFile } = await tempVault();
  try {
    const store = createPasswordStore({ vaultFile });
    await store.setup({ password: MASTER });
    await store.add({ title: 'Email', username: 'rob', password: 'S3cret!' });

    await store.lock();
    await assert.rejects(() => store.changeMasterPassword(MASTER, 'new master password'), (err) => err.code === 'locked');
    await store.unlock(MASTER);
    const before = JSON.parse(await fs.readFile(vaultFile, 'utf8'));

    await assert.rejects(() => store.changeMasterPassword('', 'new master password'), (err) => err.code === 'empty_password');
    await assert.rejects(() => store.changeMasterPassword(MASTER, 'short'), (err) => err.code === 'weak_password');
    await assert.rejects(() => store.changeMasterPassword(MASTER, '        '), (err) => err.code === 'weak_password');
    await assert.rejects(() => store.changeMasterPassword('wrong password', 'new master password'), (err) => err.code === 'bad_password');
    await assert.rejects(() => store.changeMasterPassword(MASTER, MASTER), (err) => err.code === 'same_password');
    // After a failed change the entries stay readable and the file is unchanged.
    assert.equal(store.list().length, 1);
    assert.equal(await fs.readFile(vaultFile, 'utf8'), JSON.stringify(before, null, 2));

    const NEW_MASTER = 'a brand new master';
    const changed = await store.changeMasterPassword(MASTER, NEW_MASTER);
    assert.equal(changed.unlocked, true);
    assert.equal(store.list().length, 1);
    assert.equal(store.open(store.list()[0].id).password, 'S3cret!');

    const after = JSON.parse(await fs.readFile(vaultFile, 'utf8'));
    assert.notEqual(after.kdfParams.salt, before.kdfParams.salt);
    assert.notEqual(after.data, before.data);
    const text = await fs.readFile(vaultFile, 'utf8');
    assert.equal(text.includes(NEW_MASTER), false);
    assert.equal(text.includes('S3cret!'), false);

    // The old master password no longer opens the vault. The new one does.
    await store.lock();
    await assert.rejects(() => store.unlock(MASTER), (err) => err.code === 'bad_password');
    await store.unlock(NEW_MASTER);
    assert.equal(store.open(store.list()[0].id).password, 'S3cret!');

    const other = createPasswordStore({ vaultFile });
    await other.unlock(NEW_MASTER);
    assert.equal(other.list()[0].title, 'Email');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('passwords store: default vault path lives in the portable data folder', async () => {
  const { getAppDirs } = require('../src/main/paths');
  const dirs = getAppDirs({ isPackaged: true, execPath: '/usb/Automata/Automata.exe', env: {}, devRoot: '/dev/root' });
  assert.equal(dirs.passwordsDir, path.join('/usb/Automata', 'AutomataData', 'Passwords'));
  assert.equal(dirs.passwordVaultFile, path.join('/usb/Automata', 'AutomataData', 'Passwords', 'vault.json'));
});

test('passwords generator: 16 characters with a letter, digit and symbol, and different each time', () => {
  const first = generatePassword();
  assert.equal(first.length, 16);
  assert.match(first, /[a-z]/);
  assert.match(first, /[A-Z]/);
  assert.match(first, /[0-9]/);
  assert.match(first, /[^a-zA-Z0-9]/);

  const made = new Set();
  for (let i = 0; i < 20; i += 1) made.add(generatePassword());
  assert.ok(made.size > 15);
});
