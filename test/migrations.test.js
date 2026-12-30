'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { migrateData, readDataVersion, CURRENT_DATA_VERSION, VERSION_FILE } = require('../src/main/migrations');
const { DEFAULT_SETTINGS } = require('../src/main/settings');

async function tempDataDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'automata-migrate-'));
}

test('migrations: fresh folder gets a data version file and no extra files', async () => {
  const dataDir = await tempDataDir();
  try {
    const res = await migrateData({ dataDir, now: () => new Date('2026-12-30T12:00:00.000Z') });
    assert.equal(res.from, 0);
    assert.equal(res.to, CURRENT_DATA_VERSION);
    assert.equal(res.migrated, true);
    assert.deepEqual(res.applied, [1]);
    assert.equal(res.backupDir, '');
    const version = JSON.parse(await fs.readFile(path.join(dataDir, VERSION_FILE), 'utf8'));
    assert.equal(version.version, CURRENT_DATA_VERSION);
    await assert.rejects(() => fs.access(path.join(dataDir, 'settings.json')));

    const again = await migrateData({ dataDir });
    assert.equal(again.migrated, false);
    assert.deepEqual(again.applied, []);
    assert.equal(again.to, CURRENT_DATA_VERSION);
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('migrations: version 1 backs up and normalizes old settings and guide categories', async () => {
  const dataDir = await tempDataDir();
  const guidesDir = path.join(dataDir, 'Guides');
  await fs.mkdir(guidesDir, { recursive: true });
  try {
    const oldSettings = {
      provider: 'openai',
      openai: { apiKey: ' sk-test ', chatModel: '' },
      extra: 'drop me',
    };
    const oldCategories = [' Work ', 'work', '', 'Personal   life', 'x'.repeat(70)];
    await fs.writeFile(path.join(dataDir, 'settings.json'), JSON.stringify(oldSettings, null, 2));
    await fs.writeFile(path.join(guidesDir, 'categories.json'), JSON.stringify(oldCategories));

    const res = await migrateData({ dataDir, now: () => new Date('2026-12-30T12:00:00.000Z') });
    assert.equal(res.migrated, true);
    assert.deepEqual(res.applied, [1]);
    assert.ok(res.backupDir);

    const backupSettings = JSON.parse(await fs.readFile(path.join(res.backupDir, 'settings.json'), 'utf8'));
    assert.deepEqual(backupSettings, oldSettings);
    const backupCategories = JSON.parse(
      await fs.readFile(path.join(res.backupDir, 'Guides', 'categories.json'), 'utf8')
    );
    assert.deepEqual(backupCategories, oldCategories);

    const settings = JSON.parse(await fs.readFile(path.join(dataDir, 'settings.json'), 'utf8'));
    assert.equal(settings.provider, 'openai');
    assert.equal(settings.openai.apiKey, 'sk-test');
    assert.equal(settings.openai.chatModel, DEFAULT_SETTINGS.openai.chatModel);
    assert.equal(settings.gemini.imageModel, DEFAULT_SETTINGS.gemini.imageModel);
    assert.equal(settings.voice.language, 'en');
    assert.equal('extra' in settings, false);

    const categories = JSON.parse(await fs.readFile(path.join(guidesDir, 'categories.json'), 'utf8'));
    assert.deepEqual(categories.categories, ['Work', 'Personal life', 'x'.repeat(60)]);
    assert.equal(await readDataVersion(dataDir), CURRENT_DATA_VERSION);
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('migrations: a version file that cannot be written gives a warning and does not throw', async () => {
  const dataDir = await tempDataDir();
  try {
    // Make data-version.json a folder so the version file cannot be written,
    // even when the test runs as root.
    await fs.mkdir(path.join(dataDir, VERSION_FILE));
    const res = await migrateData({ dataDir });
    assert.equal(res.from, 0);
    assert.equal(res.migrated, true);
    assert.deepEqual(res.applied, [1]);
    assert.equal(res.warnings.length, 1);
    assert.match(res.warnings[0], /version file/i);
    assert.equal(await readDataVersion(dataDir), 0);
    assert.equal(await fs.readFile(path.join(dataDir, `${VERSION_FILE}.tmp`), 'utf8').catch(() => null), null);
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test(
  'migrations: a read-only data folder gives a warning and does not throw',
  { skip: typeof process.getuid === 'function' && process.getuid() === 0 ? 'root ignores folder permissions' : false },
  async () => {
    const dataDir = await tempDataDir();
    try {
      await fs.writeFile(path.join(dataDir, 'settings.json'), JSON.stringify({ provider: 'openai' }));
      await fs.chmod(dataDir, 0o555);
      const res = await migrateData({ dataDir });
      assert.equal(res.migrated, false);
      assert.equal(res.warnings.length, 1);
      assert.match(res.warnings[0], /backup/i);
    } finally {
      await fs.chmod(dataDir, 0o755);
      await fs.rm(dataDir, { recursive: true, force: true });
    }
  }
);

test('migrations: broken files stay as they are and a newer data version is refused', async () => {
  const dataDir = await tempDataDir();
  try {
    await fs.writeFile(path.join(dataDir, 'settings.json'), '{ broken');
    const res = await migrateData({ dataDir });
    assert.equal(res.migrated, true);
    assert.equal(await fs.readFile(path.join(dataDir, 'settings.json'), 'utf8'), '{ broken');

    await fs.writeFile(path.join(dataDir, VERSION_FILE), JSON.stringify({ version: CURRENT_DATA_VERSION + 5 }));
    await assert.rejects(() => migrateData({ dataDir }), (err) => err.code === 'data_newer');
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
