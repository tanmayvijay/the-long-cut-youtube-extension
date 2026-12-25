import assert from 'node:assert/strict';
import test from 'node:test';
import { LEGACY_FEED_KEY, feedCacheKey, latestSavedFeed, randomFeedIndex } from '../src/core.js';

const identity = { accountIndex: '1', channelKey: 'channel-a' };
const otherAccount = { ...identity, accountIndex: '2' };
const otherChannel = { ...identity, channelKey: 'channel-b' };
const modeIds = ['subscriptions', 'discovery'];
const videos = [
  { id: 'AAAAAAAAAAA', title: 'First' },
  { id: 'BBBBBBBBBBB', title: 'Second' },
  { id: 'CCCCCCCCCCC', title: 'Third' },
];

function savedFeed(modeId, createdAt, owner = identity) {
  return { version: 1, index: 0, videos, modeId, createdAt, ...owner };
}

test('Surprise Me uses the latest build for the current channel across shuffle modes', () => {
  const subscriptionsKey = feedCacheKey(identity, 'subscriptions');
  const discoveryKey = feedCacheKey(identity, 'discovery');
  const saved = {
    [subscriptionsKey]: { ...savedFeed('subscriptions', 10), lastWatchedAt: 100 },
    [discoveryKey]: savedFeed('discovery', 20),
    [feedCacheKey(otherAccount, 'discovery')]: savedFeed('discovery', 30, otherAccount),
    [feedCacheKey(otherChannel, 'subscriptions')]: savedFeed('subscriptions', 40, otherChannel),
  };

  assert.equal(latestSavedFeed(saved, identity, modeIds).modeId, 'discovery');
  assert.equal(latestSavedFeed({ ...saved, [discoveryKey]: saved[feedCacheKey(otherAccount, 'discovery')] }, identity, modeIds).modeId, 'subscriptions');
  assert.equal(latestSavedFeed({ ...saved, [discoveryKey]: savedFeed('discovery', 40, otherChannel) }, identity, modeIds).modeId, 'subscriptions');
  assert.equal(latestSavedFeed({}, identity, modeIds), null);
});

test('a valid old shuffle can be selected before migration', () => {
  const legacy = savedFeed(undefined, undefined);
  const saved = { [LEGACY_FEED_KEY]: legacy };
  assert.equal(latestSavedFeed(saved, identity, modeIds).modeId, 'subscriptions');
  assert.equal(latestSavedFeed(saved, otherChannel, modeIds), null);

  saved[feedCacheKey(identity, 'discovery')] = savedFeed('discovery', 20);
  assert.equal(latestSavedFeed(saved, identity, modeIds).modeId, 'discovery');

  saved[LEGACY_FEED_KEY] = savedFeed('discovery', 30);
  assert.equal(latestSavedFeed(saved, identity, modeIds).createdAt, 20);
});

test('random selection skips the open video when possible without reshuffling the feed', () => {
  const currentId = videos[1].id;
  const feed = { videos };
  assert.equal(randomFeedIndex(feed, currentId, () => 0), 0);
  assert.equal(randomFeedIndex(feed, currentId, () => 0.99), 2);
  assert.equal(randomFeedIndex(feed, videos[0].id, () => 0), 1);
  assert.equal(randomFeedIndex(feed, videos[2].id, () => 0.99), 1);
  assert.equal(randomFeedIndex(feed, null, () => 0.5), 1);
  assert.equal(randomFeedIndex({ videos: [videos[1]] }, currentId, () => 0.99), 0);
  assert.deepEqual(feed.videos.map(video => video.id), ['AAAAAAAAAAA', 'BBBBBBBBBBB', 'CCCCCCCCCCC']);
});
