import { HIDE_SHORTS, HIDE_HOME_FEED, HIDE_WATCH_RELATED, watchBooleanPreference } from './preferences.js';

const status = document.getElementById('status');

async function setupPopup() {
  // The same settings page is also available as a regular Chrome Options tab.
  if (await chrome.tabs.getCurrent()) return;
  document.body.classList.add('popup');
  document.getElementById('overlay').hidden = false;
  const button = document.getElementById('overlay-toggle');
  const overlayStatus = document.getElementById('overlay-status');
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const request = async visible => {
      const state = await chrome.tabs.sendMessage(tab?.id, { type: 'shuffle-toolbar', visible });
      if (typeof state?.visible !== 'boolean') throw new Error('Shuffle overlay unavailable');
      return state.visible;
    };
    function render(visible) {
      button.textContent = visible ? 'Disable' : 'Enable';
      button.dataset.visible = String(visible);
      overlayStatus.textContent = visible ? 'On in this tab.' : 'Off in this tab.';
      button.disabled = false;
    }
    let visible = await request();
    render(visible);
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        visible = await request(!visible);
        render(visible);
        if (document.activeElement === document.body) button.focus();
      } catch {
        overlayStatus.textContent = 'Could not change the overlay. Refresh YouTube and reopen this popup.';
      }
    });
  } catch {
    overlayStatus.textContent = 'Open or refresh a YouTube tab to use the overlay.';
  }
}

void setupPopup().catch(error => console.error('The Long Cut could not open the overlay controls.', error));

async function setupPreference(id, key) {
  const toggle = document.getElementById(id);
  let savedValue = false;
  await watchBooleanPreference(key, enabled => {
    savedValue = enabled;
    toggle.checked = enabled;
  });
  toggle.disabled = false;

  toggle.addEventListener('change', async () => {
    const enabled = toggle.checked;
    const restoreFocus = document.activeElement === toggle;
    toggle.disabled = true;
    try {
      await chrome.storage.local.set({ [key]: enabled });
      status.textContent = 'Saved. Changes apply to open YouTube tabs.';
    } catch {
      toggle.checked = savedValue;
      status.textContent = 'Could not save your setting. Try again.';
    } finally {
      toggle.disabled = false;
      if (restoreFocus && document.activeElement === document.body) toggle.focus();
    }
  });
}

try {
  await Promise.all([
    setupPreference('hide-shorts', HIDE_SHORTS),
    setupPreference('hide-home-feed', HIDE_HOME_FEED),
    setupPreference('hide-watch-related', HIDE_WATCH_RELATED),
  ]);
  if (status.textContent === 'Loading settings…') status.textContent = '';
} catch {
  status.textContent = 'Could not load settings. Reload this page to try again.';
}
