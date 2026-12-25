import { HIDE_SHORTS, HIDE_HOME_FEED, HIDE_WATCH_RELATED, watchBooleanPreference } from './preferences.js';

const status = document.getElementById('status');

const surpriseMessages = {
  loading: 'YouTube is still loading. Try again in a moment.',
  unsupported: 'Open a regular YouTube page to use Surprise Me.',
  busy: 'Wait for the shuffle overlay to finish loading or opening a video, then try again.',
  empty: 'No saved shuffle for this YouTube channel.',
  'has-feed': 'A saved shuffle is ready. Click Surprise Me to watch.',
  building: 'Building a feed. Follow progress in the overlay, then click Surprise Me.',
  opened: 'Opened a video from your saved shuffle.',
  failed: 'Could not open your shuffle. Check the overlay for details and try again.',
};

function setupSurprise(tab, onVisibility) {
  const button = document.getElementById('surprise-button');
  const status = document.getElementById('surprise-status');
  const unavailable = 'Available on YouTube.';
  let build = false;
  button.addEventListener('click', async () => {
    const restoreFocus = document.activeElement === button;
    button.disabled = true;
    status.textContent = build ? 'Starting feed collection…' : 'Looking for your latest saved shuffle…';
    try {
      const state = await chrome.tabs.sendMessage(tab.id, { type: 'shuffle-surprise', build });
      if (!state?.status) throw new Error('Shuffle commands unavailable');
      onVisibility(state.visible);
      build = state.status === 'empty';
      button.textContent = build ? 'Build feed' : 'Surprise Me';
      status.textContent = state.error || surpriseMessages[state.status];
    } catch {
      const currentTab = await chrome.tabs.get(tab.id).catch(() => null);
      status.textContent = currentTab?.status === 'loading' ? surpriseMessages.loading : unavailable;
    } finally {
      button.disabled = false;
      if (restoreFocus && document.activeElement === document.body) button.focus();
    }
  });
  return available => {
    button.disabled = !available && tab?.status !== 'loading';
    status.textContent = available ? 'Play a random video from your latest saved shuffle.'
      : tab?.status === 'loading' ? surpriseMessages.loading : unavailable;
  };
}

async function setupPopup() {
  // The same settings page is also available as a regular Chrome Options tab.
  if (await chrome.tabs.getCurrent()) return;
  document.body.classList.add('popup');
  document.getElementById('overlay').hidden = false;
  const button = document.getElementById('overlay-toggle');
  const overlayStatus = document.getElementById('overlay-status');
  const openYouTube = document.getElementById('open-youtube');
  let renderSurprise;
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
      overlayStatus.textContent = visible ? 'On across YouTube tabs.' : 'Off across YouTube tabs.';
      button.disabled = false;
      openYouTube.hidden = true;
    }
    let visible;
    renderSurprise = setupSurprise(tab, toolbarVisible => {
      if (typeof toolbarVisible !== 'boolean') return;
      visible = toolbarVisible;
      render(visible);
    });
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        visible = await request(!visible);
        render(visible);
        if (document.activeElement === document.body) button.focus();
      } catch {
        overlayStatus.textContent = 'Could not change the overlay. Refresh YouTube and reopen this popup.';
        openYouTube.hidden = false;
      }
    });
    visible = await request();
    render(visible);
    renderSurprise(true);
  } catch {
    overlayStatus.textContent = 'Open YouTube to use the overlay. If you’re already there, refresh the tab.';
    openYouTube.hidden = false;
    if (renderSurprise) renderSurprise(false);
    else document.getElementById('surprise-status').textContent = surpriseMessages.unsupported;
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
