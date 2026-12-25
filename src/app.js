import { extractInitialData, extractVideos, extractContinuation, collectRelatedVideos } from './youtube-data.js';
import { shuffle, uniqueVideos, restoreSession, feedCacheKey, restoreCachedFeed, delay, abortError } from './core.js';
import { modes } from './modes.js';

const ACTIVE_HASH = '#yt-shuffle';
const STORAGE_KEY = 'shuffle-session';
let mounted = false;
let closeToolbar = null;

function bridge(type, args, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const id = crypto.randomUUID();
    const cleanup = () => {
      clearTimeout(timer);
      window.removeEventListener('message', receive);
      signal?.removeEventListener('abort', abort);
    };
    const abort = () => { cleanup(); reject(abortError()); };
    const timer = setTimeout(() => { cleanup(); reject(new Error('YouTube did not respond. Reload this tab and try again.')); }, 30000);
    function receive(event) {
      if (event.source !== window || event.origin !== location.origin || event.data?.source !== 'yt-shuffle-page' || event.data.id !== id) return;
      cleanup();
      if (event.data.error) {
        const error = new Error(event.data.error);
        error.fatal = /HTTP (?:401|403|429)/.test(error.message);
        reject(error);
        return;
      }
      const data = event.data.data || extractInitialData(event.data.html);
      if (!data) return reject(new Error('YouTube returned an unrecognized page. Open YouTube normally to check sign-in or consent, then try again.'));
      resolve(data);
    }
    window.addEventListener('message', receive);
    signal?.addEventListener('abort', abort, { once: true });
    window.postMessage({ source: 'yt-shuffle-extension', id, type, ...args }, location.origin);
  });
}

function createSource(signal) {
  let relatedRequests = 0;
  return {
    get remainingRelatedRequests() { return 100 - relatedRequests; },
    async subscriptions(limit, onPage) {
      let data = await bridge('subscriptions', {}, signal);
      let videos = [];
      const tokens = new Set();
      for (let page = 0; page < 150; page++) {
        signal.throwIfAborted();
        videos = uniqueVideos([...videos, ...extractVideos(data)], limit);
        onPage(videos);
        if (videos.length >= limit) break;
        const token = extractContinuation(data);
        if (!token || tokens.has(token)) break;
        tokens.add(token);
        await delay(700, signal);
        data = await bridge('browse', { token }, signal);
      }
      return videos;
    },
    async related(videoId, onBatch, limit) {
      return collectRelatedVideos(videoId, {
        signal, onBatch, limit,
        canRequest: () => relatedRequests < 100,
        wait: () => delay(700, signal),
        request: args => { relatedRequests++; return bridge('related', args, signal); },
      });
    },
  };
}

async function mount() {
  let hidden = false;
  try { hidden = sessionStorage.getItem('yt-shuffle-hidden') === 'true'; } catch {}
  if (mounted || hidden) return;
  mounted = true;
  const host = document.createElement('div');
  host.id = 'yt-shuffle-host';
  const root = host.attachShadow({ mode: 'open' });
  const stylesheet = document.createElement('link');
  stylesheet.rel = 'stylesheet';
  stylesheet.href = chrome.runtime.getURL('src/viewer.css');
  root.append(stylesheet);
  const shell = document.createElement('div');
  shell.className = 'shell';
  // Only static extension-owned markup; all YouTube text uses textContent below.
  shell.innerHTML = `
    <div class="toolbar" role="region" aria-label="The Long Cut controls">
    <header class="top">
      <div class="brand">The Long <span>Cut</span></div>
      <select aria-label="Video source mode" id="mode"></select>
      <button id="build">Build new feed</button>
      <button id="return" hidden>Return to feed</button>
      <button class="quiet" id="exit">Exit</button>
    </header>
    <nav class="rail" aria-label="Video navigation">
      <button id="previous" aria-label="Previous video (Arrow Up)" title="Previous video · ↑">↑</button>
      <span class="position" id="position">No feed yet</span>
      <button id="next" aria-label="Next video (Arrow Down)" title="Next video · ↓">↓</button>
    </nav>
    <section class="stage" aria-labelledby="heading" hidden><div class="stage-content">
      <button class="quiet panel-close" id="close-panel" aria-label="Close feed panel">×</button>
      <h1 id="heading">Build a shuffled feed</h1>
      <p class="description" id="description"></p>
      <progress id="progress" max="1000" value="0" hidden aria-label="Videos collected"></progress>
      <p class="progress" id="status" role="status" aria-live="polite"></p>
      <div class="actions">
        <button class="primary" id="start">Build shuffled feed</button>
        <button id="resume" hidden>Resume saved feed</button>
        <button id="stop" hidden>Stop collecting</button>
        <button class="primary" id="partial" hidden>Watch collected videos</button>
      </div>
    </div></section>
    </div>
    <div class="notice" role="status" aria-live="polite"></div>
    `;
  root.append(shell);
  document.documentElement.append(host);
  const $ = id => root.getElementById(id);
  const stage = root.querySelector('.stage');
  const notice = root.querySelector('.notice');
  for (const mode of modes) {
    const option = document.createElement('option');
    option.value = mode.id;
    option.textContent = mode.label;
    $('mode').append(option);
  }

  let session = null;
  let accountIndex = null;
  let channelKey = null;
  let closed = false;
  let controller = null;
  let collected = [];
  let collectedSession = null;
  let cacheLoading = false;
  let cacheRead = 0;
  let playing = false;
  let navigating = false;
  let lastWheel = 0;
  let wheelSum = 0;
  let wheelAt = 0;
  let attachedVideo = null;
  let noticeTimer;
  let attemptedVideo = null;
  let originalAutoplay = null;

  function say(message, persistent = false) {
    clearTimeout(noticeTimer);
    notice.textContent = message;
    if (!persistent) noticeTimer = setTimeout(() => { notice.textContent = ''; }, 6500);
  }
  function description() { $('description').textContent = modes.find(mode => mode.id === $('mode').value).description; }
  async function loadModeCache() {
    const read = ++cacheRead;
    const modeId = $('mode').value;
    cacheLoading = true;
    $('start').disabled = true;
    setPlaying(false);
    session = null;
    collected = [];
    collectedSession = null;
    $('partial').hidden = true;
    $('resume').hidden = true;
    $('return').hidden = true;
    $('heading').textContent = 'Build a shuffled feed';
    $('start').textContent = 'Build shuffled feed';
    $('status').textContent = 'Checking cached feed…';
    try {
      const key = feedCacheKey({ accountIndex, channelKey }, modeId);
      const saved = await chrome.storage.local.get(key);
      if (closed || read !== cacheRead) return;
      session = restoreCachedFeed(saved[key], { accountIndex, channelKey }, modeId);
      $('resume').hidden = !session;
      $('resume').textContent = session ? `Resume cached feed · ${session.index + 1} / ${session.videos.length}` : 'Resume cached feed';
      $('status').textContent = session
        ? `${session.videos.length.toLocaleString()} videos cached · created ${new Date(session.createdAt).toLocaleString()}.`
        : 'No cached feed for this mode and YouTube channel yet.';
      try { sessionStorage.setItem('yt-shuffle-mode', modeId); } catch {}
      updateNavigation();
    } catch (error) { say(`Cached feed could not be read: ${error.message}`, true); }
    finally {
      if (!closed && read === cacheRead) { cacheLoading = false; $('start').disabled = false; }
    }
  }
  description();
  function updateNavigation() {
    $('previous').disabled = !playing || controller !== null || session.index <= 0 || navigating;
    $('next').disabled = !playing || controller !== null || session.index >= session.videos.length - 1 || navigating;
    $('position').textContent = session ? `${session.index + 1} / ${session.videos.length}` : 'No feed yet';
  }
  function setPlaying(value) {
    playing = value;
    if (value) stage.hidden = true;
    updateNavigation();
  }
  function renderVideo() {
    setPlaying(true);
  }
  async function saveAndOpen(index = session?.index) {
    if (navigating || !session) return;
    navigating = true;
    updateNavigation();
    try {
      const currentIdentity = await bridge('account', {});
      if (currentIdentity.accountIndex !== accountIndex || currentIdentity.channelKey !== channelKey) {
        throw new Error('YouTube account or channel changed. Reload and build a feed for the current channel.');
      }
      const nextSession = { ...session, index };
      const id = nextSession.videos[index].id;
      $('mode').disabled = true;
      $('start').disabled = true;
      if (location.pathname !== '/watch' || new URLSearchParams(location.search).get('v') !== id) {
        say('Opening next video…', true);
        await bridge('navigate', { videoId: id });
      }
      if (closed) return;
      nextSession.lastWatchedVideoId = id;
      nextSession.lastWatchedAt = Date.now();
      await chrome.storage.local.set({ [feedCacheKey(nextSession, nextSession.modeId)]: nextSession });
      try { sessionStorage.setItem('yt-shuffle-active', 'true'); sessionStorage.setItem('yt-shuffle-mode', nextSession.modeId); } catch {}
      session = nextSession;
      attemptedVideo = null;
      navigating = false;
      renderVideo();
      $('resume').textContent = `Resume cached feed · ${session.index + 1} / ${session.videos.length}`;
      window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
      say('');
      syncPlayer();
    } catch (error) {
      navigating = false;
      updateNavigation();
      say(`Could not open your feed: ${error.message}`, true);
    } finally {
      navigating = false;
      if (!closed) { $('mode').disabled = false; $('start').disabled = false; updateNavigation(); }
    }
  }
  function move(delta) {
    if (!playing || !session || controller || navigating) return;
    const index = session.index + delta;
    if (index < 0 || index >= session.videos.length) {
      say(index < 0 ? 'You are at the first video.' : 'You reached the end. Build a new feed to keep watching.');
      return;
    }
    void saveAndOpen(index);
  }
  async function useCollected() {
    if (controller || !collected.length) return;
    session = collectedSession || { version: 1, videos: shuffle(uniqueVideos(collected)), index: 0, modeId: $('mode').value, accountIndex, channelKey, createdAt: Date.now() };
    await saveAndOpen();
  }
  async function collect() {
    if (controller || cacheLoading) return;
    try {
      ({ accountIndex, channelKey } = await bridge('account', {}));
      if (session && (session.accountIndex !== accountIndex || session.channelKey !== channelKey)) session = null;
    } catch (error) { say(error.message, true); return; }
    if (closed) return;
    setPlaying(false);
    stage.hidden = false;
    collected = [];
    collectedSession = null;
    controller = new AbortController();
    const signal = controller.signal;
    $('heading').textContent = 'Building your next watch.';
    $('status').textContent = 'Reading your subscription feed…';
    $('progress').value = 0;
    $('progress').hidden = false;
    $('stop').hidden = false;
    $('start').hidden = true;
    $('resume').hidden = true;
    $('partial').hidden = true;
    $('build').disabled = true;
    $('mode').disabled = true;
    updateNavigation();
    let cacheResult = false;
    try {
      collected = await modes.find(mode => mode.id === $('mode').value).collect({
        source: createSource(signal), signal,
        wait: () => delay(900, signal),
        report: ({ videos, message }) => {
          collected = uniqueVideos(videos);
          $('status').textContent = message;
          $('progress').value = collected.length;
          $('stop').textContent = collected.length ? `Stop · keep ${collected.length} videos` : 'Stop collecting';
        },
      });
      cacheResult = true;
      $('heading').textContent = collected.length ? 'Your feed is ready.' : 'No regular videos found.';
      $('status').textContent = collected.length
        ? `${collected.length.toLocaleString()} unique videos collected${collected.length < 1000 ? ' · YouTube returned fewer than 1,000 within the collection limit' : ''}.`
        : 'Check your YouTube sign-in and subscriptions, then try again.';
    } catch (error) {
      cacheResult = error.name === 'AbortError';
      $('heading').textContent = error.name === 'AbortError' ? 'Collection stopped.' : 'Collection interrupted.';
      $('status').textContent = error.name === 'AbortError' ? `${collected.length} videos kept. Watch these or start again.` : `${error.message} ${collected.length ? `${collected.length} collected videos are still available.` : ''}`;
    } finally {
      controller = null;
      if (closed) return;
      if (cacheResult && collected.length) {
        collectedSession = { version: 1, videos: shuffle(uniqueVideos(collected)), index: 0, modeId: $('mode').value, accountIndex, channelKey, createdAt: Date.now() };
        try {
          await chrome.storage.local.set({ [feedCacheKey(collectedSession, collectedSession.modeId)]: collectedSession });
          session = collectedSession;
          $('status').textContent += ' Latest feed cached automatically.';
        } catch (error) { say(`Feed is ready but could not be cached: ${error.message}`, true); }
      }
      if (closed) return;
      $('progress').hidden = true;
      $('stop').hidden = true;
      $('start').hidden = false;
      $('start').textContent = 'Collect again';
      $('partial').hidden = !collected.length;
      $('partial').textContent = `Watch ${collected.length.toLocaleString()} shuffled videos`;
      $('resume').hidden = !session;
      $('build').disabled = false;
      $('mode').disabled = false;
      updateNavigation();
    }
  }
  function ended() { say('Video finished. Scroll or press ↓ when you’re ready for the next one.', true); }
  function syncPlayer() {
    if (!playing || !session || controller || navigating) return;
    const currentId = new URLSearchParams(location.search).get('v');
    const outsideFeed = currentId !== session.videos[session.index].id;
    $('return').hidden = !outsideFeed;
    $('position').textContent = outsideFeed ? 'Related video' : `${session.index + 1} / ${session.videos.length}`;
    const player = document.querySelector('#movie_player');
    const toggle = player?.querySelector('.ytp-autonav-toggle-button');
    if (toggle && originalAutoplay === null) {
      originalAutoplay = toggle.getAttribute('aria-checked') === 'true';
      // sessionStorage survives our full watch-page navigations and remains tab-local.
      try { sessionStorage.setItem('yt-shuffle-original-autoplay', String(originalAutoplay)); } catch {}
    }
    if (toggle?.getAttribute('aria-checked') === 'true') toggle.click();
    const video = player?.querySelector('video');
    if (video && video !== attachedVideo) {
      attachedVideo?.removeEventListener('ended', ended);
      attachedVideo = video;
      video.addEventListener('ended', ended);
    }
    if (video?.readyState >= 2 && attemptedVideo !== video) {
      attemptedVideo = video;
      video.play().catch(() => say('Press play in the player to begin. Browser autoplay requires a gesture.'));
    }
    if (!player) say('Waiting for YouTube’s player. If this video is unavailable, press ↓ to skip.');
  }
  function keydown(event) {
    const target = event.composedPath()[0];
    if (target instanceof Element && (target.closest('input, select, textarea, [contenteditable]:not([contenteditable="false"]), [role="textbox"]') || target.isContentEditable)) return;
    // The native page keeps its keyboard behavior, including comment navigation and dialogs.
    if (!event.composedPath().includes(host)) return;
    if (event.key === 'Escape' && !document.fullscreenElement) { event.preventDefault(); exit(); }
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (target instanceof Element && target.closest('#movie_player, [role="slider"], [role="menu"], [role="listbox"]')) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopImmediatePropagation();
      move(event.key === 'ArrowDown' ? 1 : -1);
    }
  }
  function wheel(event) {
    if (!playing || event.ctrlKey || !event.composedPath().includes(root.querySelector('.rail'))) return;
    event.preventDefault();
    const now = Date.now();
    if (now - lastWheel < 900) return;
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? innerHeight : 1);
    if (now - wheelAt > 180 || Math.sign(delta) !== Math.sign(wheelSum)) wheelSum = 0;
    wheelAt = now;
    wheelSum += delta;
    if (Math.abs(wheelSum) < 70) return;
    lastWheel = now;
    move(wheelSum > 0 ? 1 : -1);
    wheelSum = 0;
  }
  function exit() {
    closed = true;
    controller?.abort();
    clearInterval(playerTimer);
    clearTimeout(noticeTimer);
    attachedVideo?.removeEventListener('ended', ended);
    window.removeEventListener('keydown', keydown, true);
    window.removeEventListener('wheel', wheel, true);
    window.removeEventListener('hashchange', onHash);
    window.removeEventListener('click', watchLink, true);
    // Restore autoplay only if we disabled it in this document.
    const toggle = document.querySelector('.ytp-autonav-toggle-button');
    if (originalAutoplay === true && toggle?.getAttribute('aria-checked') === 'false') toggle.click();
    try { sessionStorage.removeItem('yt-shuffle-original-autoplay'); } catch {}
    try { sessionStorage.removeItem('yt-shuffle-active'); } catch {}
    try { sessionStorage.setItem('yt-shuffle-hidden', 'true'); } catch {}
    host.remove();
    if (location.hash === ACTIVE_HASH) history.replaceState(null, '', location.pathname + location.search);
    mounted = false;
    closeToolbar = null;
    window.dispatchEvent(new Event('resize'));
  }
  function onHash() {
    if (playing && location.pathname !== '/watch') {
      setPlaying(false);
      $('return').hidden = !session;
    }
  }
  function watchLink(event) {
    if (!playing || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.composedPath().find(node => node instanceof HTMLAnchorElement);
    if (!link || link.target === '_blank' || link.hasAttribute('download') || event.composedPath().includes(host)) return;
    const url = new URL(link.href, location.href);
    if (url.origin !== location.origin || url.pathname !== '/watch' || !url.searchParams.get('v')) return;
    // Keep related-video clicks in the canvas, without changing the saved shuffled sequence.
    event.preventDefault();
    event.stopImmediatePropagation();
    // Playlist/mix playback advances independently of YouTube's autoplay toggle.
    for (const key of ['list', 'index', 'start_radio', 'playnext']) url.searchParams.delete(key);
    void bridge('navigate', { videoId: url.searchParams.get('v') }).then(() => {
      attemptedVideo = null;
      syncPlayer();
    }).catch(error => say(error.message, true));
  }
  $('mode').addEventListener('change', () => { description(); stage.hidden = false; void loadModeCache(); });
  $('start').addEventListener('click', () => void collect());
  $('build').addEventListener('click', () => { stage.hidden = !stage.hidden; });
  $('close-panel').addEventListener('click', () => { stage.hidden = true; });
  $('stop').addEventListener('click', () => controller?.abort());
  $('partial').addEventListener('click', () => void useCollected());
  $('resume').addEventListener('click', () => void saveAndOpen());
  $('return').addEventListener('click', () => void saveAndOpen());
  $('previous').addEventListener('click', () => move(-1));
  $('next').addEventListener('click', () => move(1));
  $('exit').addEventListener('click', exit);
  window.addEventListener('keydown', keydown, true);
  window.addEventListener('wheel', wheel, { capture: true, passive: false });
  window.addEventListener('hashchange', onHash);
  window.addEventListener('click', watchLink, true);
  const playerTimer = setInterval(syncPlayer, 1000);
  closeToolbar = exit;
  setPlaying(false);
  $('start').disabled = true;
  $('build').disabled = true;
  try {
    ({ accountIndex, channelKey } = await bridge('account', {}));
    try {
      const autoplay = sessionStorage.getItem('yt-shuffle-original-autoplay');
      if (autoplay !== null) originalAutoplay = autoplay === 'true';
    } catch {}
    const saved = await chrome.storage.local.get(STORAGE_KEY);
    if (closed) return;
    // Migrate the previous single saved queue without replacing a newer mode cache.
    const legacy = restoreSession(saved[STORAGE_KEY]);
    if (legacy && legacy.accountIndex === accountIndex && legacy.channelKey === channelKey) {
      const key = feedCacheKey(legacy, legacy.modeId);
      const existing = await chrome.storage.local.get(key);
      if (!existing[key]) await chrome.storage.local.set({ [key]: legacy });
    }
    let selectedMode = legacy?.modeId;
    try { selectedMode = sessionStorage.getItem('yt-shuffle-mode') || selectedMode; } catch {}
    if (modes.some(mode => mode.id === selectedMode)) $('mode').value = selectedMode;
    description();
    await loadModeCache();
    if (closed) return;
    if (session) {
      if (modes.some(mode => mode.id === session.modeId)) $('mode').value = session.modeId;
      description();
      $('resume').hidden = false;
      const currentId = new URLSearchParams(location.search).get('v');
      let activeTab = false;
      try { activeTab = sessionStorage.getItem('yt-shuffle-active') === 'true'; } catch {}
      if (location.pathname === '/watch' && currentId && activeTab) renderVideo();
      else $('status').textContent = `${session.videos.length} videos saved · ready to resume.`;
    }
    $('start').disabled = false;
    $('build').disabled = false;
  } catch (error) { say(`YouTube account could not be initialized: ${error.message}. Reload this tab to retry.`, true); }
  syncPlayer();
}

window.addEventListener('hashchange', () => { void mount(); });
export function toggleToolbar() {
  if (mounted) closeToolbar?.();
  else {
    try { sessionStorage.removeItem('yt-shuffle-hidden'); } catch {}
    void mount();
  }
}
void mount();
