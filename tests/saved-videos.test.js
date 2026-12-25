import test from 'node:test';
import assert from 'node:assert/strict';
import { listSavedVideos, savedVideoPrefix, saveVideo } from '../src/saved-videos.js';

const first = { id: 'aaaaaaaaaaa', title: 'First video', channel: 'Creator' };
const second = { id: 'bbbbbbbbbbb', title: 'Second video' };
const channel = savedVideoPrefix({ accountIndex: '0', channelKey: 'channel:one' });
const otherChannel = savedVideoPrefix({ accountIndex: '0', channelKey: 'channel:two' });
const otherAccount = savedVideoPrefix({ accountIndex: '1', channelKey: 'channel:one' });

function mockStorage({ legacy = false } = {}) {
  const entries = {};
  const local = {
    async get(keys) {
      const requested = keys === null ? Object.keys(entries) : [keys].flat();
      return Object.fromEntries(requested.filter(key => Object.hasOwn(entries, key)).map(key => [key, entries[key]]));
    },
    async set(values) { Object.assign(entries, values); },
    async remove(key) { delete entries[key]; },
  };
  if (!legacy) local.getKeys = async () => Object.keys(entries);
  globalThis.chrome = { storage: { local } };
  return local;
}

test('save deduplicates per video and concurrent saves do not overwrite other videos or the feed', async () => {
  const storage = mockStorage();
  const feed = { index: 4, lastWatchedVideoId: first.id };
  await storage.set({ 'shuffle-feed:test': feed });
  await Promise.all([saveVideo(channel, first), saveVideo(channel, second), saveVideo(channel, first)]);
  const saved = await listSavedVideos(channel);
  assert.deepEqual(new Set(saved.map(video => video.id)), new Set([first.id, second.id]));
  assert.equal(saved.length, 2);
  await saveVideo(channel, { ...first, title: 'New title' });
  assert.deepEqual(await listSavedVideos(channel), saved);
  await storage.remove(channel + first.id);
  assert.deepEqual((await listSavedVideos(channel)).map(video => video.id), [second.id]);
  assert.deepEqual(await storage.get('shuffle-feed:test'), { 'shuffle-feed:test': feed });
});

test('lists isolate accounts and channels, handle empty queues and ignore malformed entries', async () => {
  const storage = mockStorage({ legacy: true });
  assert.equal(savedVideoPrefix({ accountIndex: '0', channelKey: '' }), null);
  assert.equal(savedVideoPrefix({ channelKey: 'channel:one' }), null);
  assert.deepEqual(await listSavedVideos(channel), []);
  await storage.set({
    [channel + first.id]: { ...first, savedAt: 20 },
    [channel + second.id]: { ...second, savedAt: 10 },
    [channel + 'ccccccccccc']: { ...first, savedAt: 0 },
    [channel + 'ddddddddddd']: { id: 'ddddddddddd', title: 'Bad date', savedAt: null },
    [channel + 'bad']: { ...first, savedAt: 0 },
    [otherChannel + second.id]: { ...second, title: 'Other channel', savedAt: 0 },
    [otherAccount + first.id]: { ...first, title: 'Other account', savedAt: 0 },
  });
  assert.deepEqual((await listSavedVideos(channel)).map(video => video.title), [second.title, first.title]);
  assert.deepEqual((await listSavedVideos(otherChannel)).map(video => video.title), ['Other channel']);
  assert.deepEqual((await listSavedVideos(otherAccount)).map(video => video.title), ['Other account']);
  await assert.rejects(saveVideo(channel, { id: 'invalid', title: 'Bad ID' }), /Invalid video/);
});
