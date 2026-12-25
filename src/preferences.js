export const HIDE_SHORTS = 'hideShorts';

export async function watchHideShorts(apply) {
  let changed = false;
  chrome.storage.local.onChanged.addListener(changes => {
    if (!Object.hasOwn(changes, HIDE_SHORTS)) return;
    changed = true;
    apply(changes[HIDE_SHORTS].newValue === true);
  });
  const saved = await chrome.storage.local.get(HIDE_SHORTS);
  // A change from another tab can arrive before the initial read completes.
  if (!changed) apply(saved[HIDE_SHORTS] === true);
}
