import { uniqueVideos, VIDEO_ID } from './core.js';

export function savedVideoPrefix(identity) {
  if (typeof identity?.accountIndex !== 'string' || !/^\d+$/.test(identity.accountIndex) ||
      typeof identity.channelKey !== 'string' || !identity.channelKey) return null;
  return `saved-video:${JSON.stringify([identity.accountIndex, identity.channelKey])}:`;
}

export function readSavedVideo(key, value) {
  if (!value || typeof value.id !== 'string' || !key.endsWith(`:${value.id}`) || !Number.isFinite(value.savedAt)) return null;
  const [video] = uniqueVideos([value]);
  return video ? { ...video, savedAt: value.savedAt } : null;
}

export async function listSavedVideos(prefix) {
  const storage = chrome.storage.local;
  const belongsToQueue = key => key.startsWith(prefix) && VIDEO_ID.test(key.slice(prefix.length));
  const entries = storage.getKeys
    ? await storage.get((await storage.getKeys()).filter(belongsToQueue))
    : await storage.get(null);
  return Object.entries(entries).filter(([key]) => belongsToQueue(key))
    .map(([key, value]) => readSavedVideo(key, value)).filter(Boolean)
    .sort((a, b) => a.savedAt - b.savedAt || a.id.localeCompare(b.id));
}

export async function saveVideo(prefix, video) {
  const [cleanVideo] = uniqueVideos([video]);
  if (!cleanVideo || typeof cleanVideo.id !== 'string') throw new Error('Invalid video.');
  const key = prefix + cleanVideo.id;
  // One key per account/channel and video avoids lost updates across tabs.
  const storage = chrome.storage.local;
  if (!readSavedVideo(key, (await storage.get(key))[key])) {
    await storage.set({ [key]: { ...cleanVideo, savedAt: Date.now() } });
  }
}
