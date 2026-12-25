import { VIDEO_ID } from './core.js';

export const SKIP_RECENT = 'skipRecentShuffleVideos';
const HISTORY_PREFIX = 'shuffle-recent:';
const WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 1000;

async function historyKeys() {
  const storage = chrome.storage.local;
  const keys = storage.getKeys ? await storage.getKeys() : Object.keys(await storage.get(null));
  return keys.filter(key => key.startsWith(HISTORY_PREFIX));
}

async function recentEntries(now, prune = false) {
  const keys = await historyKeys();
  const entries = [];
  for (const key of keys) {
    try {
      const [openedAt, accountIndex, channelKey, videoId] = JSON.parse(key.slice(HISTORY_PREFIX.length));
      if (Number.isFinite(openedAt) && openedAt > now - WINDOW_MS &&
          typeof accountIndex === 'string' && typeof channelKey === 'string' &&
          typeof videoId === 'string' && VIDEO_ID.test(videoId)) {
        entries.push({ key, openedAt, accountIndex, channelKey, videoId });
      }
    } catch { /* Ignore malformed local history keys. */ }
  }
  entries.sort((a, b) => b.openedAt - a.openedAt || a.key.localeCompare(b.key));
  const seen = new Set();
  const retained = entries.filter(({ accountIndex, channelKey, videoId }) => {
    const identityAndVideo = JSON.stringify([accountIndex, channelKey, videoId]);
    if (seen.has(identityAndVideo)) return false;
    seen.add(identityAndVideo);
    return seen.size <= MAX_ENTRIES;
  });
  if (prune && retained.length < keys.length) {
    const keep = new Set(retained.map(({ key }) => key));
    await chrome.storage.local.remove(keys.filter(key => !keep.has(key)));
  }
  return retained;
}

async function skipRecentEnabled() {
  const saved = await chrome.storage.local.get(SKIP_RECENT);
  return saved[SKIP_RECENT] === true;
}

export async function readRecentShuffleIds({ accountIndex, channelKey }, now = Date.now()) {
  if (!await skipRecentEnabled()) return new Set();
  const entries = await recentEntries(now);
  return new Set(entries.filter(entry => entry.accountIndex === accountIndex && entry.channelKey === channelKey)
    .map(entry => entry.videoId));
}

export async function recordShuffleOpen({ accountIndex, channelKey }, videoId, openedAt) {
  if (!await skipRecentEnabled()) return;
  // Timestamped keys let concurrent tabs add opens without overwriting each other.
  // Pruning an older key cannot delete a newer open of the same video.
  const key = HISTORY_PREFIX + JSON.stringify([openedAt, accountIndex, channelKey, videoId]);
  await chrome.storage.local.set({ [key]: true });
  await recentEntries(Date.now(), true);
}

export async function clearRecentShuffleHistory() {
  const keys = await historyKeys();
  if (keys.length) await chrome.storage.local.remove(keys);
}
