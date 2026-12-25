const app = import(chrome.runtime.getURL('src/app.js'));
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'shuffle-surprise') {
    void app.then(async module => {
      try {
        const status = await module.runSurprise(message.build === true ? 'build' : 'play');
        sendResponse({ status, visible: await module.isToolbarVisible() });
      } catch (error) {
        sendResponse({ status: 'failed', error: error.message, visible: await module.isToolbarVisible() });
      }
    }).catch(() => sendResponse(null));
    return true;
  }
  if (message?.type !== 'shuffle-toolbar') return;
  void app.then(async module => {
    const visible = typeof message.visible === 'boolean'
      ? await module.setToolbarVisible(message.visible)
      : await module.isToolbarVisible();
    sendResponse({ visible });
  }).catch(() => sendResponse(null));
  return true;
});
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== 'saved-videos-identity') return;
  void app.then(module => module.getYouTubeIdentity()).then(sendResponse, () => sendResponse(null));
  return true;
});
void app.catch(error => {
  console.error('The Long Cut could not start. Reload the tab after reloading the extension.', error);
});

void import(chrome.runtime.getURL('src/preferences.js')).then(async ({ HIDE_HOME_FEED, HIDE_WATCH_RELATED, watchBooleanPreference }) => {
  let hideHomeFeed = false;
  let hideWatchRelated = false;
  function updateQuietMode() {
    const root = document.documentElement;
    root.toggleAttribute('data-tlc-hide-home-feed', hideHomeFeed && location.pathname === '/');
    root.toggleAttribute('data-tlc-hide-watch-related', hideWatchRelated && location.pathname === '/watch');
  }
  document.addEventListener('yt-navigate-finish', updateQuietMode);
  window.addEventListener('popstate', updateQuietMode);
  await Promise.all([
    watchBooleanPreference(HIDE_HOME_FEED, enabled => { hideHomeFeed = enabled; updateQuietMode(); }),
    watchBooleanPreference(HIDE_WATCH_RELATED, enabled => { hideWatchRelated = enabled; updateQuietMode(); }),
  ]);
}).catch(error => console.error('The Long Cut could not load quiet mode.', error));
