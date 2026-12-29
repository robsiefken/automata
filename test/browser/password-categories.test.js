'use strict';

// Browser tests for password categories in the preview. They are separate from
// the guide categories. Starts the preview server and uses Playwright.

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

async function waitForEntryCount(page, count) {
  await page.waitForFunction((n) => document.querySelectorAll('.entry-row').length === n, count);
}

async function openPasswords(browser, port) {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.getByRole('button', { name: 'Passwords' }).click();
  await page.locator('#setup-password').waitFor();
  await page.locator('#setup-password').fill('preview master');
  await page.locator('#setup-confirm').fill('preview master');
  await page.getByRole('button', { name: 'Create vault' }).click();
  await waitForEntryCount(page, 2);
  return page;
}

function optionValues(locator) {
  return locator.locator('option').evaluateAll((options) => options.map((option) => option.value));
}

test('preview: add, assign, filter, rename and delete a password category', async () => {
  const port = await freePort();
  const server = await startPreview(port);
  let browser = null;
  try {
    browser = await chromium.launch({ headless: true });
    const page = await openPasswords(browser, port);

    const filter = page.getByLabel('Filter passwords by category');
    const entrySelect = page.getByLabel('Category for Work email');

    // Dropdowns start with the sample password categories.
    assert.deepEqual(await optionValues(filter), ['all', 'none', 'cat:Work', 'cat:Personal']);
    assert.deepEqual(await optionValues(entrySelect), ['', 'Work', 'Personal']);

    // Add a new category in the password category manager panel.
    await page.getByRole('button', { name: 'Manage categories' }).click();
    await page.getByLabel('New password category name').fill('Finance');
    await page.getByRole('button', { name: 'Add category' }).click();
    await page.locator('.category-row', { hasText: 'Finance' }).waitFor();
    assert.ok(await filter.locator('option', { hasText: 'Finance' }).count());

    // Put an entry in the new category.
    await entrySelect.selectOption('Finance');
    await page.waitForFunction(() => {
      const select = document.querySelector('select[aria-label="Category for Work email"]');
      return select && select.value === 'Finance';
    });

    // Filter to the category: only the entry in it is visible.
    await filter.selectOption('cat:Finance');
    await waitForEntryCount(page, 1);
    assert.ok(await page.locator('.entry-row', { hasText: 'Work email' }).isVisible());
    assert.equal(await page.locator('.entry-row', { hasText: 'Office Wi-Fi' }).count(), 0);

    // Rename the category while filtered. The filter follows the new name.
    const financeRow = page.locator('.category-row', { hasText: 'Finance' });
    await financeRow.getByRole('button', { name: 'Rename' }).click();
    await page.getByLabel('New name for Finance').fill('Job');
    await page.locator('.category-row').getByRole('button', { name: 'Save' }).click();
    await page.locator('.category-row', { hasText: 'Job' }).waitFor();
    await page.waitForFunction(() => document.querySelector('select[aria-label="Filter passwords by category"]').value === 'cat:Job');
    await waitForEntryCount(page, 1);
    assert.ok(await page.locator('.entry-row', { hasText: 'Work email' }).isVisible());
    assert.equal(await filter.locator('option', { hasText: 'Finance' }).count(), 0);

    // Delete the renamed category. The entry becomes Uncategorized and the filter returns to All.
    const jobRow = page.locator('.category-row', { hasText: 'Job' });
    page.once('dialog', (dialog) => dialog.accept());
    await jobRow.getByRole('button', { name: 'Delete' }).click();
    await page.waitForFunction(() => !Array.from(document.querySelectorAll('.category-row')).some((row) => row.textContent.includes('Job')));
    await waitForEntryCount(page, 2);
    await page.waitForFunction(() => document.querySelector('select[aria-label="Filter passwords by category"]').value === 'all');
    await page.waitForFunction(() => {
      const select = document.querySelector('select[aria-label="Category for Work email"]');
      return select && select.value === '';
    });

    // Pick a category in the password editor and save it.
    const emailRow = page.locator('.entry-row', { hasText: 'Work email' });
    await emailRow.getByRole('button', { name: 'Edit' }).click();
    const editorSelect = page.getByLabel('Password category', { exact: true });
    await editorSelect.waitFor();
    await editorSelect.selectOption('Personal');
    await page.getByRole('button', { name: 'Save password' }).click();
    await waitForEntryCount(page, 2);
    await page.waitForFunction(() => {
      const select = document.querySelector('select[aria-label="Category for Work email"]');
      return select && select.value === 'Personal';
    });

    // Guide categories stay separate.
    await page.getByRole('button', { name: 'Guides' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.guide-row').length === 2);
    const guideFilter = page.getByLabel('Filter guides by category');
    assert.deepEqual(await optionValues(guideFilter), ['all', 'none', 'cat:Office', 'cat:Windows']);
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
});
