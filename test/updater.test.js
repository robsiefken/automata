'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const {
  RELEASES_API,
  compareVersions,
  createUpdater,
  downloadToFile,
} = require('../src/main/updater');

function release(version, exeBytes) {
  const tag = `v${version}`;
  const digest = exeBytes ? crypto.createHash('sha256').update(exeBytes).digest('hex') : '';
  return {
    tag_name: tag,
    html_url: `https://github.com/robsiefken/automata/releases/tag/${tag}`,
    body: 'Bug fixes.',
    published_at: '2026-12-30T12:00:00Z',
    assets: [
      {
        name: `Automata-${version}-win-x64.zip`,
        size: 999,
        browser_download_url: `https://github.com/robsiefken/automata/releases/download/${tag}/Automata-${version}-win-x64.zip`,
        digest: '',
      },
      {
        name: `Automata-${version}-win-x64-portable.exe`,
        size: exeBytes ? exeBytes.length : 123,
        browser_download_url: `https://github.com/robsiefken/automata/releases/download/${tag}/Automata-${version}-win-x64-portable.exe`,
        digest: digest ? `sha256:${digest}` : '',
      },
    ],
  };
}

async function tempDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'automata-update-'));
}

test('updater: version compare and normalisation', () => {
  assert.equal(compareVersions('1.6.5', '1.6.4'), 1);
  assert.equal(compareVersions('v1.6.4', '1.6.4'), 0);
  assert.equal(compareVersions('1.6.10', '1.6.9'), 1);
  assert.equal(compareVersions('1.6.4', '1.6.4.1'), -1);
  assert.equal(compareVersions('2.0', '1.9.9'), 1);
});

test('updater: check picks the portable exe and reports a newer version', async () => {
  const dir = await tempDir();
  try {
    const targetExe = path.join(dir, 'Automata.exe');
    await fs.writeFile(targetExe, 'old app');
    let requested = '';
    const updater = createUpdater({
      dirs: { dataDir: path.join(dir, 'AutomataData') },
      currentVersion: '1.6.4',
      platform: 'win32',
      isPackaged: true,
      execPath: targetExe,
      env: {},
      fetchJson: async (url) => {
        requested = url;
        return release('1.6.5');
      },
    });

    const info = await updater.check();
    assert.equal(requested, RELEASES_API);
    assert.equal(info.currentVersion, '1.6.4');
    assert.equal(info.latestVersion, '1.6.5');
    assert.equal(info.available, true);
    assert.equal(info.asset.name, 'Automata-1.6.5-win-x64-portable.exe');
    assert.equal(info.supported, true);
    assert.equal(info.releaseUrl, 'https://github.com/robsiefken/automata/releases/tag/v1.6.5');
    assert.equal(updater.targetInfo().targetExe, targetExe);

    const same = createUpdater({
      dirs: { dataDir: path.join(dir, 'AutomataData') },
      currentVersion: '1.6.5',
      platform: 'win32',
      isPackaged: true,
      execPath: targetExe,
      env: {},
      fetchJson: async () => release('1.6.5'),
    });
    const current = await same.check();
    assert.equal(current.available, false);
    assert.equal(current.currentVersion, '1.6.5');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('updater: check gives clear errors for network and bad release data', async () => {
  const dir = await tempDir();
  try {
    const targetExe = path.join(dir, 'Automata.exe');
    await fs.writeFile(targetExe, 'old app');
    const base = {
      dirs: { dataDir: path.join(dir, 'AutomataData') },
      currentVersion: '1.6.4',
      platform: 'win32',
      isPackaged: true,
      execPath: targetExe,
      env: {},
    };
    const down = createUpdater({
      ...base,
      fetchJson: async () => {
        throw new Error('offline');
      },
    });
    await assert.rejects(
      () => down.check(),
      (err) => err.code === 'network_error' && /Could not reach GitHub/.test(err.message)
    );
    const empty = createUpdater({ ...base, fetchJson: async () => ({}) });
    await assert.rejects(() => empty.check(), (err) => err.code === 'update_error');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('updater: install downloads, verifies, writes a helper script and schedules quit', async () => {
  const dir = await tempDir();
  try {
    const dataDir = path.join(dir, 'AutomataData');
    const targetExe = path.join(dir, 'Automata.exe');
    const exeBytes = Buffer.from('MZ-fake-new-app');
    await fs.writeFile(targetExe, 'old app');
    const updatesDir = path.join(dataDir, 'updates');
    await fs.mkdir(updatesDir, { recursive: true });
    await fs.writeFile(path.join(updatesDir, 'Automata-1.6.3-win-x64-portable.exe'), 'old download');

    const spawnCalls = [];
    const scheduled = [];
    const quits = [];
    const updater = createUpdater({
      dirs: { dataDir },
      currentVersion: '1.6.4',
      platform: 'win32',
      isPackaged: true,
      execPath: path.join(dir, 'Temp', 'Automata.exe'),
      env: { PORTABLE_EXECUTABLE_FILE: targetExe },
      fetchJson: async () => release('1.6.5', exeBytes),
      download: async (url, dest) => {
        await fs.writeFile(dest, exeBytes);
        return { size: exeBytes.length, sha256: crypto.createHash('sha256').update(exeBytes).digest('hex') };
      },
      spawnProcess: (command, args, options) => {
        spawnCalls.push({ command, args, options });
        return { unref() {} };
      },
      scheduleQuit: (fn) => scheduled.push(fn),
      quit: () => quits.push(true),
    });

    const res = await updater.install();
    assert.equal(res.started, true);
    assert.equal(res.currentVersion, '1.6.4');
    assert.equal(res.latestVersion, '1.6.5');

    const downloaded = path.join(updatesDir, 'Automata-1.6.5-win-x64-portable.exe');
    assert.deepEqual(await fs.readFile(downloaded), exeBytes);
    await assert.rejects(() => fs.access(path.join(updatesDir, 'Automata-1.6.3-win-x64-portable.exe')));
    await assert.rejects(() => fs.access(`${downloaded}.part`));

    const scriptPath = path.join(updatesDir, 'apply-update.ps1');
    const script = await fs.readFile(scriptPath, 'utf8');
    assert.ok(script.includes(`$pidToWait = ${process.pid}`));
    assert.match(script, /Wait-Process -Id \$pidToWait/);
    assert.ok(script.includes(targetExe.replace(/'/g, "''")));
    assert.ok(script.includes(downloaded.replace(/'/g, "''")));
    assert.ok(script.includes(path.join(updatesDir, 'Automata-previous.exe').replace(/'/g, "''")));
    assert.match(script, /Start-Process -FilePath \$target -WorkingDirectory \$targetDir/);

    assert.equal(spawnCalls.length, 1);
    assert.equal(spawnCalls[0].command, 'powershell.exe');
    assert.ok(spawnCalls[0].args.includes('-File'));
    assert.equal(spawnCalls[0].args[spawnCalls[0].args.length - 1], scriptPath);
    assert.equal(spawnCalls[0].options.detached, true);
    assert.equal(scheduled.length, 1);
    assert.deepEqual(quits, []);
    scheduled[0]();
    assert.deepEqual(quits, [true]);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('updater: install refuses a damaged update and unsupported or current builds', async () => {
  const dir = await tempDir();
  try {
    const dataDir = path.join(dir, 'AutomataData');
    const targetExe = path.join(dir, 'Automata.exe');
    await fs.writeFile(targetExe, 'old app');
    const exeBytes = Buffer.from('MZ-fake-new-app');
    const base = {
      dirs: { dataDir },
      currentVersion: '1.6.4',
      platform: 'win32',
      isPackaged: true,
      execPath: targetExe,
      env: { PORTABLE_EXECUTABLE_FILE: targetExe },
    };

    let spawned = 0;
    const damaged = createUpdater({
      ...base,
      fetchJson: async () => release('1.6.5', exeBytes),
      download: async (url, dest) => {
        await fs.writeFile(dest, exeBytes);
        return { size: exeBytes.length, sha256: '0'.repeat(64) };
      },
      spawnProcess: () => {
        spawned += 1;
        return { unref() {} };
      },
      scheduleQuit: () => {},
    });
    await assert.rejects(() => damaged.install(), (err) => err.code === 'update_error' && /damaged/.test(err.message));
    assert.equal(spawned, 0);
    await assert.rejects(() => fs.access(path.join(dataDir, 'updates', 'Automata-1.6.5-win-x64-portable.exe')));

    const latest = createUpdater({ ...base, fetchJson: async () => release('1.6.4'), spawnProcess: () => ({ unref() {} }) });
    await assert.rejects(() => latest.install(), (err) => err.code === 'up_to_date');

    const linux = createUpdater({ ...base, platform: 'linux', fetchJson: async () => release('1.6.5') });
    const linuxCheck = await linux.check();
    assert.equal(linuxCheck.available, true);
    assert.equal(linuxCheck.supported, false);
    assert.match(linuxCheck.reason, /Windows/);
    await assert.rejects(() => linux.install(), (err) => err.code === 'update_unsupported');

    const dev = createUpdater({ ...base, isPackaged: false, fetchJson: async () => release('1.6.5') });
    assert.equal(dev.targetInfo().supported, false);
    assert.match(dev.targetInfo().reason, /built Automata app/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('updater: downloadToFile follows redirects and reports errors and hash', async () => {
  const payload = Buffer.from(`MZ${'x'.repeat(300)}`);
  const server = http.createServer((req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: '/file.exe' });
      res.end();
    } else if (req.url === '/file.exe') {
      res.writeHead(200, { 'Content-Length': String(payload.length) });
      res.end(payload);
    } else {
      res.writeHead(404);
      res.end('no');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const dir = await tempDir();
  try {
    const dest = path.join(dir, 'update.exe');
    const result = await downloadToFile(`http://127.0.0.1:${port}/redirect`, dest);
    assert.equal(result.size, payload.length);
    assert.equal(result.sha256, crypto.createHash('sha256').update(payload).digest('hex'));
    assert.deepEqual(await fs.readFile(dest), payload);

    await assert.rejects(
      () => downloadToFile(`http://127.0.0.1:${port}/missing.exe`, path.join(dir, 'bad.exe')),
      (err) => err.code === 'update_error' && /HTTP 404/.test(err.message)
    );
  } finally {
    server.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
