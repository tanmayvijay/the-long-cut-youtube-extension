/** Parse YouTube's inline JSON without evaluating any page JavaScript. */
export function extractInitialData(html) {
  if (typeof html !== 'string') return null;
  const assignment = /(?:\b(?:var|let|const)\s+ytInitialData|\bwindow\s*(?:\[\s*["']ytInitialData["']\s*\]|\.ytInitialData)|\bytInitialData)\s*=\s*/g;
  for (const match of html.matchAll(assignment)) {
    const start = match.index + match[0].length;
    if (html[start] !== '{') continue;
    let depth = 0;
    let quoted = false;
    let escaped = false;
    for (let i = start; i < html.length; i++) {
      const char = html[i];
      if (quoted) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') quoted = false;
      } else if (char === '"') quoted = true;
      else if (char === '{') depth++;
      else if (char === '}' && --depth === 0) {
        try {
          return JSON.parse(html.slice(start, i + 1));
        } catch {
          break;
        }
      }
    }
  }
  return null;
}

const VIDEO_ID = /^[\w-]{11}$/;
const isObject = value => value !== null && typeof value === 'object';

function text(value) {
  if (typeof value === 'string') return value;
  if (!isObject(value)) return '';
  if (typeof value.simpleText === 'string') return value.simpleText;
  if (typeof value.content === 'string') return value.content;
  return Array.isArray(value.runs) ? value.runs.map(run => run.text || '').join('') : '';
}

function walk(root, visit) {
  const stack = [root];
  const seen = new WeakSet();
  while (stack.length) {
    const value = stack.pop();
    if (!isObject(value) || seen.has(value)) continue;
    seen.add(value);
    visit(value);
    const children = Object.values(value);
    for (let i = children.length - 1; i >= 0; i--) {
      if (isObject(children[i])) stack.push(children[i]);
    }
  }
}

function excludedVideo(renderer) {
  let excluded = false;
  walk(renderer, value => {
    if (value.upcomingEventData || value.isLive === true || value.isLiveNow === true ||
        value.isUpcoming === true || value.reelWatchEndpoint || value.shortsLockupViewModel) {
      excluded = true;
    }
    for (const key of ['url', 'canonicalBaseUrl']) {
      if (typeof value[key] === 'string' && /(?:^|\/)shorts(?:\/|\?|$)/i.test(value[key])) excluded = true;
    }
    for (const key of ['style', 'badgeStyle', 'contentType', 'iconType', 'thumbnailOverlayTimeStatusStyle']) {
      if (typeof value[key] === 'string' && /(?:^|_)(?:SHORTS|LIVE|UPCOMING)(?:_|$)/.test(value[key])) excluded = true;
    }
    // Both legacy overlays and modern thumbnail badges use these text fields.
    for (const key of ['text', 'label']) {
      if (/^(?:shorts|live(?: now)?|upcoming|premiere|premiering(?: now)?|scheduled)$/i.test(text(value[key]).trim())) excluded = true;
    }
  });
  return excluded;
}

function modernVideo(renderer) {
  if (renderer.contentType && renderer.contentType !== 'LOCKUP_CONTENT_TYPE_VIDEO') return null;
  const metadata = renderer.metadata?.lockupMetadataViewModel;
  if (!metadata) return null;
  const rows = metadata.metadata?.contentMetadataViewModel?.metadataRows || metadata.metadataRows || [];
  let channel = '';
  let duration = '';
  // Channel links are preferred over position (some layouts prepend view counts).
  for (const row of rows) {
    for (const part of row.metadataParts || []) {
      walk(part, value => {
        const browse = value.browseEndpoint;
        if (browse && (browse.browseId?.startsWith('UC') || /^\/(?:@|channel\/|c\/|user\/)/.test(browse.canonicalBaseUrl || ''))) {
          channel ||= text(part.text);
        }
        if (/^\/(?:@|channel\/|c\/|user\/)/.test(value.url || '')) channel ||= text(part.text);
      });
    }
  }
  channel ||= text(rows[0]?.metadataParts?.[0]?.text);
  walk(renderer.contentImage, value => {
    const candidate = text(value.text);
    if (/^\d+(?::\d{2}){1,2}$/.test(candidate)) duration ||= candidate;
  });
  return { id: renderer.contentId, title: text(metadata.title), channel, duration };
}

/** Return regular videos only, preserving feed order and the first occurrence. */
export function extractVideos(data, acceptsVideo = () => true) {
  const videos = [];
  const ids = new Set();
  walk(data, node => {
    for (const key of ['videoRenderer', 'compactVideoRenderer', 'gridVideoRenderer', 'playlistVideoRenderer', 'lockupViewModel']) {
      const renderer = node[key];
      if (!isObject(renderer) || excludedVideo(renderer)) continue;
      let video;
      if (key === 'lockupViewModel') video = modernVideo(renderer);
      else {
        let duration = text(renderer.lengthText);
        for (const overlay of renderer.thumbnailOverlays || []) {
          duration ||= text(overlay.thumbnailOverlayTimeStatusRenderer?.text);
        }
        video = {
          id: renderer.videoId,
          title: text(renderer.title),
          channel: text(renderer.ownerText) || text(renderer.shortBylineText) || text(renderer.longBylineText),
          duration,
        };
      }
      if (!video || typeof video.id !== 'string' || !VIDEO_ID.test(video.id) || !video.title || ids.has(video.id)) continue;
      if (!acceptsVideo(video)) continue;
      ids.add(video.id);
      videos.push(video);
    }
  });
  return videos;
}

/** Find browse pagination, ignoring watch-next and playlist pagination branches. */
export function extractContinuation(data) {
  if (!isObject(data) || data.contents?.twoColumnWatchNextResults || data.contents?.singleColumnWatchNextResults) return null;
  const blocked = /(?:watchNext|WatchNext|secondaryResults|playlistVideoList|playlistPanel|videoRenderer|gridVideoRenderer|playlistVideoRenderer|lockupViewModel|engagementPanels)/;
  const stack = [data];
  const seen = new WeakSet();
  while (stack.length) {
    const node = stack.pop();
    if (!isObject(node) || seen.has(node)) continue;
    seen.add(node);
    if (typeof node.targetId === 'string' && /watch|related|playlist|engagement/i.test(node.targetId)) continue;
    const endpoint = node.continuationItemRenderer?.continuationEndpoint;
    const command = endpoint?.continuationCommand;
    if (typeof command?.token === 'string' && command.token &&
        !/WATCH_NEXT|REEL|SHORTS/.test(command.request || '') &&
        !/\/(?:next|player)(?:\?|$)/.test(endpoint.commandMetadata?.webCommandMetadata?.apiUrl || '')) return command.token;
    // Older browse responses use continuationContents.*Continuation.continuations.
    for (const continuation of Array.isArray(node.continuations) ? node.continuations : []) {
      const token = continuation?.nextContinuationData?.continuation;
      if (typeof token === 'string' && token) return token;
    }
    const entries = Object.entries(node);
    for (let i = entries.length - 1; i >= 0; i--) {
      const [key, value] = entries[i];
      if (!blocked.test(key) && isObject(value)) stack.push(value);
    }
  }
  return null;
}

/** Scope watch-next pagination to recommendations, never comments or playlists. */
export function extractRecommendationPage(data, acceptsVideo) {
  const watch = data?.contents?.twoColumnWatchNextResults || data?.contents?.singleColumnWatchNextResults;
  const roots = [];
  if (watch?.secondaryResults) roots.push(watch.secondaryResults);
  for (const action of [...(data?.onResponseReceivedEndpoints || []), ...(data?.onResponseReceivedActions || [])]) {
    const append = action.appendContinuationItemsAction || action.reloadContinuationItemsCommand;
    if (append && /^(?:watch-next-feed|secondary-results)$/.test(append.targetId || '')) roots.push(append.continuationItems);
  }
  if (data?.continuationContents?.itemSectionContinuation?.targetId === 'watch-next-feed') {
    roots.push(data.continuationContents.itemSectionContinuation);
  }
  let token = null;
  for (const root of roots) walk(root, node => {
    const item = node.continuationItemRenderer;
    const endpoint = item?.continuationEndpoint || item?.button?.buttonRenderer?.command;
    const candidate = endpoint?.continuationCommand?.token;
    if (!token && typeof candidate === 'string' && candidate) token = candidate;
  });
  return { videos: extractVideos(roots, acceptsVideo), token, recognized: roots.length > 0 };
}

/** Up to three batches per video, publishing partial results after every request. */
export async function collectRelatedVideos(videoId, { request, wait, signal, onBatch = () => {}, limit = 1000, canRequest = () => true, acceptsVideo }) {
  const videos = new Map();
  const tokens = new Set();
  let token;
  for (let batch = 0; batch < 3 && videos.size < limit && canRequest(); batch++) {
    signal.throwIfAborted();
    if (batch) await wait();
    const page = extractRecommendationPage(await request(token ? { token } : { videoId }), acceptsVideo);
    if (!page.recognized) throw new Error('YouTube recommendations could not be found on this video.');
    for (const video of page.videos) {
      if (video.id !== videoId && videos.size < limit) videos.set(video.id, video);
    }
    onBatch([...videos.values()], batch + 1);
    if (!page.token || tokens.has(page.token)) break;
    tokens.add(page.token);
    token = page.token;
  }
  return [...videos.values()];
}
