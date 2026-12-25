export const HIDE_SHORTS = 'hideShorts';
export const HIDE_HOME_FEED = 'hideHomeFeed';
export const HIDE_WATCH_RELATED = 'hideWatchRelated';
export const SHOW_SHUFFLE_OVERLAY = 'showShuffleOverlay';

export function watchHideShorts(apply) {
  return watchBooleanPreference(HIDE_SHORTS, apply);
}

export async function watchBooleanPreference(key, apply) {
  let changed = false;
  chrome.storage.local.onChanged.addListener(changes => {
    if (!Object.hasOwn(changes, key)) return;
    changed = true;
    apply(changes[key].newValue === true);
  });
  const saved = await chrome.storage.local.get(key);
  // A change from another tab can arrive before the initial read completes.
  if (!changed) apply(saved[key] === true);
}
