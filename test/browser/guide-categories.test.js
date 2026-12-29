'use strict';

// Browser tests for guide categories in the preview.
// Starts the preview server, opens it in Chromium with Playwright, and uses the
// real renderer UI with the preview mock bridge.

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

async function openPreview(browser, port) {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.getByRole('button', { name: 'Guides' }).click();
  await waitForGuideCount(page, 2);
  return page;
}

function optionValues(locator) {
  return locator.locator('option').evaluateAll((options) => options.map((option) => option.value));
}

test('preview: add, assign, filter, rename and delete a guide category', async () => {
  const port = await freePort();
  const server = await startPreview(port);
  let browser = null;
  try {
    browser = await chromium.launch({ headless: true });
    const page = await openPreview(browser, port);

    const filter = page.getByLabel('Filter guides by category');
    const guideSelect = page.getByLabel('Category for Make a table in Word');

    // Dropdowns start with the sample categories.
    assert.deepEqual(await optionValues(filter), ['all', 'none', 'cat:Office', 'cat:Windows']);
    assert.deepEqual(await optionValues(guideSelect), ['', 'Office', 'Windows']);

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

test('preview: dropdowns, filter and category manager handle editor, empty, duplicate, cancel and Enter keys', async () => {
  const port = await freePort();
  const server = await startPreview(port);
  let browser = null;
  try {
    browser = await chromium.launch({ headless: true });
    const page = await openPreview(browser, port);

    const filter = page.getByLabel('Filter guides by category');
    const pdfSelect = page.getByLabel('Category for Save a file as PDF');

    // Change a guide category from the list dropdown and see the status message.
    await pdfSelect.selectOption('Windows');
    await page.waitForFunction(() => {
      const select = document.querySelector('select[aria-label="Category for Save a file as PDF"]');
      return select && select.value === 'Windows';
    });
    assert.match(await page.locator('.section > .status').textContent(), /Category set to Windows/);

    // Filter by each kind: Uncategorized has no guides, Windows has one, All has two.
    await filter.selectOption('none');
    await page.getByText('No guides in this category.').waitFor();
    await filter.selectOption('cat:Windows');
    await waitForGuideCount(page, 1);
    assert.ok(await page.locator('.guide-row', { hasText: 'Save a file as PDF' }).isVisible());
    await filter.selectOption('all');
    await waitForGuideCount(page, 2);

    // Change the category in the guide editor. Manage categories saves the editor first.
    await page.locator('.guide-row', { hasText: 'Make a table in Word' }).getByRole('button', { name: 'Open' }).click();
    const editorCategory = page.getByLabel('Guide category');
    await editorCategory.waitFor();
    assert.deepEqual(await optionValues(editorCategory), ['', 'Office', 'Windows']);
    await editorCategory.selectOption('Windows');
    await page.getByRole('button', { name: 'Manage categories...' }).click();
    await page.locator('.category-manager').waitFor();
    await waitForGuideCount(page, 2);
    assert.equal(await page.getByLabel('Category for Make a table in Word').inputValue(), 'Windows');
    assert.equal((await page.evaluate(() => window.desk.guides.list())).find((item) => item.title === 'Make a table in Word').category, 'Windows');

    // Add category: empty name and duplicate name show errors.
    const managerStatus = page.locator('.category-manager .status');
    await page.getByRole('button', { name: 'Add category' }).click();
    assert.match(await managerStatus.textContent(), /Write a name for the new category first/);
    await page.getByLabel('New category name').fill('Admin');
    await page.getByRole('button', { name: 'Add category' }).click();
    await page.locator('.category-row', { hasText: 'Admin' }).waitFor();
    await page.getByLabel('New category name').fill('admin');
    await page.getByRole('button', { name: 'Add category' }).click();
    assert.match(await managerStatus.textContent(), /already exists/i);
    assert.deepEqual(await page.evaluate(() => window.desk.guides.listCategories()), ['Office', 'Windows', 'Admin']);
    assert.ok(await filter.locator('option[value="cat:Admin"]').count());

    // Rename: empty name shows an error, Cancel keeps the old name, Enter saves a new name.
    const officeRow = page.locator('.category-row', { hasText: 'Office' });
    await officeRow.getByRole('button', { name: 'Rename' }).click();
    await page.getByLabel('New name for Office').fill('   ');
    await page.locator('.category-row').getByRole('button', { name: 'Save' }).click();
    assert.match(await managerStatus.textContent(), /Write a name for the category first/);
    await page.getByLabel('New name for Office').fill('Temp');
    await page.locator('.category-row').getByRole('button', { name: 'Cancel' }).click();
    await page.locator('.category-row', { hasText: 'Office' }).waitFor();
    assert.equal(await page.locator('.category-row', { hasText: 'Temp' }).count(), 0);

    await page.locator('.category-row', { hasText: 'Office' }).getByRole('button', { name: 'Rename' }).click();
    await page.getByLabel('New name for Office').fill('Work');
    await page.getByLabel('New name for Office').press('Enter');
    await page.locator('.category-row', { hasText: 'Work' }).waitFor();
    await waitForGuideCount(page, 2);
    let categories = await page.evaluate(() => window.desk.guides.listCategories());
    assert.deepEqual(categories, ['Work', 'Windows', 'Admin']);
    assert.equal(await filter.locator('option', { hasText: 'Office' }).count(), 0);
    assert.ok(await filter.locator('option[value="cat:Work"]').count());

    // Put one guide in Work so the delete clears its category.
    await page.getByLabel('Category for Make a table in Word').selectOption('Work');
    await page.waitForFunction(() => {
      const select = document.querySelector('select[aria-label="Category for Make a table in Word"]');
      return select && select.value === 'Work';
    });

    // Delete: Cancel keeps the category, OK removes it and clears its guides.
    let dialogAction = 'dismiss';
    page.on('dialog', (dialog) => (dialogAction === 'accept' ? dialog.accept() : dialog.dismiss()));
    const workRow = page.locator('.category-row', { hasText: 'Work' });
    await workRow.getByRole('button', { name: 'Delete' }).click();
    await page.waitForTimeout(150);
    assert.ok(await page.locator('.category-row', { hasText: 'Work' }).isVisible());
    dialogAction = 'accept';
    await page.locator('.category-row', { hasText: 'Work' }).getByRole('button', { name: 'Delete' }).click();
    await page.waitForFunction(() => !Array.from(document.querySelectorAll('.category-row')).some((row) => row.textContent.includes('Work')));
    await waitForGuideCount(page, 2);
    categories = await page.evaluate(() => window.desk.guides.listCategories());
    assert.deepEqual(categories, ['Windows', 'Admin']);
    assert.equal(await page.getByLabel('Category for Make a table in Word').inputValue(), '');
    assert.equal(await page.getByLabel('Category for Save a file as PDF').inputValue(), 'Windows');

    // Uncategorized now shows only the guide whose Work category was deleted.
    await filter.selectOption('none');
    await waitForGuideCount(page, 1);
    assert.ok(await page.locator('.guide-row', { hasText: 'Make a table in Word' }).isVisible());
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
});
