import { DURATION_RANGE, normalizeDurationRange } from './core.js';

export async function watchDurationRange(apply) {
  let changed = false;
  chrome.storage.local.onChanged.addListener(changes => {
    if (!Object.hasOwn(changes, DURATION_RANGE)) return;
    changed = true;
    apply(normalizeDurationRange(changes[DURATION_RANGE].newValue));
  });
  const saved = await chrome.storage.local.get(DURATION_RANGE);
  if (!changed) apply(normalizeDurationRange(saved[DURATION_RANGE]));
}

async function setupWatchLength(select, status) {
  let savedRange = 'any';
  try {
    await watchDurationRange(range => {
      savedRange = range;
      select.value = range;
    });
    select.disabled = false;
    status.textContent = '';
  } catch {
    status.textContent = 'Could not load watch length. Reload this page to try again.';
    return;
  }

  select.addEventListener('change', async () => {
    const range = select.value;
    const restoreFocus = document.activeElement === select;
    select.disabled = true;
    try {
      await chrome.storage.local.set({ [DURATION_RANGE]: range });
      status.textContent = 'Saved for the next feed build.';
    } catch {
      select.value = savedRange;
      status.textContent = 'Could not save watch length. Try again.';
    } finally {
      select.disabled = false;
      if (restoreFocus && document.activeElement === document.body) select.focus();
    }
  });
}

const select = globalThis.document?.getElementById('duration-range');
if (select) void setupWatchLength(select, document.getElementById('duration-status'));
