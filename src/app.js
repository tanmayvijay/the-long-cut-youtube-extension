import { readSavedVideo, savedVideoPrefix, saveVideo } from './saved-videos.js';
import { extractInitialData, extractVideos, extractContinuation, collectRelatedVideos } from './youtube-data.js';
import { shuffleByChannel, uniqueVideos, restoreSession, feedCacheKey, restoreCachedFeed, delay, abortError } from './core.js';
import { modes } from './modes.js';
import { LEGACY_FEED_KEY, latestSavedFeed, randomFeedIndex } from './core.js';
import { SHOW_SHUFFLE_OVERLAY, watchBooleanPreference, watchHideShorts } from './preferences.js';
import { DURATION_RANGE, createDurationFilter, normalizeDurationRange } from './core.js';

const ACTIVE_HASH = '#yt-shuffle';
let mounted = false;
let closeToolbar = null;
let toolbarCommands = null;
let surprisePending = false;

// The page preference remains active when the shuffle toolbar is hidden.
void watchHideShorts(enabled => {
  document.documentElement.toggleAttribute('data-tlc-hide-shorts', enabled);
}).catch(error => console.error('The Long Cut could not load its settings.', error));

import { readRecentShuffleIds, recordShuffleOpen } from './recent-shuffle.js';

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

function createSource(signal, durationRange) {
  const acceptsVideo = createDurationFilter(durationRange);
  let relatedRequests = 0;
  return {
    acceptsVideo,
    get remainingRelatedRequests() { return 100 - relatedRequests; },
    async subscriptions(limit, onPage, { seedsOnly = false } = {}) {
      let data = await bridge('subscriptions', {}, signal);
      let videos = [];
      const tokens = new Set();
      for (let page = 0; page < 150; page++) {
        signal.throwIfAborted();
        videos = uniqueVideos([...videos, ...extractVideos(data, seedsOnly ? undefined : acceptsVideo)], limit);
        onPage(videos);
        if (videos.length >= limit) break;
        const token = extractContinuation(data);
        if (!token || tokens.has(token) || page === 149) break;
        tokens.add(token);
        await delay(700, signal);
        data = await bridge('browse', { token }, signal);
      }
      return videos;
    },
    async related(videoId, onBatch, limit) {
      return collectRelatedVideos(videoId, {
        signal, onBatch, limit, acceptsVideo,
        canRequest: () => relatedRequests < 100,
        wait: () => delay(700, signal),
        request: args => { relatedRequests++; return bridge('related', args, signal); },
      });
    },
  };
}

async function mount() {
  if (mounted) return;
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
      <img class="brand" src="${chrome.runtime.getURL('icons/icon-32.png')}" alt="" title="The Long Cut" width="28" height="28">
      <select aria-label="Video source mode" id="mode" disabled>
        <button type="button">
          <selectedcontent></selectedcontent>
          <svg class="mode-chevron" viewBox="0 0 12 12" aria-hidden="true"><path d="m3 4.5 3 3 3-3"/></svg>
        </button>
      </select>
      <button id="reload" aria-label="Reload feed" title="Reload feed" disabled>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 5v5h-5M20 10a8 8 0 1 0 .1 4"/></svg>
      </button>
      <button id="pause" aria-label="Pause collection and keep collected videos" title="Pause collection and keep collected videos" hidden>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5v14m6-14v14"/></svg>
      </button>
      <nav class="rail" aria-label="Video navigation">
        <button id="previous" aria-label="Previous video (Arrow Up)" title="Previous video · ↑" disabled>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5m-6 6 6-6 6 6"/></svg>
        </button>
        <button class="primary" id="play" aria-label="Play feed" title="Play feed" disabled>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path class="play-icon" d="m8 5 11 7-11 7Z"/></svg>
        </button>
        <button id="next" aria-label="Next video (Arrow Down)" title="Next video · ↓" disabled>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14m-6-6 6 6 6-6"/></svg>
        </button>
      </nav>
      <button id="bookmark" aria-label="Save for later" aria-pressed="false" title="Save for later" disabled>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4h12v16l-6-4-6 4Z"/></svg>
      </button>
      <p id="collection-status" role="status" hidden></p>
    </div>
    <div class="notice" role="status" aria-live="polite"></div>
    `;
  root.append(shell);
  document.documentElement.append(host);
  const $ = id => root.getElementById(id);
  const rail = root.querySelector('.rail');
  const notice = root.querySelector('.notice');
  const bookmark = $('bookmark');
  for (const mode of modes) {
    const option = document.createElement('option');
    option.value = mode.id;
    option.setAttribute('aria-label', mode.label);
    const icon = document.createElement('span');
    icon.className = 'mode-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = mode.icon;
    const label = document.createElement('span');
    label.className = 'mode-label';
    label.textContent = mode.label;
    option.append(icon, ' ', label);
    $('mode').append(option);
  }

  let session = null;
  let accountIndex = null;
  let channelKey = null;
  let closed = false;
  let controller = null;
  let pendingFeed = null;
  let initializing = true;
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
  let bookmarkKey = null;
  let bookmarkRead = 0;
  let savingBookmark = false;
  try {
    const autoplay = sessionStorage.getItem('yt-shuffle-original-autoplay');
    if (autoplay !== null) originalAutoplay = autoplay === 'true';
  } catch {}

  function say(message, persistent = false) {
    clearTimeout(noticeTimer);
    notice.textContent = message;
    if (!persistent) noticeTimer = setTimeout(() => { notice.textContent = ''; }, 6500);
  }
  function selectedMode() { return modes.find(mode => mode.id === $('mode').value); }

  function currentBookmark() {
    if (!playing || !session || initializing || cacheLoading || controller || navigating) return null;
    const video = session.videos[session.index];
    const prefix = savedVideoPrefix(session);
    if (!prefix || location.pathname !== '/watch' || new URLSearchParams(location.search).get('v') !== video.id) return null;
    return { key: prefix + video.id, prefix, video };
  }

  function showBookmark(saved) {
    bookmark.setAttribute('aria-pressed', String(saved));
    bookmark.title = saved ? 'Remove from Saved for later' : 'Save for later';
  }

  async function syncBookmark() {
    const key = currentBookmark()?.key ?? null;
    if (key === bookmarkKey) return;
    bookmarkKey = key;
    const read = ++bookmarkRead;
    showBookmark(false);
    bookmark.disabled = true;
    if (!key) return;
    try {
      const entries = await chrome.storage.local.get(key);
      if (!closed && read === bookmarkRead) {
        showBookmark(Boolean(readSavedVideo(key, entries[key])));
        bookmark.disabled = false;
      }
    } catch (error) {
      console.error('The Long Cut could not read this bookmark.', error);
    }
  }

  function updateBookmarkFromStorage(changes) {
    if (!bookmarkKey || !Object.hasOwn(changes, bookmarkKey)) return;
    ++bookmarkRead;
    showBookmark(Boolean(readSavedVideo(bookmarkKey, changes[bookmarkKey].newValue)));
    bookmark.disabled = false;
  }

  async function toggleBookmark() {
    const entry = currentBookmark();
    if (!entry || bookmark.disabled || savingBookmark) return;
    const remove = bookmark.getAttribute('aria-pressed') === 'true';
    savingBookmark = true;
    try {
      const identity = await getYouTubeIdentity();
      if (closed || currentBookmark()?.key !== entry.key) return;
      if (savedVideoPrefix(identity) !== entry.prefix) {
        say('YouTube channel changed. Reload the feed before saving videos.');
        return;
      }
      if (remove) await chrome.storage.local.remove(entry.key);
      else await saveVideo(entry.prefix, entry.video);
      if (!closed) say(remove ? 'Removed from Saved for later.' : 'Saved for later. Find it in the extension menu.');
    } catch {
      if (!closed) say('Could not update Saved for later. Try again.');
    } finally { savingBookmark = false; }
  }

  async function loadModeCache() {
    const read = ++cacheRead;
    const mode = selectedMode();
    $('mode').title = `${mode.label} — ${mode.description}`;
    cacheLoading = true;
    playing = false;
    session = null;
    pendingFeed = null;
    updateControls();
    try {
      const key = feedCacheKey({ accountIndex, channelKey }, mode.id);
      const saved = await chrome.storage.local.get(key);
      if (closed || read !== cacheRead) return;
      session = restoreCachedFeed(saved[key], { accountIndex, channelKey }, mode.id);
      try { sessionStorage.setItem('yt-shuffle-mode', mode.id); } catch {}
    } catch (error) { say(`Cached feed could not be read: ${error.message}`, true); }
    finally {
      if (!closed && read === cacheRead) {
        cacheLoading = false;
        updateControls();
      }
    }
  }

  function updateControls() {
    const collecting = controller !== null;
    const busy = initializing || cacheLoading || collecting || navigating;
    const feed = pendingFeed || session;
    const canNavigate = playing && session && !busy;
    $('mode').disabled = initializing || collecting || navigating;
    $('reload').hidden = collecting;
    $('reload').disabled = busy;
    $('pause').hidden = !collecting;
    $('pause').disabled = controller?.signal.aborted === true;
    $('play').disabled = busy || !feed;
    $('play').title = feed ? `Play feed · ${feed.index + 1} of ${feed.videos.length}` : 'Use Reload to build a feed first';
    $('previous').disabled = !canNavigate || session.index <= 0;
    $('next').disabled = !canNavigate || session.index >= session.videos.length - 1;
    void syncBookmark();
  }

  async function saveAndOpen(index, feed = session) {
    if (navigating || controller || !feed) return;
    const focusedButton = root.activeElement?.closest('.rail button');
    navigating = true;
    updateControls();
    try {
      const currentIdentity = await bridge('account', {});
      if (closed) return;
      if (currentIdentity.accountIndex !== feed.accountIndex || currentIdentity.channelKey !== feed.channelKey) {
        throw new Error('YouTube account or channel changed. Reload and build a feed for the current channel.');
      }
      const nextSession = { ...feed, index };
      const id = nextSession.videos[index].id;
      if (location.pathname !== '/watch' || new URLSearchParams(location.search).get('v') !== id) {
        say('Opening next video…', true);
        await bridge('navigate', { videoId: id });
      }
      if (closed) return;
      nextSession.lastWatchedVideoId = id;
      nextSession.lastWatchedAt = Date.now();
      const historySaved = recordShuffleOpen(nextSession, id, nextSession.lastWatchedAt)
        .then(() => true, () => false);
      let cacheError = null;
      try {
        await chrome.storage.local.set({ [feedCacheKey(nextSession, nextSession.modeId)]: nextSession });
      } catch (error) { cacheError = error; }
      const savedHistory = await historySaved;
      if (closed) return;
      try {
        if (cacheError) sessionStorage.removeItem('yt-shuffle-active');
        else sessionStorage.setItem('yt-shuffle-active', 'true');
        sessionStorage.setItem('yt-shuffle-mode', nextSession.modeId);
      } catch {}
      session = nextSession;
      ({ accountIndex, channelKey } = nextSession);
      $('mode').value = nextSession.modeId;
      const mode = selectedMode();
      $('mode').title = `${mode.label} — ${mode.description}`;
      pendingFeed = null;
      attemptedVideo = null;
      playing = true;
      window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
      if (cacheError) say(`Playing in this tab, but your place could not be saved: ${cacheError.message}`, true);
      else if (!savedHistory) say('Playing in this tab, but recent shuffle history could not be saved.', true);
      else say('');
    } catch (error) {
      if (!closed) say(`Could not open your feed: ${error.message}`, true);
      return;
    } finally {
      navigating = false;
      if (!closed) {
        updateControls();
        if (focusedButton && !root.activeElement && document.activeElement === document.body) {
          (focusedButton.disabled ? $('play') : focusedButton).focus();
        }
      }
    }
    syncPlayer();
    return true;
  }
  function move(delta) {
    if (!playing || !session || controller || navigating) return;
    const index = session.index + delta;
    if (index < 0 || index >= session.videos.length) {
      say(index < 0 ? 'You are at the first video.' : 'You reached the end. Use Reload to build another feed.');
      return;
    }
    void saveAndOpen(index);
  }

  async function collect(expectedIdentity) {
    if (initializing || controller || cacheLoading || navigating) return;
    const mode = selectedMode();
    controller = new AbortController();
    const { signal } = controller;
    const progress = $('collection-status');
    const restoreFocus = root.activeElement === $('reload');
    progress.hidden = false;
    progress.textContent = 'Checking your YouTube channel…';
    say('');
    updateControls();
    if (restoreFocus) $('pause').focus();
    let collected = [];
    let recentIds = new Set();
    let historyUnavailable = false;
    let cacheResult = false;
    let message;
    let persistent = false;
    try {
      const saved = await chrome.storage.local.get(DURATION_RANGE);
      const durationRange = normalizeDurationRange(saved[DURATION_RANGE]);
      signal.throwIfAborted();
      ({ accountIndex, channelKey } = await bridge('account', {}, signal));
      signal.throwIfAborted();
      if (expectedIdentity && (accountIndex !== expectedIdentity.accountIndex || channelKey !== expectedIdentity.channelKey)) {
        throw new Error('YouTube account or channel changed. Reopen the popup to build a feed.');
      }
      if (session && (session.accountIndex !== accountIndex || session.channelKey !== channelKey)) session = null;
      pendingFeed = null;
      playing = false;
      try { sessionStorage.removeItem('yt-shuffle-active'); } catch {}
      try {
        recentIds = await readRecentShuffleIds({ accountIndex, channelKey });
      } catch { historyUnavailable = true; }
      signal.throwIfAborted();
      progress.textContent = 'Reading your subscription feed…';
      collected = await mode.collect({
        source: createSource(signal, durationRange), signal,
        wait: () => delay(900, signal),
        report: ({ videos, message }) => {
          collected = uniqueVideos(videos);
          const eligibleCount = collected.filter(video => !recentIds.has(video.id)).length;
          progress.textContent = eligibleCount === collected.length ? message
            : `${message} · ${eligibleCount.toLocaleString()} after skipping repeats`;
        },
      });
      cacheResult = true;
      const emptyMessage = durationRange === 'any'
        ? 'No regular videos found. Check your YouTube sign-in and subscriptions.'
        : 'No videos found for this watch length. Choose a different range in Settings and try again.';
      message = collected.length ? 'Feed ready.' : emptyMessage;
    } catch (error) {
      cacheResult = error.name === 'AbortError';
      persistent = !cacheResult;
      message = cacheResult ? 'Collection paused.' : error.message;
    }
    if (closed) return;
    $('pause').disabled = true;
    const eligible = collected.filter(video => !recentIds.has(video.id));
    const excluded = collected.length - eligible.length;
    if (historyUnavailable) {
      message += ' Recent shuffle history could not be read; repeats may be included.';
      persistent = true;
    } else if (excluded) {
      if (eligible.length) {
        message += ` Skipped ${excluded.toLocaleString()} recent ${excluded === 1 ? 'video' : 'videos'}.`;
      } else {
        const noEligible = 'No new videos left after skipping recent plays. Your saved feed, if any, is unchanged.';
        message = cacheResult && !signal.aborted ? noEligible : `${message} ${noEligible}`;
        persistent = true;
      }
      collected = eligible;
    }
    if (collected.length) {
      pendingFeed = { version: 1, videos: shuffleByChannel(uniqueVideos(collected)), index: 0, modeId: mode.id, accountIndex, channelKey, createdAt: Date.now() };
      message += ` ${pendingFeed.videos.length.toLocaleString()} videos available. Press Play to watch.`;
      if (cacheResult) {
        progress.textContent = 'Saving your feed…';
        try {
          await chrome.storage.local.set({ [feedCacheKey(pendingFeed, mode.id)]: pendingFeed });
          session = pendingFeed;
          pendingFeed = null;
        } catch (error) {
          message += ` Could not cache the feed: ${error.message}`;
          persistent = true;
        }
      }
    }
    if (closed) return;
    controller = null;
    progress.hidden = true;
    updateControls();
    if (restoreFocus && !root.activeElement && document.activeElement === document.body) {
      (session || pendingFeed ? $('play') : $('reload')).focus();
    }
    say(message, persistent);
  }
  function ended() {
    if (playing && !controller && !navigating) say('Video finished. Scroll or press ↓ when you’re ready for the next one.', true);
  }
  function syncPlayer() {
    void syncBookmark();
    if (!playing || !session || controller || navigating) return;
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
    if (event.key === 'Escape' && !document.fullscreenElement) {
      event.preventDefault();
      void setToolbarVisible(false).catch(() => say('Could not disable the overlay. Try again.', true));
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (target instanceof Element && target.closest('#movie_player, [role="slider"], [role="menu"], [role="listbox"]')) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopImmediatePropagation();
      move(event.key === 'ArrowDown' ? 1 : -1);
    }
  }
  function wheel(event) {
    if (!playing || event.ctrlKey || !event.composedPath().includes(rail)) return;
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
    document.removeEventListener('yt-navigate-finish', syncBookmark);
    chrome.storage.local.onChanged.removeListener(updateBookmarkFromStorage);
    // Restore autoplay only if we disabled it in this document.
    const toggle = document.querySelector('.ytp-autonav-toggle-button');
    if (originalAutoplay === true && toggle?.getAttribute('aria-checked') === 'false') toggle.click();
    try { sessionStorage.removeItem('yt-shuffle-original-autoplay'); } catch {}
    try { sessionStorage.removeItem('yt-shuffle-active'); } catch {}
    host.remove();
    if (location.hash === ACTIVE_HASH) history.replaceState(null, '', location.pathname + location.search);
    mounted = false;
    closeToolbar = null;
    toolbarCommands = null;
    window.dispatchEvent(new Event('resize'));
  }
  function onHash() {
    if (playing && location.pathname !== '/watch') {
      playing = false;
      updateControls();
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
  $('mode').addEventListener('change', () => {
    try { sessionStorage.removeItem('yt-shuffle-active'); } catch {}
    say('');
    void loadModeCache();
  });
  $('reload').addEventListener('click', () => void collect());
  $('pause').addEventListener('click', () => {
    $('pause').disabled = true;
    controller?.abort();
  });
  $('play').addEventListener('click', () => {
    const feed = pendingFeed || session;
    if (feed) void saveAndOpen(feed.index, feed);
  });
  $('previous').addEventListener('click', () => move(-1));
  $('next').addEventListener('click', () => move(1));
  bookmark.addEventListener('click', () => void toggleBookmark());
  document.addEventListener('yt-navigate-finish', syncBookmark);
  chrome.storage.local.onChanged.addListener(updateBookmarkFromStorage);
  window.addEventListener('keydown', keydown, true);
  window.addEventListener('wheel', wheel, { capture: true, passive: false });
  window.addEventListener('hashchange', onHash);
  window.addEventListener('click', watchLink, true);
  const playerTimer = setInterval(syncPlayer, 1000);
  closeToolbar = exit;
  toolbarCommands = {
    get status() {
      if (controller) return 'building';
      if (initializing || cacheLoading || navigating) return 'busy';
      return 'ready';
    },
    play: saveAndOpen,
    build: collect,
  };
  updateControls();
  try {
    ({ accountIndex, channelKey } = await bridge('account', {}));
    if (closed) return;
    const saved = await chrome.storage.local.get(LEGACY_FEED_KEY);
    if (closed) return;
    // Migrate the previous single saved queue without replacing a newer mode cache.
    const legacy = restoreSession(saved[LEGACY_FEED_KEY]);
    if (legacy && legacy.accountIndex === accountIndex && legacy.channelKey === channelKey) {
      const key = feedCacheKey(legacy, legacy.modeId);
      const existing = await chrome.storage.local.get(key);
      if (!existing[key]) await chrome.storage.local.set({ [key]: legacy });
    }
    let selectedMode = legacy?.modeId;
    try { selectedMode = sessionStorage.getItem('yt-shuffle-mode') || selectedMode; } catch {}
    if (modes.some(mode => mode.id === selectedMode)) $('mode').value = selectedMode;
    await loadModeCache();
    if (closed) return;
    if (session) {
      const currentId = new URLSearchParams(location.search).get('v');
      let activeTab = false;
      try { activeTab = sessionStorage.getItem('yt-shuffle-active') === 'true'; } catch {}
      playing = location.pathname === '/watch' && Boolean(currentId) && activeTab;
    }
    initializing = false;
    updateControls();
  } catch (error) { say(`YouTube account could not be initialized: ${error.message}. Reload this tab to retry.`, true); }
  syncPlayer();
}

export async function isToolbarVisible() {
  await toolbarPreferenceReady;
  return mounted;
}

let toolbarPreferenceVersion = 0;
let toolbarInitialization;

function applyToolbarVisibility(visible) {
  if (!visible) closeToolbar?.();
  else if (!mounted) toolbarInitialization = mount();
}

const toolbarPreferenceReady = watchBooleanPreference(SHOW_SHUFFLE_OVERLAY, visible => {
  toolbarPreferenceVersion++;
  applyToolbarVisibility(visible);
}).catch(error => console.error('The Long Cut could not read the shuffle overlay setting.', error));

export async function setToolbarVisible(visible) {
  await toolbarPreferenceReady;
  await chrome.storage.local.set({ [SHOW_SHUFFLE_OVERLAY]: visible });
  // Reconcile with the latest stored value even if Chrome has not delivered onChanged yet.
  const version = toolbarPreferenceVersion;
  const saved = await chrome.storage.local.get(SHOW_SHUFFLE_OVERLAY);
  if (version === toolbarPreferenceVersion) applyToolbarVisibility(saved[SHOW_SHUFFLE_OVERLAY] === true);
  return mounted;
}

export async function runSurprise(action) {
  await toolbarPreferenceReady;
  if (!document.querySelector('ytd-app')) {
    return document.readyState === 'complete' ? 'unsupported' : 'loading';
  }
  if (surprisePending) return 'busy';
  if (toolbarCommands && toolbarCommands.status !== 'ready') return toolbarCommands.status;
  surprisePending = true;
  try {
    const identity = await bridge('account', {});
    const modeIds = modes.map(mode => mode.id);
    const keys = modeIds.map(modeId => feedCacheKey(identity, modeId));
    const saved = await chrome.storage.local.get([...keys, LEGACY_FEED_KEY]);
    const feed = latestSavedFeed(saved, identity, modeIds);
    if (action === 'play' && !feed) return 'empty';
    if (action === 'build' && feed) return 'has-feed';

    if (!mounted) await setToolbarVisible(true);
    await toolbarInitialization;
    if (!toolbarCommands) return 'busy';
    if (toolbarCommands.status !== 'ready') return toolbarCommands.status;
    if (action === 'build') {
      void toolbarCommands.build(identity);
      return 'building';
    }
    const currentId = location.pathname === '/watch' ? new URLSearchParams(location.search).get('v') : null;
    const opened = await toolbarCommands.play(randomFeedIndex(feed, currentId), feed);
    return opened ? 'opened' : 'failed';
  } finally {
    surprisePending = false;
  }
}

export function getYouTubeIdentity() {
  return bridge('account', {});
}
