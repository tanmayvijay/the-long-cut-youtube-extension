import { SKIP_RECENT, clearRecentShuffleHistory } from './recent-shuffle.js';

async function setupRecentShuffle() {
  const toggle = document.getElementById('skip-recent-shuffle');
  const clear = document.getElementById('clear-recent-shuffle');
  const status = document.getElementById('recent-shuffle-status');
  const storage = chrome.storage.local;
  let savedValue = false;
  let changed = false;
  storage.onChanged.addListener(changes => {
    if (!Object.hasOwn(changes, SKIP_RECENT)) return;
    changed = true;
    savedValue = toggle.checked = changes[SKIP_RECENT].newValue === true;
  });
  toggle.addEventListener('change', async () => {
    const restoreFocus = document.activeElement === toggle;
    toggle.disabled = true;
    try {
      await storage.set({ [SKIP_RECENT]: toggle.checked });
      status.textContent = 'Saved. Applies the next time you build a feed.';
    } catch {
      toggle.checked = savedValue;
      status.textContent = 'Could not save your setting. Try again.';
    } finally {
      toggle.disabled = false;
      if (restoreFocus && document.activeElement === document.body) toggle.focus();
    }
  });
  clear.addEventListener('click', async () => {
    const restoreFocus = document.activeElement === clear;
    clear.disabled = true;
    try {
      await clearRecentShuffleHistory();
      status.textContent = 'Shuffle history cleared for this Chrome profile.';
    } catch {
      status.textContent = 'Could not clear shuffle history. Try again.';
    } finally {
      clear.disabled = false;
      if (restoreFocus && document.activeElement === document.body) clear.focus();
    }
  });
  try {
    const saved = await storage.get(SKIP_RECENT);
    if (!changed) savedValue = toggle.checked = saved[SKIP_RECENT] === true;
    toggle.disabled = false;
  } catch {
    status.textContent = 'Could not load the shuffle setting. Reload this page to try again.';
  }
}

void setupRecentShuffle();
