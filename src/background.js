chrome.action.onClicked.addListener(tab => {
  if (!tab.id) return;
  chrome.tabs.sendMessage(tab.id, { type: 'toggle-shuffle-toolbar' }).catch(() => {
    // On non-YouTube pages, no content script is present. Never open a new tab.
  });
});
