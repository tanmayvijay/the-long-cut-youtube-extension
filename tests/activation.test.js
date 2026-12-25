import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

test('extension icon messages the existing tab and never creates a page', async () => {
  let click;
  const calls = [];
  vm.runInNewContext(await readFile(new URL('../src/background.js', import.meta.url), 'utf8'), {
    chrome: {
      action: { onClicked: { addListener: listener => { click = listener; } } },
      tabs: {
        create: () => { throw new Error('Must not create a tab'); },
        sendMessage: async (id, message) => { calls.push({ id, type: message.type }); },
      },
    },
  });
  click({ id: 123 });
  assert.deepEqual(calls, [{ id: 123, type: 'toggle-shuffle-toolbar' }]);
  click({});
  assert.equal(calls.length, 1);
});
