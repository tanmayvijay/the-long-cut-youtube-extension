const app = import(chrome.runtime.getURL('src/app.js'));
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'shuffle-surprise') {
    void app.then(async module => {
      try {
        const status = await module.runSurprise(message.build === true ? 'build' : 'play');
        sendResponse({ status, visible: module.isToolbarVisible() });
      } catch (error) {
        sendResponse({ status: 'failed', error: error.message, visible: module.isToolbarVisible() });
      }
    }).catch(() => sendResponse(null));
    return true;
  }
  if (message?.type !== 'shuffle-toolbar') return;
  void app.then(module => {
    if (typeof message.visible === 'boolean') module.setToolbarVisible(message.visible);
    sendResponse({ visible: module.isToolbarVisible() });
  }).catch(() => sendResponse(null));
  return true;
});
void app.catch(error => {
  console.error('The Long Cut could not start. Reload the tab after reloading the extension.', error);
});
