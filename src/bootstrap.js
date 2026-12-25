const app = import(chrome.runtime.getURL('src/app.js'));
chrome.runtime.onMessage.addListener(message => {
  if (message?.type === 'toggle-shuffle-toolbar') void app.then(module => module.toggleToolbar());
});
void app.catch(error => {
  console.error('The Long Cut could not start. Reload the tab after reloading the extension.', error);
});
