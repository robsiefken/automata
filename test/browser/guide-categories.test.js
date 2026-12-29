'use strict';

// Browser test for guide categories in the preview.
// Starts the preview server, opens it in Chromium with Playwright, and uses the
// real renderer UI: add, assign, filter, rename and delete a category.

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

async function waitForGuideCount(page, count) {
  await page.waitForFunction((n) => document.querySelectorAll('.guide-row').length === n, count);
}

test('preview: add, assign, filter, rename and delete a guide category', async () => {
  const port = await freePort();
  const server = await startPreview(port);
  let browser = null;
  try {
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.getByRole('button', { name: 'Guides' }).click();
    await waitForGuideCount(page, 2);

    const filter = page.getByLabel('Filter guides by category');
    const guideSelect = page.getByLabel('Category for Make a table in Word');

    // Add a new category in the Manage categories panel.
    await page.getByRole('button', { name: 'Manage categories' }).click();
    await page.getByLabel('New category name').fill('Admin');
    await page.getByRole('button', { name: 'Add category' }).click();
    await page.locator('.category-row', { hasText: 'Admin' }).waitFor();
    assert.ok(await filter.locator('option', { hasText: 'Admin' }).count());

    // Put the guide in the new category.
    await guideSelect.selectOption('Admin');
    await page.waitForFunction(() => {
      const select = document.querySelector('select[aria-label="Category for Make a table in Word"]');
      return select && select.value === 'Admin';
    });

    // Filter to the category: only the guide in it is visible.
    await filter.selectOption('cat:Admin');
    await waitForGuideCount(page, 1);
    assert.ok(await page.locator('.guide-row', { hasText: 'Make a table in Word' }).isVisible());
    assert.equal(await page.locator('.guide-row', { hasText: 'Save a file as PDF' }).count(), 0);

    // Rename the category while filtered. The filter follows the new name.
    const adminRow = page.locator('.category-row', { hasText: 'Admin' });
    await adminRow.getByRole('button', { name: 'Rename' }).click();
    await page.getByLabel('New name for Admin').fill('Work');
    await page.locator('.category-row').getByRole('button', { name: 'Save' }).click();
    await page.locator('.category-row', { hasText: 'Work' }).waitFor();
    await page.waitForFunction(() => document.querySelector('select[aria-label="Filter guides by category"]').value === 'cat:Work');
    await waitForGuideCount(page, 1);
    assert.ok(await page.locator('.guide-row', { hasText: 'Make a table in Word' }).isVisible());
    assert.equal(await filter.locator('option', { hasText: 'Admin' }).count(), 0);

    // Delete the renamed category. The guide becomes Uncategorized and the filter returns to All.
    const workRow = page.locator('.category-row', { hasText: 'Work' });
    page.once('dialog', (dialog) => dialog.accept());
    await workRow.getByRole('button', { name: 'Delete' }).click();
    await page.waitForFunction(() => !Array.from(document.querySelectorAll('.category-row')).some((row) => row.textContent.includes('Work')));
    await waitForGuideCount(page, 2);
    await page.waitForFunction(() => document.querySelector('select[aria-label="Filter guides by category"]').value === 'all');
    await page.waitForFunction(() => {
      const select = document.querySelector('select[aria-label="Category for Make a table in Word"]');
      return select && select.value === '';
    });
    assert.equal(await filter.locator('option', { hasText: 'Work' }).count(), 0);

    // The preview mock has the same final state as the screen.
    const categories = await page.evaluate(() => window.desk.guides.listCategories());
    assert.equal(categories.includes('Work'), false);
    const guides = await page.evaluate(() => window.desk.guides.list());
    assert.equal(guides.find((item) => item.title === 'Make a table in Word').category, '');
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
});
