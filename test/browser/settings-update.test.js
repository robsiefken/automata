'use strict';

// Browser test for the Settings update button in the preview.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const { chromium } = require('playwright');

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function startPreview(port) {
  const serverPath = path.resolve(__dirname, '..', '..', 'preview', 'server.js');
  const child = spawn(process.execPath, [serverPath], {
    env: { ...process.env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('Preview server did not start in time.'));
    }, 10000);
    child.stdout.on('data', (chunk) => {
      if (String(chunk).includes('Automata preview on')) {
        clearTimeout(timer);
        resolve(child);
      }
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Preview server exited early with code ${code}.`));
    });
  });
}

test('preview: Settings shows the update controls and handles check and install', async () => {
  const port = await freePort();
  const server = await startPreview(port);
  let browser = null;
  try {
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.getByRole('button', { name: 'Settings' }).click();

    await page.getByText('Installed version: 1.6.5').waitFor();
    const panel = page.locator('.panel', { has: page.getByRole('heading', { name: 'Updates' }) });
    const checkBtn = panel.getByRole('button', { name: 'Check for updates' });
    const installBtn = panel.getByRole('button', { name: 'Install update' });
    await installBtn.waitFor({ state: 'hidden' });

    // The preview mock says the app is already current.
    await checkBtn.click();
    await panel.getByText('You have the newest version (1.6.5).').waitFor();
    await installBtn.waitFor({ state: 'hidden' });

    // Simulate a newer release, then install it.
    await page.evaluate(() => {
      window.desk.app.updateCheck = async () => ({
        currentVersion: '1.6.4',
        latestVersion: '1.6.5',
        available: true,
        tag: 'v1.6.5',
        releaseUrl: 'https://github.com/robsiefken/automata/releases/tag/v1.6.5',
        notes: 'Bug fixes.',
        publishedAt: '2026-12-30T12:00:00Z',
        asset: { name: 'Automata-1.6.5-win-x64-portable.exe', size: 100, url: '', digest: '' },
        supported: true,
        reason: '',
      });
      window.desk.app.updateInstall = async () => ({
        started: true,
        currentVersion: '1.6.4',
        latestVersion: '1.6.5',
        releaseUrl: 'https://github.com/robsiefken/automata/releases/tag/v1.6.5',
      });
      window.confirm = () => true;
    });
    await checkBtn.click();
    await panel.getByText('Version 1.6.5 is available. You have 1.6.4.').waitFor();
    await panel.getByText('What is new in 1.6.5: Bug fixes.').waitFor();
    await installBtn.waitFor({ state: 'visible' });
    await installBtn.click();
    await panel.getByText(/Update 1\.6\.5 is ready\./).waitFor();
    assert.equal(await checkBtn.isDisabled(), true);
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
});
