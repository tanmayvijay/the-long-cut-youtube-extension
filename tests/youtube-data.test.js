import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { webcrypto } from 'node:crypto';
import vm from 'node:vm';
import { extractInitialData, extractVideos, extractContinuation, extractRecommendationPage, collectRelatedVideos } from '../src/youtube-data.js';

const legacy = (videoId, extra = {}) => ({
  videoId,
  title: { runs: [{ text: 'A ' }, { text: 'video' }] },
  ownerText: { simpleText: 'A channel' },
  lengthText: { simpleText: '12:34' },
  ...extra,
});

const recommendationItems = (ids, token) => [
  ...ids.map(id => ({ compactVideoRenderer: legacy(id) })),
  ...(token ? [{ continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token } } } }] : []),
];
const firstRecommendations = (ids, token) => ({ contents: { twoColumnWatchNextResults: { secondaryResults: { results: recommendationItems(ids, token) } } } });
const moreRecommendations = (ids, token) => ({ onResponseReceivedEndpoints: [{ appendContinuationItemsAction: { targetId: 'watch-next-feed', continuationItems: recommendationItems(ids, token) } }] });

test('recommendation pagination reads next-feed batches and ignores comment/playlist tokens', () => {
  const data = moreRecommendations(['aaaaaaaaaaa'], 'next');
  data.onResponseReceivedEndpoints.unshift({ appendContinuationItemsAction: { targetId: 'comments-section', continuationItems: recommendationItems(['bbbbbbbbbbb'], 'wrong') } });
  const page = extractRecommendationPage(data);
  assert.equal(page.token, 'next');
  assert.deepEqual(page.videos.map(v => v.id), ['aaaaaaaaaaa']);
  assert.equal(extractRecommendationPage({ contents: { twoColumnWatchNextResults: { playlist: { contents: recommendationItems(['bbbbbbbbbbb'], 'playlist') } } } }).token, null);
});

test('collect recommendations takes three batches, deduplicates, and publishes partial progress', async () => {
  const calls = [];
  const reports = [];
  let waits = 0;
  const pages = [firstRecommendations(['aaaaaaaaaaa', 'bbbbbbbbbbb'], 'one'), moreRecommendations(['bbbbbbbbbbb', 'ccccccccccc'], 'two'), moreRecommendations(['ddddddddddd'], 'three')];
  const videos = await collectRelatedVideos('aaaaaaaaaaa', {
    signal: new AbortController().signal,
    request: async args => { calls.push(args); return pages.shift(); },
    wait: async () => { waits++; }, onBatch: videos => reports.push(videos.length),
  });
  assert.deepEqual(calls, [{ videoId: 'aaaaaaaaaaa' }, { token: 'one' }, { token: 'two' }]);
  assert.deepEqual(videos.map(v => v.id), ['bbbbbbbbbbb', 'ccccccccccc', 'ddddddddddd']);
  assert.deepEqual(reports, [1, 2, 3]);
  assert.equal(waits, 2);
});

test('recommendations stop on repeated/missing tokens, cap, cancellation and request budget', async () => {
  let calls = 0;
  const context = {
    signal: new AbortController().signal, wait: async () => {},
    request: async () => { calls++; return firstRecommendations(['bbbbbbbbbbb', 'ccccccccccc'], 'repeated'); },
  };
  await collectRelatedVideos('aaaaaaaaaaa', context);
  assert.equal(calls, 2);
  calls = 0;
  assert.equal((await collectRelatedVideos('aaaaaaaaaaa', { ...context, limit: 1 })).length, 1);
  assert.equal(calls, 1);
  calls = 0;
  await collectRelatedVideos('aaaaaaaaaaa', { ...context, canRequest: () => calls < 1 });
  assert.equal(calls, 1);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(collectRelatedVideos('aaaaaaaaaaa', { ...context, signal: controller.signal }), { name: 'AbortError' });
});

test('initial data: assignment variants, nested braces, escaped quotes and slashes', () => {
  const data = { contents: [{ title: 'brace } { and "quoted" and \\', nested: { ok: true } }], value: null };
  for (const assignment of ['var ytInitialData = ', 'let ytInitialData=', 'const ytInitialData =', 'window["ytInitialData"] = ', "window [ 'ytInitialData' ] = ", 'window.ytInitialData=', 'ytInitialData = ']) {
    assert.deepEqual(extractInitialData(`<script>${assignment}${JSON.stringify(data)}; other();</script>`), data);
  }
});

test('initial data rejects executable JS and malformed JSON, can recover at next assignment', () => {
  assert.equal(extractInitialData('<script>var ytInitialData = {bad: true};</script>'), null);
  assert.equal(extractInitialData('ytInitialData = {"a":"unterminated'), null);
  assert.equal(extractInitialData('ytInitialData = malicious();'), null);
  assert.equal(extractInitialData(null), null);
  assert.deepEqual(extractInitialData('ytInitialData = {bad:1}; window["ytInitialData"] = {"ok":true};'), { ok: true });
});

test('legacy renderers, stable ordering, deduplication and unrelated IDs', () => {
  const data = { items: [
    { videoRenderer: legacy('aaaaaaaaaaa') },
    { gridVideoRenderer: legacy('bbbbbbbbbbb', { ownerText: undefined, shortBylineText: { runs: [{ text: 'Grid channel' }] }, lengthText: undefined, thumbnailOverlays: [{ thumbnailOverlayTimeStatusRenderer: { text: { simpleText: '1:02' } } }] }) },
    { playlistVideoRenderer: legacy('ccccccccccc') },
    { videoRenderer: legacy('aaaaaaaaaaa', { title: { simpleText: 'Duplicate' } }) },
    { id: 'ddddddddddd', title: 'Not a renderer' },
    { videoId: 'eeeeeeeeeee', title: 'Not a renderer either' },
    { videoRenderer: legacy('invalid') },
  ] };
  assert.deepEqual(extractVideos(data), [
    { id: 'aaaaaaaaaaa', title: 'A video', channel: 'A channel', duration: '12:34' },
    { id: 'bbbbbbbbbbb', title: 'A video', channel: 'Grid channel', duration: '1:02' },
    { id: 'ccccccccccc', title: 'A video', channel: 'A channel', duration: '12:34' },
  ]);
  assert.deepEqual(extractVideos(null), []);
});

test('legacy compact recommendations are collected and Shorts still excluded', () => {
  assert.equal(extractVideos({ compactVideoRenderer: legacy('aaaaaaaaaaa') }).length, 1);
  assert.deepEqual(extractVideos({ compactVideoRenderer: legacy('aaaaaaaaaaa', { navigationEndpoint: { reelWatchEndpoint: {} } }) }), []);
});

test('excludes legacy shorts, live, upcoming and premiere items', () => {
  const excluded = [
    { navigationEndpoint: { commandMetadata: { webCommandMetadata: { url: '/shorts/aaaaaaaaaaa' } } } },
    { navigationEndpoint: { reelWatchEndpoint: { videoId: 'aaaaaaaaaaa' } } },
    { thumbnailOverlays: [{ thumbnailOverlayTimeStatusRenderer: { style: 'SHORTS' } }] },
    { badges: [{ metadataBadgeRenderer: { style: 'BADGE_STYLE_TYPE_LIVE_NOW' } }] },
    { thumbnailOverlays: [{ thumbnailOverlayTimeStatusRenderer: { text: { simpleText: 'LIVE' } } }] },
    { upcomingEventData: { startTime: '9999999999' } },
    { isLive: true },
    { isUpcoming: true },
    { thumbnailOverlays: [{ thumbnailOverlayTimeStatusRenderer: { style: 'UPCOMING' } }] },
  ];
  for (const extra of excluded) assert.deepEqual(extractVideos({ videoRenderer: legacy('aaaaaaaaaaa', extra) }), []);
});

function modern(id = 'mmmmmmmmmmm', extra = {}) {
  return {
    contentId: id,
    contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
    metadata: { lockupMetadataViewModel: {
      title: { content: 'Modern title' },
      metadata: { contentMetadataViewModel: { metadataRows: [
        { metadataParts: [{ text: { content: 'Modern channel', commandRuns: [{ onTap: { innertubeCommand: { browseEndpoint: { browseId: 'UC123' } } } }] } }] },
        { metadataParts: [{ text: { content: '100 views' } }, { text: { content: '2 days ago' } }] },
      ] } },
    } },
    contentImage: { thumbnailViewModel: { overlays: [{ thumbnailOverlayBadgeViewModel: { thumbnailBadges: [{ thumbnailBadgeViewModel: { text: '9:41', badgeStyle: 'THUMBNAIL_OVERLAY_BADGE_STYLE_DEFAULT' } }] } }] } },
    ...extra,
  };
}

test('modern lockups read metadata and thumbnail duration and deduplicate legacy videos', () => {
  assert.deepEqual(extractVideos({ items: [
    { lockupViewModel: modern() },
    { videoRenderer: legacy('mmmmmmmmmmm') },
    { lockupViewModel: modern('nnnnnnnnnnn', { contentType: 'LOCKUP_CONTENT_TYPE_PLAYLIST' }) },
    { contentId: 'ooooooooooo', title: 'Unrelated' },
  ] }), [{ id: 'mmmmmmmmmmm', title: 'Modern title', channel: 'Modern channel', duration: '9:41' }]);
});

test('modern live and shorts lockups are excluded', () => {
  assert.deepEqual(extractVideos({ lockupViewModel: modern('mmmmmmmmmmm', {
    contentImage: { thumbnailViewModel: { overlays: [{ thumbnailOverlayBadgeViewModel: { thumbnailBadges: [{ thumbnailBadgeViewModel: { text: 'LIVE', badgeStyle: 'THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE' } }] } }] } },
  }) }), []);
  assert.deepEqual(extractVideos({ lockupViewModel: modern('mmmmmmmmmmm', { rendererContext: { commandContext: { onTap: { innertubeCommand: { commandMetadata: { webCommandMetadata: { url: '/shorts/mmmmmmmmmmm' } } } } } } }) }), []);
});

const continuation = (token, request = 'CONTINUATION_REQUEST_TYPE_BROWSE') => ({ continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token, request } } } });

test('browse continuations from initial feeds, append responses and legacy responses', () => {
  assert.equal(extractContinuation({ contents: { twoColumnBrowseResultsRenderer: { tabs: [{ tabRenderer: { content: { richGridRenderer: { contents: [continuation('initial')] } } } }] } } }), 'initial');
  assert.equal(extractContinuation({ onResponseReceivedActions: [{ appendContinuationItemsAction: { targetId: 'browse-feed', continuationItems: [continuation('append')] } }] }), 'append');
  assert.equal(extractContinuation({ continuationContents: { gridContinuation: { continuations: [{ nextContinuationData: { continuation: 'legacy' } }] } } }), 'legacy');
  assert.equal(extractContinuation({}), null);
  assert.equal(extractContinuation(null), null);
});

test('continuations ignore watch-next and playlist branches and unrelated token objects', () => {
  assert.equal(extractContinuation({ contents: { twoColumnWatchNextResults: { results: [continuation('watch')] } } }), null);
  assert.equal(extractContinuation({ playlistVideoListRenderer: { contents: [continuation('playlist')] }, richGridRenderer: { contents: [continuation('browse')] } }), 'browse');
  assert.equal(extractContinuation({ onResponseReceivedEndpoints: [{ appendContinuationItemsAction: { targetId: 'watch-next-feed', continuationItems: [continuation('watch')] } }] }), null);
  assert.equal(extractContinuation(continuation('watch', 'CONTINUATION_REQUEST_TYPE_WATCH_NEXT')), null);
  assert.equal(extractContinuation({ token: 'unrelated', continuation: 'unrelated' }), null);
});

async function bridgeHarness(fetchImpl, cookie = '') {
  const replies = [];
  const context = { client: { clientName: 'WEB', clientVersion: 'test' } };
  const cfg = { INNERTUBE_CONTEXT: context, SESSION_INDEX: 2, DATASYNC_ID: 'selected-channel||', INNERTUBE_API_KEY: 'test-key' };
  let listener;
  let timeout;
  const documentEvents = new Map();
  const location = { origin: 'https://www.youtube.com', search: '' };
  let navigation;
  const window = {
    crypto: webcrypto,
    ytcfg: { get: key => cfg[key] },
    addEventListener: (type, callback) => { listener = callback; },
    postMessage: (message, origin) => { replies.push({ message, origin }); },
  };
  vm.runInNewContext(await readFile(new URL('../src/page-bridge.js', import.meta.url), 'utf8'), {
    window, document: {
      cookie,
      querySelector: () => ({ dispatchEvent: event => { navigation = event; } }),
      addEventListener: (type, callback) => documentEvents.set(type, callback),
      removeEventListener: type => documentEvents.delete(type),
    }, location,
    CustomEvent: class { constructor(type, options) { this.type = type; Object.assign(this, options); } },
    fetch: fetchImpl, AbortController, TextEncoder, URLSearchParams,
    setTimeout: (callback, ms) => { assert.ok([20000, 25000].includes(ms)); timeout = callback; return 1; },
    clearTimeout: () => {},
  });
  return {
    replies, context, cfg,
    get navigation() { return navigation; },
    finishNavigation: id => { location.search = `?v=${id}`; documentEvents.get('yt-navigate-finish')?.(); },
    expire: () => timeout(),
    send: (message, source = window, origin = 'https://www.youtube.com') => listener({ source, origin, data: { source: 'yt-shuffle-extension', id: 'request-1', ...message } }),
  };
}

test('navigation dispatches native SPA endpoint and waits for matching completion', async () => {
  const bridge = await bridgeHarness(async () => { throw new Error('Navigation must not fetch HTML'); });
  const pending = bridge.send({ type: 'navigate', videoId: 'aaaaaaaaaaa' });
  assert.equal(bridge.navigation.type, 'yt-navigate');
  assert.equal(bridge.navigation.detail.endpoint.watchEndpoint.videoId, 'aaaaaaaaaaa');
  bridge.finishNavigation('bbbbbbbbbbb');
  assert.equal(bridge.replies.length, 0);
  bridge.finishNavigation('aaaaaaaaaaa');
  await pending;
  assert.equal(bridge.replies[0].message.data.videoId, 'aaaaaaaaaaa');
  const timed = bridge.send({ type: 'navigate', videoId: 'bbbbbbbbbbb' });
  bridge.expire();
  await timed;
  assert.match(bridge.replies[1].message.error, /did not finish in-page navigation/);
});

test('bridge uses current identity API requests, never account-switching HTML URLs', async () => {
  const calls = [];
  const bridge = await bridgeHarness(async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ contents: [] }) };
  });
  await bridge.send({ type: 'subscriptions' });
  await bridge.send({ type: 'related', videoId: 'aaaaaaaaaaa' });
  assert.deepEqual(calls.map(call => call.url), ['/youtubei/v1/browse?key=test-key', '/youtubei/v1/next?key=test-key']);
  assert.equal(JSON.parse(calls[0].options.body).browseId, 'FEsubscriptions');
  assert.equal(JSON.parse(calls[1].options.body).videoId, 'aaaaaaaaaaa');
  assert.equal(calls[0].options.credentials, 'include');
  assert.ok(bridge.replies[0].message.data.contents);
  assert.equal(bridge.replies[0].message.source, 'yt-shuffle-page');
  await bridge.send({ type: 'related', videoId: '../invalid' });
  await bridge.send({ type: 'browse', token: 'x'.repeat(32769) });
  assert.match(bridge.replies[2].message.error, /Invalid video ID/);
  assert.match(bridge.replies[3].message.error, /Invalid browse/);
  await bridge.send({ type: 'subscriptions' }, {});
  await bridge.send({ type: 'subscriptions' }, undefined, 'https://example.com');
  assert.equal(calls.length, 2);
  assert.equal(bridge.replies.length, 4);
});

test('bridge reports the same account used for collection and playback routing', async () => {
  const bridge = await bridgeHarness(async () => { throw new Error('No network needed'); });
  await bridge.send({ type: 'account' });
  assert.equal(bridge.replies[0].message.data.accountIndex, '2');
  assert.equal(bridge.replies[0].message.data.channelKey, 'selected-channel||');
});

test('related continuation uses next endpoint and continuation payload', async () => {
  let call;
  const bridge = await bridgeHarness(async (url, options) => { call = { url, options }; return { ok: true, json: async () => ({}) }; });
  await bridge.send({ type: 'related', token: 'next-batch' });
  assert.equal(call.url, '/youtubei/v1/next?key=test-key');
  assert.equal(JSON.parse(call.options.body).continuation, 'next-batch');
  assert.equal(JSON.parse(call.options.body).videoId, undefined);
  await bridge.send({ type: 'related', token: '' });
  assert.match(bridge.replies[1].message.error, /Invalid recommendation/);
});

test('brand channel delegation is preserved in headers, context, and queue identity', async () => {
  let call;
  const bridge = await bridgeHarness(async (url, options) => {
    call = { url, options };
    return { ok: true, json: async () => ({ contents: [] }) };
  });
  bridge.cfg.DELEGATED_SESSION_ID = 'brand-channel-id';
  await bridge.send({ type: 'subscriptions' });
  assert.equal(call.options.headers['x-goog-authuser'], '2');
  assert.equal(call.options.headers['x-goog-pageid'], 'brand-channel-id');
  assert.equal(JSON.parse(call.options.body).context.user.onBehalfOfUser, 'brand-channel-id');
  assert.equal(bridge.context.user, undefined);
  await bridge.send({ type: 'account' });
  assert.equal(bridge.replies[1].message.data.channelKey, 'brand-channel-id');
});

test('missing account or channel context fails instead of selecting account zero', async () => {
  const bridge = await bridgeHarness(async () => { throw new Error('Must not fetch'); });
  delete bridge.cfg.SESSION_INDEX;
  await bridge.send({ type: 'account' });
  assert.match(bridge.replies[0].message.error, /account context is unavailable/);
  bridge.cfg.SESSION_INDEX = 2;
  delete bridge.cfg.DATASYNC_ID;
  await bridge.send({ type: 'account' });
  assert.match(bridge.replies[1].message.error, /channel context is unavailable/);
});

test('classic bridge browse clones context and authenticates without exposing credentials', async () => {
  let call;
  const bridge = await bridgeHarness(async (url, options) => {
    call = { url, options };
    return { ok: true, json: async () => ({ contents: [] }) };
  }, 'other=value; SAPISID=secret-cookie');
  await bridge.send({ type: 'browse', token: 'continuation-fixture' });
  assert.equal(call.url, '/youtubei/v1/browse?key=test-key');
  assert.equal(call.options.method, 'POST');
  assert.equal(call.options.headers['x-goog-authuser'], '2');
  assert.equal(call.options.headers['x-origin'], 'https://www.youtube.com');
  assert.equal(call.options.headers.origin, undefined);
  assert.match(call.options.headers.Authorization, /^SAPISIDHASH \d+_[0-9a-f]{40}$/);
  const body = JSON.parse(call.options.body);
  assert.deepEqual(body, { context: bridge.context, continuation: 'continuation-fixture' });
  body.context.client.clientName = 'CHANGED';
  assert.equal(bridge.context.client.clientName, 'WEB');
  assert.equal(JSON.stringify(bridge.replies).includes('secret-cookie'), false);
  assert.equal(JSON.stringify(bridge.replies).includes('SAPISIDHASH'), false);
});

test('classic bridge reports HTTP, invalid JSON, unavailable context and timeout errors', async () => {
  const http = await bridgeHarness(async () => ({ ok: false, status: 403 }));
  await http.send({ type: 'subscriptions' });
  assert.match(http.replies[0].message.error, /HTTP 403/);
  const invalid = await bridgeHarness(async () => ({ ok: true, json: async () => { throw new SyntaxError('sensitive response'); } }));
  await invalid.send({ type: 'browse', token: 'fixture' });
  assert.match(invalid.replies[0].message.error, /not valid JSON/);
  delete invalid.cfg.INNERTUBE_CONTEXT;
  await invalid.send({ type: 'browse', token: 'fixture' });
  assert.match(invalid.replies[1].message.error, /context is unavailable/);
  const timed = await bridgeHarness((url, options) => new Promise((resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(new Error('aborted')));
  }));
  const pending = timed.send({ type: 'subscriptions' });
  // Every request now awaits identity headers before starting fetch.
  await new Promise(resolve => setImmediate(resolve));
  timed.expire();
  await pending;
  assert.match(timed.replies[0].message.error, /timed out after 25 seconds/);
});
