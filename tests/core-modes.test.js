import test from 'node:test';
import assert from 'node:assert/strict';
import { shuffle, shuffleByChannel, uniqueVideos, restoreSession, feedCacheKey, restoreCachedFeed } from '../src/core.js';
import { modes } from '../src/modes.js';

const video = n => ({ id: String(n).padStart(11, '0'), title: `Video ${n}` });

test('mode caches are independent across modes, accounts and YouTube channels', () => {
  const identity = { accountIndex: '1', channelKey: 'brand-a' };
  const subscription = { version: 1, ...identity, modeId: 'subscriptions', videos: [video(1), video(2)], index: 1, createdAt: 123 };
  const discovery = { ...subscription, modeId: 'discovery', videos: [video(3)], index: 0 };
  const cache = { [feedCacheKey(identity, subscription.modeId)]: subscription, [feedCacheKey(identity, discovery.modeId)]: discovery };
  assert.equal(Object.keys(cache).length, 2);
  assert.equal(restoreCachedFeed(cache[feedCacheKey(identity, 'subscriptions')], identity, 'subscriptions').index, 1);
  assert.equal(restoreCachedFeed(discovery, identity, 'subscriptions'), null);
  assert.equal(restoreCachedFeed(subscription, { ...identity, channelKey: 'brand-b' }, 'subscriptions'), null);
  assert.equal(restoreCachedFeed(subscription, { ...identity, accountIndex: '0' }, 'subscriptions'), null);
  cache[feedCacheKey(identity, 'subscriptions')] = { ...subscription, videos: [video(4)], index: 0 };
  assert.equal(cache[feedCacheKey(identity, 'discovery')].videos[0].id, video(3).id);
  assert.equal(cache[feedCacheKey(identity, 'subscriptions')].videos[0].id, video(4).id);
});

test('shuffle preserves every unique item and does not mutate the source', () => {
  const source = Array.from({ length: 1000 }, (_, i) => video(i));
  const snapshot = [...source];
  const result = shuffle(source, () => 0);
  assert.deepEqual(source, snapshot);
  assert.equal(new Set(result.map(item => item.id)).size, 1000);
  assert.notDeepEqual(result, source);
  assert.deepEqual(new Set(result), new Set(source));
});

test('channel shuffle separates creators when possible and preserves every video', () => {
  const source = ['A', ' A ', 'A', 'A', 'B', 'B', 'C'].map((channel, i) => ({ ...video(i), channel }));
  const snapshot = [...source];
  const result = shuffleByChannel(source, () => 0);
  assert.deepEqual(source, snapshot);
  assert.equal(result.length, source.length);
  assert.deepEqual(new Set(result), new Set(source));
  assert.ok(result.slice(1).every((item, i) => item.channel.trim() !== result[i].channel.trim()));
  assert.notDeepEqual(shuffleByChannel(source, () => 0.99), result);
});

test('channel shuffle keeps dominant-channel videos even when repeats are unavoidable', () => {
  const source = ['A', 'A', 'A', 'A', 'A', 'A', 'B', 'C'].map((channel, i) => ({ ...video(i), channel }));
  const result = shuffleByChannel(source, () => 0);
  assert.equal(result.length, source.length);
  assert.deepEqual(new Set(result), new Set(source));
  assert.equal(result.slice(1).filter((item, i) => item.channel === result[i].channel).length, 3);
});

test('channel shuffle treats missing and blank creator names as independent videos', () => {
  const unknown = [video(0), { ...video(1), channel: '' }, { ...video(2), channel: '  ' }];
  assert.deepEqual(shuffleByChannel(unknown, () => 0), shuffle(unknown, () => 0));
  const source = [...unknown, ...[3, 4, 5, 6].map(i => ({ ...video(i), channel: 'A' }))];
  const result = shuffleByChannel(source, () => 0);
  assert.deepEqual(result.map(item => item.channel === 'A'), [true, false, true, false, true, false, true]);
});

test('queue restores safely from malformed local data and clamps bounds', () => {
  assert.equal(restoreSession({ version: 2, videos: [video(1)] }), null);
  assert.equal(restoreSession({ version: 1, videos: [null, { id: 'bad' }] }), null);
  const restored = restoreSession({ version: 1, videos: [video(1), video(1), video(2)], index: 99 });
  assert.equal(restored.videos.length, 2);
  assert.equal(restored.index, 1);
  assert.equal(uniqueVideos([video(1), video(2)], 1).length, 1);
});

test('resume restores the last watched video by ID within its own feed', () => {
  const session = { version: 1, videos: [video(1), video(2), video(3)], index: 0, lastWatchedVideoId: video(2).id, lastWatchedAt: 1234 };
  const restored = restoreSession(session);
  assert.equal(restored.index, 1);
  assert.equal(restored.lastWatchedVideoId, video(2).id);
  assert.equal(restored.lastWatchedAt, 1234);
  assert.equal(restoreSession({ ...session, lastWatchedVideoId: video(9).id }).index, 0);
});

test('duplicate videos are removed before the unique-video limit and on cache restore', () => {
  const repeated = [video(1), video(1), video(2), video(2), video(3)];
  assert.deepEqual(uniqueVideos(repeated, 3).map(v => v.id), [video(1).id, video(2).id, video(3).id]);
  const restored = restoreSession({ version: 1, videos: repeated, index: 4 });
  assert.equal(restored.videos.length, 3);
  assert.equal(restored.index, 2);
  assert.equal(restored.videos[restored.index].id, video(3).id);
});

test('subscriptions delegates latest 1000 and publishes collection progress', async () => {
  const reports = [];
  const mode = modes.find(mode => mode.id === 'subscriptions');
  const result = await mode.collect({
    source: { subscriptions: async (limit, report) => { assert.equal(limit, 1000); report([video(1)]); return [video(1)]; } },
    report: report => reports.push(report),
  });
  assert.equal(result.length, 1);
  assert.equal(reports[0].videos.length, 1);
});

test('discovery uses 30 seeds first, expands breadth-first, deduplicates and caps at 1000', async () => {
  const requested = [];
  const seeds = Array.from({ length: 30 }, (_, i) => video(i));
  const result = await modes[1].collect({
    source: {
      subscriptions: async limit => { assert.equal(limit, 30); return seeds; },
      related: async id => { requested.push(id); const offset = requested.length * 40; return Array.from({ length: 45 }, (_, i) => video(offset + i)); },
    },
    signal: new AbortController().signal,
    report: () => {}, wait: async () => {},
  });
  assert.equal(result.length, 1000);
  assert.equal(new Set(result.map(item => item.id)).size, 1000);
  assert.deepEqual(requested, seeds.slice(0, requested.length).map(item => item.id));
});

test('discovery stops at 100 requests and checks cancellation', async () => {
  let requests = 0;
  const context = {
    source: {
      subscriptions: async () => [video(0)],
      related: async () => [video(++requests)],
    },
    signal: new AbortController().signal,
    report: () => {}, wait: async () => {},
  };
  const result = await modes[1].collect(context);
  assert.equal(requests, 100);
  assert.equal(result.length, 100);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(modes[1].collect({ ...context, signal: controller.signal }), { name: 'AbortError' });
});

test('discovery propagates rate limits immediately and stops repeated failures', async () => {
  let requests = 0;
  const context = {
    source: {
      subscriptions: async () => [video(1), video(2), video(3)],
      related: async () => { requests++; throw new Error('Temporary failure'); },
    },
    signal: new AbortController().signal, report: () => {}, wait: async () => {},
  };
  await assert.rejects(modes[1].collect(context), /Three recommendation/);
  assert.equal(requests, 3);
  requests = 0;
  context.source.related = async () => { requests++; throw Object.assign(new Error('HTTP 429'), { fatal: true }); };
  await assert.rejects(modes[1].collect(context), /429/);
  assert.equal(requests, 1);
});
