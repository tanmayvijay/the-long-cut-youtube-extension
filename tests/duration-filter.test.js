import test from 'node:test';
import assert from 'node:assert/strict';
import { DURATION_RANGE, createDurationFilter, restoreCachedFeed, uniqueVideos } from '../src/core.js';
import { watchDurationRange } from '../src/watch-length.js';
import { modes } from '../src/modes.js';
import { collectRelatedVideos, extractVideos } from '../src/youtube-data.js';

const video = (id, duration) => ({ id: id.repeat(11), title: `Video ${id}`, duration });
const renderer = (id, duration) => ({
  videoRenderer: { videoId: id.repeat(11), title: `Video ${id}`, lengthText: duration },
});

test('duration presets include their lower boundary and assign 30 and 60 minutes to one range', () => {
  const durations = ['14:59', '15:00', ' 29:59 ', '30:00', '59:59', '60:00', '1:00:00', '12:34:56'];
  const ranges = {
    '15-30': durations.slice(1, 3),
    '30-60': durations.slice(3, 5),
    '60+': durations.slice(5),
  };
  for (const [range, expected] of Object.entries(ranges)) {
    const accepts = createDurationFilter(range);
    assert.deepEqual(durations.filter(duration => accepts({ duration })), expected);
    for (const duration of [undefined, '', 'LIVE', '15:60', '0:60:00', '1:1:00', '15:0', '999999999999999999:00']) {
      assert.equal(accepts({ duration }), false, String(duration));
    }
  }
});

test('missing or invalid preferences are unrestricted, and previously saved queues restore as they were', () => {
  const identity = { accountIndex: '1', channelKey: 'same-channel' };
  const videos = [video('a', '12:00'), video('b', undefined), video('c', '1:00:00')];
  for (const range of [undefined, 'any', 'invalid', 'constructor', ['60+']]) {
    assert.deepEqual(videos.filter(createDurationFilter(range)), videos);
  }
  const cached = { version: 1, ...identity, modeId: 'subscriptions', index: 1, videos };
  const restored = restoreCachedFeed(cached, identity, 'subscriptions');
  assert.deepEqual(restored.videos.map(item => item.id), videos.map(item => item.id));
  assert.equal(restored.index, 1);
});

test('subscription results filter before deduplication and the video cap', () => {
  const page = [renderer('a', '8:00'), renderer('b'), renderer('b', '23:00'), renderer('c', '30:00')];
  const accepts = createDurationFilter('15-30');
  const results = uniqueVideos(extractVideos(page, accepts), 1);
  assert.deepEqual(results.map(item => item.id), ['bbbbbbbbbbb']);
  assert.deepEqual(extractVideos(page).map(item => item.id), ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc']);
});

test('discovery can start with an out-of-range seed and skip unsuitable recommendations before the cap', async () => {
  const seed = video('s', '5:00');
  const token = { continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: 'more' } } } };
  const initial = { contents: { twoColumnWatchNextResults: { secondaryResults: [renderer('a', '8:00'), token] } } };
  const more = { onResponseReceivedActions: [{ appendContinuationItemsAction: {
    targetId: 'watch-next-feed', continuationItems: [renderer('b'), renderer('c', '30:00')],
  } }] };
  const signal = new AbortController().signal;
  const reports = [];
  const requests = [];
  const result = await modes.find(mode => mode.id === 'discovery').collect({
    source: {
      subscriptions: async (_limit, _onPage, options) => {
        assert.equal(options.seedsOnly, true);
        return [seed];
      },
      get remainingRelatedRequests() { return 2 - requests.length; },
      related: (id, onBatch) => collectRelatedVideos(id, {
        signal, onBatch, limit: 1, wait: async () => {}, acceptsVideo: createDurationFilter('30-60'),
        request: async args => { requests.push(args); return args.token ? more : initial; },
      }),
    },
    signal, report: ({ videos }) => reports.push(videos.map(item => item.id)), wait: async () => {},
  });
  assert.deepEqual(requests, [{ videoId: seed.id }, { token: 'more' }]);
  assert.deepEqual(reports, [[], ['ccccccccccc'], ['ccccccccccc']]);
  assert.deepEqual(result.map(item => item.id), ['ccccccccccc']);
});

test('settings watch range changes without losing a change during the initial read', async t => {
  let saved = {};
  let listener;
  let resolveInitialRead;
  const storage = {
    onChanged: { addListener: callback => { listener = callback; } },
    get: async key => {
      assert.equal(key, DURATION_RANGE);
      return saved;
    },
  };
  globalThis.chrome = { storage: { local: storage } };
  t.after(() => { delete globalThis.chrome; });

  saved = { [DURATION_RANGE]: '60+' };

  t.mock.method(storage, 'get', () => new Promise(resolve => { resolveInitialRead = resolve; }));
  const values = [];
  const loading = watchDurationRange(value => values.push(value));
  listener({ [DURATION_RANGE]: { newValue: '30-60' } });
  resolveInitialRead(saved);
  await loading;
  listener({ [DURATION_RANGE]: { oldValue: '30-60' } });
  assert.deepEqual(values, ['30-60', 'any']);
});
