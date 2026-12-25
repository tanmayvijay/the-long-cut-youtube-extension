export const VIDEO_ID = /^[\w-]{11}$/;
export const MAX_VIDEOS = 1000;
export const DURATION_RANGE = 'durationRange';

const DURATION_RANGES = {
  '15-30': [15 * 60, 30 * 60],
  '30-60': [30 * 60, 60 * 60],
  '60+': [60 * 60, Infinity],
};

export function normalizeDurationRange(value) {
  return typeof value === 'string' && Object.hasOwn(DURATION_RANGES, value) ? value : 'any';
}

export function createDurationFilter(range) {
  if (normalizeDurationRange(range) === 'any') return () => true;
  const [min, max] = DURATION_RANGES[range];
  return ({ duration }) => {
    if (typeof duration !== 'string') return false;
    const timecode = /^(?:(\d+):)?(\d+):([0-5]\d)$/.exec(duration.trim());
    if (!timecode) return false;
    const [, hours, minutes, seconds] = timecode;
    if (hours !== undefined && !/^[0-5]\d$/.test(minutes)) return false;
    const total = Number(hours ?? 0) * 3600 + Number(minutes) * 60 + Number(seconds);
    return Number.isSafeInteger(total) && total >= min && total < max;
  };
}

export function uniqueVideos(videos, limit = MAX_VIDEOS) {
  const seen = new Set();
  return videos.filter(video => {
    if (!video || !VIDEO_ID.test(video.id || '') || typeof video.title !== 'string' || seen.has(video.id)) return false;
    seen.add(video.id);
    return seen.size <= limit;
  }).map(({ id, title, channel, duration }) => ({
    id, title: title.slice(0, 1000),
    channel: typeof channel === 'string' ? channel.slice(0, 500) : '',
    duration: typeof duration === 'string' ? duration.slice(0, 30) : '',
  }));
}

/** Fisher–Yates: one fixed random permutation, with no repeats on next/back. */
export function shuffle(videos, random = Math.random) {
  const result = [...videos];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

export function shuffleByChannel(videos, random = Math.random) {
  const channels = new Map();
  for (const video of shuffle(videos, random)) {
    // An unknown creator gives no reason to group two videos together.
    const channel = (typeof video.channel === 'string' && video.channel.trim()) || Symbol();
    if (!channels.has(channel)) channels.set(channel, []);
    channels.get(channel).push(video);
  }

  const result = [];
  let previousChannel;
  while (channels.size) {
    // Use the largest remaining group other than the previous one, breaking ties in shuffled order.
    let nextChannel = previousChannel;
    let largest = 0;
    for (const [channel, group] of channels) {
      if (channel === previousChannel || group.length <= largest) continue;
      nextChannel = channel;
      largest = group.length;
    }
    const group = channels.get(nextChannel);
    result.push(group.pop());
    if (!group.length) channels.delete(nextChannel);
    previousChannel = nextChannel;
  }
  return result;
}

export function restoreSession(value) {
  if (!value || value.version !== 1 || !Array.isArray(value.videos)) return null;
  const videos = uniqueVideos(value.videos);
  if (!videos.length) return null;
  // Preserve the intended video even when cleaning duplicates from an older cache.
  const watchedId = value.lastWatchedVideoId || (Number.isInteger(value.index) ? value.videos[value.index]?.id : null);
  const watchedIndex = videos.findIndex(video => video.id === watchedId);
  const index = watchedIndex >= 0 ? watchedIndex : Number.isInteger(value.index) ? Math.min(Math.max(value.index, 0), videos.length - 1) : 0;
  return {
    version: 1, videos,
    index,
    lastWatchedVideoId: watchedIndex >= 0 ? watchedId : null,
    lastWatchedAt: Number.isFinite(value.lastWatchedAt) ? value.lastWatchedAt : null,
    modeId: typeof value.modeId === 'string' ? value.modeId : 'subscriptions',
    accountIndex: /^\d+$/.test(String(value.accountIndex)) ? String(value.accountIndex) : null,
    channelKey: typeof value.channelKey === 'string' ? value.channelKey : null,
    createdAt: typeof value.createdAt === 'number' ? value.createdAt : Date.now(),
  };
}

/** Each mode/identity gets an independent storage entry, avoiding cross-mode overwrites. */
export function feedCacheKey({ accountIndex, channelKey }, modeId) {
  return `shuffle-feed:${JSON.stringify([accountIndex, channelKey, modeId])}`;
}

export function restoreCachedFeed(value, identity, modeId) {
  const session = restoreSession(value);
  return session && session.accountIndex === identity.accountIndex &&
    session.channelKey === identity.channelKey && session.modeId === modeId ? session : null;
}

export const LEGACY_FEED_KEY = 'shuffle-session';

export function latestSavedFeed(saved, identity, modeIds) {
  let latest = null;
  let latestCreatedAt = -Infinity;
  for (const modeId of modeIds) {
    const value = saved[feedCacheKey(identity, modeId)] || saved[LEGACY_FEED_KEY];
    const feed = restoreCachedFeed(value, identity, modeId);
    const createdAt = Number.isFinite(value?.createdAt) ? value.createdAt : -Infinity;
    if (feed && (!latest || createdAt > latestCreatedAt)) {
      latest = feed;
      latestCreatedAt = createdAt;
    }
  }
  return latest;
}

export function randomFeedIndex(feed, currentId, random = Math.random) {
  const currentIndex = feed.videos.findIndex(video => video.id === currentId);
  const excludeCurrent = currentIndex !== -1 && feed.videos.length > 1;
  const index = Math.floor(random() * (feed.videos.length - Number(excludeCurrent)));
  return excludeCurrent && index >= currentIndex ? index + 1 : index;
}

export function abortError() {
  return new DOMException('Collection stopped', 'AbortError');
}

export function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const abort = () => { clearTimeout(timer); reject(abortError()); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, ms);
    signal?.addEventListener('abort', abort, { once: true });
  });
}
