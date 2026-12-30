'use strict';

// electron-builder removes the "build" block from the packaged package.json.
// The main process must not read anything from that block, or the packaged app
// closes at startup. These checks keep that startup error away.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const mainDir = path.join(root, 'src', 'main');

function mainSourceFiles(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...mainSourceFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.js')) files.push(full);
  }
  return files;
}

test('packaging: main process does not read the build block that electron-builder removes', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.ok(pkg.build && pkg.build.appId, 'package.json must keep build.appId for the installer');

  // The app ID is a constant in main.js. Check that it matches package.json.
  const mainText = fs.readFileSync(path.join(mainDir, 'main.js'), 'utf8');
  const match = mainText.match(/const APP_ID = '([^']+)';/);
  assert.ok(match, 'main.js must define the app ID as a constant');
  assert.equal(match[1], pkg.build.appId);

  // No main process file may load package.json to read the build block.
  for (const file of mainSourceFiles(mainDir)) {
    const text = fs
      .readFileSync(file, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    const name = path.relative(root, file);
    assert.doesNotMatch(text, /require\([^)]*package\.json[^)]*\)/, `${name} must not require package.json`);
    assert.doesNotMatch(text, /readFile(Sync)?\([^)]*package\.json/, `${name} must not read package.json`);
    assert.doesNotMatch(text, /\bpkg\.build\b|\bpackageJson\.build\b/, `${name} must not use the build block`);
    assert.doesNotMatch(text, /build\.appId/, `${name} must not read build.appId at run time`);
  }
});
