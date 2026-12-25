import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('the Chrome toolbar icon opens a popup rather than toggling the page overlay', async () => {
  const manifest = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.action.default_popup, manifest.options_ui.page);
  assert.ok(manifest.action.default_popup);
});
