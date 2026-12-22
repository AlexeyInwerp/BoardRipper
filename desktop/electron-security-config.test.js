'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const mainSource = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');

test('Electron main process does not globally disable Chromium sandbox', () => {
  assert.doesNotMatch(mainSource, /appendSwitch\(['"]no-sandbox['"]/);
  assert.doesNotMatch(mainSource, /appendSwitch\(['"]disable-gpu-sandbox['"]/);
});

test('main and pop-out BrowserWindows explicitly enable renderer sandbox', () => {
  const windows = [...mainSource.matchAll(/new BrowserWindow\(([\s\S]*?)\n\s*\}\);/g)].map(match => match[1]);
  assert.ok(windows.length >= 1, 'expected at least the main BrowserWindow');
  for (const options of windows) {
    assert.match(options, /contextIsolation:\s*true/);
    assert.match(options, /nodeIntegration:\s*false/);
    assert.match(options, /sandbox:\s*true/);
  }
  assert.ok((mainSource.match(/sandbox:\s*true/g) || []).length >= 2, 'main and PDF pop-out windows must both be sandboxed');
});
