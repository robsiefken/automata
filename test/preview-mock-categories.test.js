'use strict';

// Tests for the guide category methods in the browser preview mock (preview/desk-mock.js).
// The mock runs in a VM with a fake window so it can be checked without a browser.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadMock() {
  const source = fs.readFileSync(path.resolve(__dirname, '..', 'preview', 'desk-mock.js'), 'utf8');
  const window = {};
  vm.runInNewContext(source, {
    window,
    setTimeout,
    clearTimeout,
    console,
  });
  return window.desk;
}

test('preview mock: listCategories and list return the sample categories and guide categories', async () => {
  const desk = loadMock();
  assert.deepEqual([...(await desk.guides.listCategories())], ['Office', 'Windows']);
  const guides = await desk.guides.list();
  assert.equal(guides.find((item) => item.title === 'Make a table in Word').category, 'Office');
  assert.equal(guides.find((item) => item.title === 'Save a file as PDF').category, 'Office');
});

test('preview mock: addCategory trims names and refuses empty or duplicate names', async () => {
  const desk = loadMock();
  await assert.rejects(desk.guides.addCategory({ name: '   ' }), /category name first/i);
  assert.deepEqual([...(await desk.guides.addCategory({ name: '  Finance   team  ' }))], ['Office', 'Windows', 'Finance team']);
  await assert.rejects(desk.guides.addCategory({ name: 'finance TEAM' }), /already exists/i);
  await assert.rejects(desk.guides.addCategory({ name: 'office' }), /already exists/i);
  assert.deepEqual([...(await desk.guides.listCategories())], ['Office', 'Windows', 'Finance team']);
});

test('preview mock: setCategory assigns and clears a guide category and rejects unknown names', async () => {
  const desk = loadMock();
  const guides = await desk.guides.list();
  const table = guides.find((item) => item.title === 'Make a table in Word');
  assert.equal((await desk.guides.setCategory({ id: table.id, category: 'Windows' })).category, 'Windows');
  assert.equal((await desk.guides.list()).find((item) => item.id === table.id).category, 'Windows');

  await assert.rejects(desk.guides.setCategory({ id: table.id, category: 'Missing' }), /no longer exists/i);
  await assert.rejects(desk.guides.setCategory({ id: 'guide-missing', category: 'Office' }), /could not be found/i);

  assert.equal((await desk.guides.setCategory({ id: table.id, category: '' })).category, '');
  assert.equal((await desk.guides.list()).find((item) => item.id === table.id).category, '');
});

test('preview mock: renameCategory trims, moves guides and refuses empty, duplicate or missing names', async () => {
  const desk = loadMock();
  await assert.rejects(desk.guides.renameCategory({ from: 'Missing', to: 'Other' }), /could not be found/i);
  await assert.rejects(desk.guides.renameCategory({ from: 'Office', to: '   ' }), /category name first/i);
  await assert.rejects(desk.guides.renameCategory({ from: 'Office', to: 'windows' }), /already exists/i);

  assert.deepEqual([...(await desk.guides.renameCategory({ from: 'Office', to: '  Admin   work  ' }))], ['Admin work', 'Windows']);
  const guides = await desk.guides.list();
  assert.equal(guides.find((item) => item.title === 'Make a table in Word').category, 'Admin work');
  assert.equal(guides.find((item) => item.title === 'Save a file as PDF').category, 'Admin work');
});

test('preview mock: deleteCategory removes it from the list and clears its guides', async () => {
  const desk = loadMock();
  const before = await desk.guides.list();
  const pdf = before.find((item) => item.title === 'Save a file as PDF');
  await desk.guides.setCategory({ id: pdf.id, category: 'Windows' });

  assert.deepEqual([...(await desk.guides.deleteCategory('Office'))], ['Windows']);
  await assert.rejects(desk.guides.deleteCategory('Office'), /could not be found/i);

  let guides = await desk.guides.list();
  assert.equal(guides.find((item) => item.title === 'Make a table in Word').category, '');
  assert.equal(guides.find((item) => item.title === 'Save a file as PDF').category, 'Windows');

  assert.deepEqual([...(await desk.guides.deleteCategory('Windows'))], []);
  guides = await desk.guides.list();
  assert.equal(guides.find((item) => item.title === 'Save a file as PDF').category, '');
});

test('preview mock: save keeps a guide category when it is not sent and changes it when it is sent', async () => {
  const desk = loadMock();
  const guide = (await desk.guides.list()).find((item) => item.title === 'Make a table in Word');
  const kept = await desk.guides.save({ id: guide.id, title: 'New title', intro: 'New intro', steps: [] });
  assert.equal(kept.category, 'Office');

  const moved = await desk.guides.save({ id: guide.id, title: 'New title', intro: 'New intro', steps: [], category: 'Windows' });
  assert.equal(moved.category, 'Windows');
  const cleared = await desk.guides.save({ id: guide.id, title: 'New title', intro: 'New intro', steps: [], category: '' });
  assert.equal(cleared.category, '');
});

test('preview mock: password categories are separate and support add, rename, delete and set', async () => {
  const desk = loadMock();
  await desk.passwords.setup('preview master');
  assert.deepEqual([...(await desk.passwords.listCategories())], ['Work', 'Personal']);
  assert.deepEqual([...(await desk.guides.listCategories())], ['Office', 'Windows']);

  await assert.rejects(desk.passwords.addCategory({ name: '   ' }), /category name first/i);
  await assert.rejects(desk.passwords.addCategory({ name: 'work' }), /already exists/i);
  assert.deepEqual([...(await desk.passwords.addCategory({ name: '  Finance   team  ' }))], ['Work', 'Personal', 'Finance team']);

  const items = await desk.passwords.list();
  const wifi = items.find((item) => item.title === 'Office Wi-Fi');
  assert.equal((await desk.passwords.setCategory({ id: wifi.id, category: 'Personal' })).category, 'Personal');
  await assert.rejects(desk.passwords.setCategory({ id: wifi.id, category: 'Missing' }), /no longer exists/i);
  assert.equal((await desk.passwords.setCategory({ id: wifi.id, category: '' })).category, '');

  assert.deepEqual([...(await desk.passwords.renameCategory({ from: 'Work', to: 'Job' }))], ['Job', 'Personal', 'Finance team']);
  assert.equal((await desk.passwords.list()).find((item) => item.title === 'Work email').category, 'Job');

  assert.deepEqual([...(await desk.passwords.deleteCategory('Job'))], ['Personal', 'Finance team']);
  assert.equal((await desk.passwords.list()).find((item) => item.title === 'Work email').category, '');
  await assert.rejects(desk.passwords.deleteCategory('Job'), /could not be found/i);

  // Guide categories did not change.
  assert.deepEqual([...(await desk.guides.listCategories())], ['Office', 'Windows']);
});
