import { listSavedVideos, savedVideoPrefix } from './saved-videos.js';

async function setupSavedVideos() {
  const heading = document.getElementById('saved-videos-heading');
  const list = document.getElementById('saved-videos-list');
  const message = document.getElementById('saved-videos-status');
  const optionsTab = await chrome.tabs.getCurrent();
  let prefix = null;
  let read = 0;
  let contextRead = 0;

  async function getContext() {
    const tabs = await chrome.tabs.query(optionsTab ? { windowId: optionsTab.windowId } : { active: true, currentWindow: true });
    const contexts = await Promise.all(tabs.filter(tab => tab.id !== optionsTab?.id).map(async tab => {
      try {
        return savedVideoPrefix(await chrome.tabs.sendMessage(tab.id, { type: 'saved-videos-identity' }));
      } catch { return null; }
    }));
    const identities = new Set(contexts.filter(Boolean));
    return identities.size === 1 ? [...identities][0] : null;
  }

  async function render(context) {
    const request = ++read;
    try {
      const videos = await listSavedVideos(context);
      if (request !== read) return;
      const focused = document.activeElement;
      const previousRow = focused.closest('#saved-videos-list li');
      const previousIndex = Array.from(list.children).indexOf(previousRow);
      const rows = videos.map(video => {
        const row = document.createElement('li');
        row.dataset.videoId = video.id;
        const open = document.createElement('a');
        open.href = `https://www.youtube.com/watch?v=${video.id}`;
        open.target = '_blank';
        open.rel = 'noopener noreferrer';
        open.textContent = video.title || 'Untitled YouTube video';
        open.setAttribute('aria-label', `${open.textContent} (opens in a new tab)`);
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = 'Remove';
        remove.setAttribute('aria-label', `Remove ${open.textContent}`);
        remove.addEventListener('click', async () => {
          if (remove.getAttribute('aria-disabled') === 'true') return;
          remove.setAttribute('aria-disabled', 'true');
          try {
            if (await getContext() !== context || prefix !== context) {
              await refreshContext();
              return;
            }
            await chrome.storage.local.remove(context + video.id);
          } catch {
            message.textContent = 'Could not remove the video. Try again.';
          } finally { remove.removeAttribute('aria-disabled'); }
        });
        row.append(open, remove);
        return row;
      });
      list.replaceChildren(...rows);
      message.textContent = rows.length ? '' : 'Bookmark a video in the shuffle toolbar to save it here.';
      if (previousRow) {
        const row = rows.find(row => row.dataset.videoId === previousRow.dataset.videoId) ?? rows[Math.min(previousIndex, rows.length - 1)];
        (row?.querySelector(focused.localName) ?? heading).focus();
      }
    } catch {
      if (request === read) message.textContent = 'Could not load saved videos. Reopen this page to try again.';
    }
  }

  async function refreshContext() {
    const request = ++contextRead;
    let context;
    try { context = await getContext(); }
    catch {
      if (request !== contextRead) return;
      ++read;
      prefix = null;
      list.replaceChildren();
      message.textContent = 'Could not load saved videos. Reopen this page to try again.';
      return;
    }
    if (request !== contextRead) return;
    if (context !== prefix) list.replaceChildren();
    prefix = context;
    if (context) await render(context);
    else {
      ++read;
      message.textContent = optionsTab
        ? 'Open YouTube to see your saved videos. If multiple channels are open, use the extension menu on the YouTube tab you want.'
        : 'Open the extension menu on a signed-in YouTube tab to see saved videos.';
    }
  }

  chrome.storage.local.onChanged.addListener(changes => {
    if (prefix && Object.keys(changes).some(key => key.startsWith(prefix))) void render(prefix);
  });
  window.addEventListener('focus', () => void refreshContext());
  await refreshContext();
}

void setupSavedVideos().catch(() => {
  document.getElementById('saved-videos-status').textContent = 'Could not load saved videos. Reopen this page to try again.';
});
