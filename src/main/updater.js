'use strict';

// App updates from GitHub releases. The main process checks the public
// repository, downloads the Windows portable exe, checks its hash when GitHub
// supplies one, and starts a small PowerShell script. The script waits for
// Automata to close, replaces the app exe, and opens the new version.
// Data migrations run when the new version starts (see migrations.js).

const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { AiError } = require('./providers/errors');

const REPO = 'robsiefken/automata';
const RELEASES_API = `https://api.github.com/repos/${REPO}/releases/latest`;
const RELEASES_DOWNLOAD = `https://github.com/${REPO}/releases/download/`;
const REQUEST_TIMEOUT_MS = 30000;

function updateError(code, message) {
  return new AiError(code, message);
}

function normalizeVersion(value) {
  const match = String(value || '')
    .trim()
    .match(/^v?(\d+(?:\.\d+){0,3})/i);
  return match ? match[1] : '';
}

/** Compare two version strings. Returns 1 if a is newer, -1 if b is newer, 0 if equal. */
function compareVersions(a, b) {
  const left = normalizeVersion(a).split('.').map((part) => Number.parseInt(part, 10) || 0);
  const right = normalizeVersion(b).split('.').map((part) => Number.parseInt(part, 10) || 0);
  const count = Math.max(left.length, right.length);
  for (let i = 0; i < count; i += 1) {
    const x = left[i] || 0;
    const y = right[i] || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

function pickWindowsAsset(release) {
  const assets = Array.isArray(release && release.assets) ? release.assets : [];
  const asset = assets.find((item) => /-win-x64-portable\.exe$/i.test(String(item && item.name)));
  if (!asset) return null;
  return {
    name: String(asset.name),
    size: Number(asset.size) || 0,
    url: String(asset.browser_download_url || ''),
    digest: String(asset.digest || ''),
  };
}

async function requestBuffer(url, redirects = 5) {
  return new Promise((resolve, reject) => {
    let target;
    try {
      target = new URL(url);
    } catch {
      reject(new Error('bad_url'));
      return;
    }
    if (target.protocol !== 'https:') {
      reject(new Error('bad_url'));
      return;
    }
    const req = https.get(
      target,
      { headers: { 'User-Agent': 'Automata-Updater', Accept: 'application/vnd.github+json' } },
      (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
          res.resume();
          requestBuffer(new URL(res.headers.location, target).toString(), redirects - 1).then(resolve, reject);
          return;
        }
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve({ statusCode: res.statusCode || 0, body: Buffer.concat(chunks) }));
        res.on('error', reject);
      }
    );
    req.setTimeout(REQUEST_TIMEOUT_MS, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

async function getJson(url) {
  let res;
  try {
    res = await requestBuffer(url);
  } catch {
    throw updateError('network_error', 'Could not reach GitHub. Check the internet connection and try again.');
  }
  if (res.statusCode === 404) throw updateError('no_release', 'No published release was found on GitHub.');
  if (res.statusCode === 403 || res.statusCode === 429) {
    throw updateError('rate_limited', 'GitHub did not allow the version check now. Try again later.');
  }
  if (res.statusCode !== 200) throw updateError('update_error', `GitHub returned an error (HTTP ${res.statusCode}). Try again.`);
  try {
    return JSON.parse(res.body.toString('utf8'));
  } catch {
    throw updateError('update_error', 'GitHub returned an answer that could not be read. Try again.');
  }
}

/** Download a file and return { size, sha256 }. Follows redirects. */
function downloadToFile(url, dest, { redirects = 5 } = {}) {
  return new Promise((resolve, reject) => {
    let done = false;
    const finishError = (err) => {
      if (done) return;
      done = true;
      reject(err);
    };
    const attempt = (targetUrl, left) => {
      let target;
      try {
        target = new URL(targetUrl);
      } catch {
        finishError(updateError('update_error', 'The update download address is not valid.'));
        return;
      }
      if (target.protocol !== 'https:' && target.protocol !== 'http:') {
        finishError(updateError('update_error', 'The update download address is not valid.'));
        return;
      }
      const mod = target.protocol === 'http:' ? http : https;
      const req = mod.get(
        target,
        { headers: { 'User-Agent': 'Automata-Updater', Accept: 'application/octet-stream' } },
        (res) => {
          if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
            res.resume();
            if (left <= 0) {
              finishError(updateError('update_error', 'The update download went to too many places. Try again.'));
              return;
            }
            attempt(new URL(res.headers.location, target).toString(), left - 1);
            return;
          }
          if (res.statusCode !== 200) {
            res.resume();
            finishError(updateError('update_error', `The update could not be downloaded (HTTP ${res.statusCode}). Try again.`));
            return;
          }
          const expected = Number(res.headers['content-length'] || 0);
          const hash = crypto.createHash('sha256');
          let received = 0;
          const out = fsSync.createWriteStream(dest);
          const fail = () => {
            try {
              out.destroy();
            } catch {
              // Ignore cleanup errors.
            }
            res.destroy();
            finishError(updateError('update_error', 'The update download failed. Check the internet connection and try again.'));
          };
          res.on('data', (chunk) => {
            received += chunk.length;
            hash.update(chunk);
          });
          res.on('aborted', fail);
          res.on('error', fail);
          out.on('error', fail);
          out.on('finish', () => {
            if (done) return;
            if (expected && received !== expected) {
              finishError(updateError('update_error', 'The update download was not complete. Try again.'));
              return;
            }
            done = true;
            resolve({ size: received, sha256: hash.digest('hex') });
          });
          res.pipe(out);
        }
      );
      req.setTimeout(REQUEST_TIMEOUT_MS, () => {
        req.destroy(updateError('update_error', 'The update download timed out. Check the internet connection and try again.'));
      });
      req.on('error', (err) => {
        if (err && err.code === 'update_error') finishError(err);
        else finishError(updateError('update_error', 'The update download failed. Check the internet connection and try again.'));
      });
    };
    attempt(url, redirects);
  });
}

function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function buildApplyScript({ targetPath, sourcePath, backupPath, logPath, pid }) {
  const targetDir = path.dirname(targetPath);
  return `$target = ${psQuote(targetPath)}
$targetDir = ${psQuote(targetDir)}
$source = ${psQuote(sourcePath)}
$backup = ${psQuote(backupPath)}
$log = ${psQuote(logPath)}
$pidToWait = ${Number(pid) || 0}
Wait-Process -Id $pidToWait -Timeout 60 -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 700
$copied = $false
$lastError = 'The app file could not be replaced.'
for ($i = 0; $i -lt 40; $i++) {
  try {
    Copy-Item -LiteralPath $target -Destination $backup -Force -ErrorAction Stop
    Copy-Item -LiteralPath $source -Destination $target -Force -ErrorAction Stop
    $newHash = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash
    $sourceHash = (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash
    if ($newHash -eq $sourceHash) { $copied = $true; break }
    $lastError = 'The copied file does not match the update.'
  } catch {
    $lastError = $_.Exception.Message
  }
  Start-Sleep -Milliseconds 500
}
if (-not $copied) {
  try { Copy-Item -LiteralPath $backup -Destination $target -Force -ErrorAction SilentlyContinue } catch {}
  try { Set-Content -LiteralPath $log -Value ("Update failed: " + $lastError) -Encoding UTF8 } catch {}
}
Start-Process -FilePath $target -WorkingDirectory $targetDir
`;
}

async function removeIfExists(file) {
  try {
    await fs.rm(file, { force: true });
  } catch {
    // Ignore cleanup errors.
  }
}

function createUpdater({
  dirs,
  currentVersion,
  platform = process.platform,
  isPackaged = true,
  execPath = process.execPath,
  env = process.env,
  fetchJson = getJson,
  download = downloadToFile,
  spawnProcess = spawn,
  scheduleQuit = (fn) => {
    const timer = setTimeout(fn, 1500);
    if (typeof timer.unref === 'function') timer.unref();
  },
  quit = () => {},
} = {}) {
  function targetInfo() {
    const portableFile = typeof env.PORTABLE_EXECUTABLE_FILE === 'string' ? env.PORTABLE_EXECUTABLE_FILE.trim() : '';
    const targetExe = portableFile || (isPackaged ? String(execPath || '') : '');
    let reason = '';
    if (!isPackaged) reason = 'Updates are available only in the built Automata app.';
    else if (platform !== 'win32') reason = 'Automatic updates are available only on Windows.';
    else if (!targetExe || !/\.exe$/i.test(targetExe)) reason = 'Automata cannot find the app file to update.';
    return { supported: !reason, reason, targetExe };
  }

  async function check() {
    let release;
    try {
      release = await fetchJson(RELEASES_API);
    } catch (err) {
      if (err && err.code && err.code !== 'error') throw err;
      throw updateError('network_error', 'Could not reach GitHub. Check the internet connection and try again.');
    }
    if (!release || typeof release !== 'object' || !release.tag_name) {
      throw updateError('update_error', 'GitHub returned an answer that could not be read. Try again.');
    }
    const latestVersion = normalizeVersion(release.tag_name);
    if (!latestVersion) throw updateError('update_error', 'The newest release on GitHub has no valid version number.');
    const current = normalizeVersion(currentVersion) || String(currentVersion || '0.0.0');
    const available = compareVersions(latestVersion, current) > 0;
    const asset = pickWindowsAsset(release);
    if (available && !asset) {
      throw updateError('update_error', 'The new release has no Windows exe file to download.');
    }
    const target = targetInfo();
    return {
      currentVersion: current,
      latestVersion,
      available,
      tag: String(release.tag_name),
      releaseUrl: String(release.html_url || `https://github.com/${REPO}/releases/tag/${release.tag_name}`),
      notes: String(release.body || ''),
      publishedAt: String(release.published_at || ''),
      asset,
      supported: target.supported,
      reason: target.reason,
    };
  }

  async function install() {
    const target = targetInfo();
    if (!target.supported) throw updateError('update_unsupported', target.reason);
    try {
      await fs.access(target.targetExe);
    } catch {
      throw updateError('update_error', 'Automata could not find the app file to replace.');
    }
    const info = await check();
    if (!info.available) throw updateError('up_to_date', `You already have the newest version (${info.currentVersion}).`);
    const asset = info.asset;
    if (!asset || !asset.url.startsWith(RELEASES_DOWNLOAD)) {
      throw updateError('update_error', 'The update file does not come from the Automata GitHub repository.');
    }
    if (path.basename(asset.name) !== asset.name || !/^[A-Za-z0-9._-]+$/.test(asset.name)) {
      throw updateError('update_error', 'The update file name is not valid.');
    }

    const updatesDir = path.join(dirs.dataDir, 'updates');
    await fs.mkdir(updatesDir, { recursive: true });
    const previous = await fs.readdir(updatesDir).catch(() => []);
    for (const name of previous) {
      if (name.endsWith('.part')) await removeIfExists(path.join(updatesDir, name));
      else if (/^Automata-.*-win-x64-portable\.exe$/i.test(name) && name !== asset.name) {
        await removeIfExists(path.join(updatesDir, name));
      }
    }

    const destination = path.join(updatesDir, asset.name);
    const part = `${destination}.part`;
    let downloaded;
    try {
      downloaded = await download(asset.url, part);
    } catch (err) {
      await removeIfExists(part);
      if (err && err.code === 'update_error') throw err;
      throw updateError('update_error', 'The update could not be downloaded. Check the internet connection and try again.');
    }
    if (asset.size > 0 && downloaded.size !== asset.size) {
      await removeIfExists(part);
      throw updateError('update_error', 'The update file size does not match GitHub. Try again.');
    }
    if (asset.digest && /^sha256:[0-9a-f]{64}$/i.test(asset.digest)) {
      const expected = asset.digest.slice(7).toLowerCase();
      if (downloaded.sha256.toLowerCase() !== expected) {
        await removeIfExists(part);
        throw updateError('update_error', 'The update file is damaged and does not match GitHub. Try again.');
      }
    }
    try {
      const handle = await fs.open(part, 'r');
      const header = Buffer.alloc(2);
      await handle.read(header, 0, 2, 0);
      await handle.close();
      if (header.toString('latin1') !== 'MZ') {
        await removeIfExists(part);
        throw updateError('update_error', 'The downloaded update is not a Windows app file. Try again.');
      }
    } catch (err) {
      if (err && err.code === 'update_error') throw err;
      await removeIfExists(part);
      throw updateError('update_error', 'The downloaded update could not be opened. Try again.');
    }
    await fs.rename(part, destination);

    const scriptPath = path.join(updatesDir, 'apply-update.ps1');
    const script = buildApplyScript({
      targetPath: target.targetExe,
      sourcePath: destination,
      backupPath: path.join(updatesDir, 'Automata-previous.exe'),
      logPath: path.join(updatesDir, 'last-update.log'),
      pid: process.pid,
    });
    // The BOM lets Windows PowerShell 5.1 read non-ASCII folder names in the script.
    await fs.writeFile(scriptPath, `\ufeff${script}`, 'utf8');
    const child = spawnProcess(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath],
      { detached: true, stdio: 'ignore', windowsHide: true }
    );
    if (child && typeof child.unref === 'function') child.unref();
    scheduleQuit(() => quit());
    return {
      started: true,
      currentVersion: info.currentVersion,
      latestVersion: info.latestVersion,
      releaseUrl: info.releaseUrl,
    };
  }

  return { check, install, targetInfo };
}

module.exports = {
  REPO,
  RELEASES_API,
  RELEASES_DOWNLOAD,
  normalizeVersion,
  compareVersions,
  pickWindowsAsset,
  getJson,
  downloadToFile,
  buildApplyScript,
  createUpdater,
};
