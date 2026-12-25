// Loaded directly as a classic MAIN-world content script. No extension APIs/imports.
(() => {
  'use strict';
  const REQUEST_SOURCE = 'yt-shuffle-extension';
  const RESPONSE_SOURCE = 'yt-shuffle-page';
  const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
  const MAX_TOKEN_LENGTH = 32768;

  function config(key) {
    return typeof window.ytcfg?.get === 'function' ? window.ytcfg.get(key) : undefined;
  }

  function accountIndex() {
    const value = config('SESSION_INDEX');
    if (!/^\d+$/.test(String(value))) throw new Error('YouTube account context is unavailable. Reload the current YouTube page.');
    return String(value);
  }

  function identity() {
    const channel = config('DELEGATED_SESSION_ID') || config('USER_CHANNEL_ID') || config('DATASYNC_ID');
    if (!channel) throw new Error('YouTube channel context is unavailable. Reload the current YouTube page.');
    return { accountIndex: accountIndex(), channelKey: String(channel) };
  }

  async function authHeaders() {
    const headers = {};
    const session = accountIndex();
    if (session !== undefined && session !== null) headers['x-goog-authuser'] = String(session);
    headers['x-origin'] = location.origin;
    const delegated = config('DELEGATED_SESSION_ID');
    if (delegated) headers['x-goog-pageid'] = String(delegated);
    // Never pass cookies or hashes back across the page bridge.
    const cookie = document.cookie.split(';').map(part => part.trim()).find(part => part.startsWith('SAPISID='));
    if (cookie && window.crypto?.subtle) {
      const sapisid = cookie.slice('SAPISID='.length);
      if (sapisid) {
        const timestamp = Math.floor(Date.now() / 1000);
        const bytes = new TextEncoder().encode(`${timestamp} ${sapisid} ${location.origin}`);
        const digest = await window.crypto.subtle.digest('SHA-1', bytes);
        const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
        headers.Authorization = `SAPISIDHASH ${timestamp}_${hash}`;
      }
    }
    return headers;
  }

  async function request(message) {
    if (message.type === 'account') return { data: identity() };
    if (message.type === 'navigate') {
      if (typeof message.videoId !== 'string' || !VIDEO_ID.test(message.videoId)) throw new Error('Invalid video ID.');
      const app = document.querySelector('ytd-app');
      if (!app) throw new Error('YouTube navigation is unavailable. Reload YouTube and try again.');
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          document.removeEventListener('yt-navigate-finish', finished);
          reject(new Error('YouTube did not finish in-page navigation. Try again or open the video normally.'));
        }, 20000);
        function finished() {
          if (new URLSearchParams(location.search).get('v') !== message.videoId) return;
          clearTimeout(timer);
          document.removeEventListener('yt-navigate-finish', finished);
          resolve({ data: { videoId: message.videoId } });
        }
        document.addEventListener('yt-navigate-finish', finished);
        // Use YouTube's own SPA navigation event; never replace the document or player.
        app.dispatchEvent(new CustomEvent('yt-navigate', {
          bubbles: true, composed: true,
          detail: { endpoint: {
            watchEndpoint: { videoId: message.videoId },
            commandMetadata: { webCommandMetadata: {
              url: `/watch?v=${message.videoId}`, webPageType: 'WEB_PAGE_TYPE_WATCH', rootVe: 3832,
            } },
          } },
        }));
      });
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25000);
    try {
      let url;
      const options = { credentials: 'include', signal: controller.signal };
      if (message.type === 'related') {
        if (message.token !== undefined) {
          if (typeof message.token !== 'string' || !message.token.trim() || message.token.length > MAX_TOKEN_LENGTH) throw new Error('Invalid recommendation continuation token.');
        } else if (typeof message.videoId !== 'string' || !VIDEO_ID.test(message.videoId)) throw new Error('Invalid video ID: expected 11 YouTube ID characters.');
      } else if (message.type === 'browse') {
        if (typeof message.token !== 'string' || !message.token.trim() || message.token.length > MAX_TOKEN_LENGTH) {
          throw new Error('Invalid browse continuation token.');
        }
      }
      const context = config('INNERTUBE_CONTEXT');
      if (!context || typeof context !== 'object') throw new Error('YouTube browse context is unavailable. Reload YouTube and try again.');
      let clonedContext;
      try {
        clonedContext = JSON.parse(JSON.stringify(context));
      } catch {
        throw new Error('YouTube browse context could not be copied.');
      }
      const key = config('INNERTUBE_API_KEY');
      const delegated = config('DELEGATED_SESSION_ID');
      if (delegated) clonedContext.user = { ...clonedContext.user, onBehalfOfUser: String(delegated) };
      url = `/youtubei/v1/${message.type === 'related' ? 'next' : 'browse'}${typeof key === 'string' && key ? `?key=${encodeURIComponent(key)}` : ''}`;
      options.method = 'POST';
      options.headers = { 'Content-Type': 'application/json', ...await authHeaders() };
      const payload = message.type === 'subscriptions' ? { browseId: 'FEsubscriptions' }
        : message.type === 'related' && message.token === undefined ? { videoId: message.videoId } : { continuation: message.token };
      options.body = JSON.stringify({ context: clonedContext, ...payload });
      const response = await fetch(url, options);
      if (!response.ok) throw new Error(`YouTube ${message.type} request failed (HTTP ${response.status}).`);
      let data;
      try {
        data = await response.json();
      } catch {
        if (controller.signal.aborted) throw new Error('YouTube request timed out after 25 seconds.');
        throw new Error('YouTube browse response was not valid JSON.');
      }
      if (!data || typeof data !== 'object' || data.error) throw new Error('YouTube browse returned an invalid response or API error.');
      return { data };
    } catch (error) {
      if (controller.signal.aborted) throw new Error('YouTube request timed out after 25 seconds.');
      // Only locally generated errors are exposed; native errors can include URLs.
      if (error instanceof Error && /^(?:Invalid |YouTube )/.test(error.message)) throw error;
      throw new Error('YouTube request failed. Check your connection and sign-in state.');
    } finally {
      clearTimeout(timeout);
    }
  }

  window.addEventListener('message', async event => {
    if (event.source !== window || event.origin !== location.origin) return;
    const message = event.data;
    if (!message || message.source !== REQUEST_SOURCE ||
        !['account', 'navigate', 'subscriptions', 'browse', 'related'].includes(message.type) ||
        !((typeof message.id === 'string' && message.id.length > 0 && message.id.length <= 256) ||
          (typeof message.id === 'number' && Number.isSafeInteger(message.id)))) return;
    let reply;
    try {
      reply = await request(message);
    } catch (error) {
      reply = { error: error.message };
    }
    window.postMessage({ source: RESPONSE_SOURCE, id: message.id, ...reply }, location.origin);
  });
})();
