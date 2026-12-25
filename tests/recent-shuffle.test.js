import test from 'node:test';
import assert from 'node:assert/strict';
import { feedCacheKey } from '../src/core.js';
import { SKIP_RECENT, clearRecentShuffleHistory, readRecentShuffleIds, recordShuffleOpen } from '../src/recent-shuffle.js';

const identity = { accountIndex: '0', channelKey: 'main' };
const videoId = number => String(number).padStart(11, '0');

function localStorage(t, initial = {}) {
  const data = { ...initial };
  globalThis.chrome = { storage: { local: {
    get: async key => key === null ? { ...data } : { [key]: data[key] },
    getKeys: async () => Object.keys(data),
    set: async entries => Object.assign(data, entries),
    remove: async keys => { for (const key of keys) delete data[key]; },
  } } };
  t.after(() => { delete globalThis.chrome; });
  return data;
}

test('recent shuffle history is opt-in and isolated by both account and channel', async t => {
  const data = localStorage(t);
  const otherAccount = { ...identity, accountIndex: '1' };
  const otherChannel = { ...identity, channelKey: 'brand' };
  const now = Date.now();
  await recordShuffleOpen(identity, videoId(1), now);
  assert.deepEqual(data, {});

  data[SKIP_RECENT] = true;
  await Promise.all([
    recordShuffleOpen(identity, videoId(1), now),
    recordShuffleOpen(identity, videoId(2), now),
    recordShuffleOpen(otherAccount, videoId(3), now),
    recordShuffleOpen(otherChannel, videoId(4), now),
  ]);
  assert.deepEqual(await readRecentShuffleIds(identity, now), new Set([videoId(1), videoId(2)]));
  assert.deepEqual(await readRecentShuffleIds(otherAccount, now), new Set([videoId(3)]));
  assert.deepEqual(await readRecentShuffleIds(otherChannel, now), new Set([videoId(4)]));

  data[SKIP_RECENT] = false;
  await recordShuffleOpen(identity, videoId(5), now);
  assert.deepEqual(await readRecentShuffleIds(identity, now), new Set());
  data[SKIP_RECENT] = true;
  assert.deepEqual(await readRecentShuffleIds(identity, now), new Set([videoId(1), videoId(2)]));
});

test('recent shuffle history expires, keeps the newest 1,000 distinct entries, and can be cleared without touching feeds', async t => {
  const now = Date.now();
  const oldest = now - 30 * 24 * 60 * 60 * 1000;
  const cacheKey = feedCacheKey(identity, 'subscriptions');
  const data = localStorage(t, { [SKIP_RECENT]: true, [cacheKey]: { version: 1 } });
  const key = (openedAt, id) => 'shuffle-recent:' + JSON.stringify([openedAt, identity.accountIndex, identity.channelKey, id]);
  data[key(oldest, videoId(0))] = true;
  data[key(oldest + 1, videoId(1))] = true;
  assert.deepEqual(await readRecentShuffleIds(identity, now), new Set([videoId(1)]));

  for (let i = 2; i <= 1001; i++) data[key(now - 2000 + i, videoId(i))] = true;
  // Reopening a video refreshes its place without using two slots.
  await recordShuffleOpen(identity, videoId(1), now);
  const retained = await readRecentShuffleIds(identity, now);
  assert.equal(retained.size, 1000);
  assert.ok(retained.has(videoId(1)));
  assert.ok(retained.has(videoId(3)));
  assert.ok(!retained.has(videoId(0)) && !retained.has(videoId(2)));
  assert.equal(Object.keys(data).filter(key => key.startsWith('shuffle-recent:')).length, 1000);

  delete chrome.storage.local.getKeys;
  await clearRecentShuffleHistory();
  assert.deepEqual(data, { [SKIP_RECENT]: true, [cacheKey]: { version: 1 } });
});
