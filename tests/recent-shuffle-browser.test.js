import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const chromePath = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const run = promisify(execFile);

const fixture = `<!doctype html><body><script type="module">
import { feedCacheKey } from '/src/core.js';
import { recordShuffleOpen, SKIP_RECENT } from '/src/recent-shuffle.js';

const identity = { accountIndex: '0', channelKey: 'fixture' };
const cacheKey = feedCacheKey(identity, 'subscriptions');
const recentId = 'AAAAAAAAAAA';
const savedFeed = {
  version: 1, modeId: 'subscriptions', ...identity, index: 1,
  videos: [{ id: recentId, title: 'Recent' }, { id: 'BBBBBBBBBBB', title: 'Saved' }],
};
const data = { [SKIP_RECENT]: true, [cacheKey]: savedFeed };
let cacheWrites = 0;
let failAfterPage = false;
const local = {
  get: async key => ({ [key]: structuredClone(data[key]) }),
  getKeys: async () => Object.keys(data),
  set: async entries => {
    if (Object.hasOwn(entries, cacheKey)) cacheWrites++;
    Object.assign(data, structuredClone(entries));
  },
  remove: async keys => { for (const key of keys) delete data[key]; },
  onChanged: { addListener() {}, removeListener() {} },
};
Object.assign(chrome, { storage: { local }, runtime: { getURL: path => '/' + path } });
window.addEventListener('message', ({ data: request }) => {
  if (request?.source !== 'yt-shuffle-extension') return;
  const response = { source: 'yt-shuffle-page', id: request.id };
  if (request.type === 'account') response.data = identity;
  if (request.type === 'subscriptions') {
    const items = [{ videoRenderer: { videoId: recentId, title: { simpleText: 'Recent' } } }];
    if (failAfterPage) items.push({ continuationItemRenderer: {
      continuationEndpoint: { continuationCommand: { token: 'next-page' } },
    } });
    response.data = { items };
  }
  if (request.type === 'browse') response.error = 'YouTube browse request failed (HTTP 429).';
  window.postMessage(response, location.origin);
});

function check(condition, message) {
  if (!condition) throw new Error(message);
}
async function waitFor(condition, message) {
  for (let attempt = 0; attempt < 160; attempt++) {
    if (condition()) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error(message);
}
const result = document.createElement('output');
try {
  await recordShuffleOpen(identity, recentId, Date.now());
  const { setToolbarVisible } = await import('/src/app.js');
  async function collect() {
    const root = document.querySelector('#yt-shuffle-host').shadowRoot;
    const reload = root.getElementById('reload');
    const notice = root.querySelector('.notice');
    await waitFor(() => !reload.disabled, 'Toolbar did not initialize');
    reload.click();
    await waitFor(() => !reload.disabled && notice.textContent,
      'Collection did not explain its result');
    return { play: root.getElementById('play'), notice: notice.textContent };
  }

  await setToolbarVisible(true);
  const withCache = await collect();
  check(withCache.notice.includes('No new videos left'), 'All-recent collection did not report exclusion');
  check(!withCache.play.disabled && withCache.play.title.includes('2 of 2'), 'Saved feed lost its resume position');
  check(cacheWrites === 0 && data[cacheKey] === savedFeed, 'All-recent collection overwrote the cache');

  await setToolbarVisible(false);
  delete data[cacheKey];
  await setToolbarVisible(true);
  const withoutCache = await collect();
  check(withoutCache.play.disabled && !data[cacheKey], 'All-recent collection created a playable queue');

  failAfterPage = true;
  const partial = await collect();
  check(partial.notice.includes('HTTP 429') && partial.notice.includes('No new videos left'),
    'All-recent partial collection hid the service error');
  check(partial.play.disabled && cacheWrites === 0, 'Failed all-recent collection cached repeats');
  result.textContent = 'passed';
} catch (error) {
  result.textContent = error.message;
}
document.body.append(result);
</script>`;

test('all-recent shuffles do not replace a saved feed or create a queue', {
  skip: !process.env.CHROME_BIN && !existsSync(chromePath) && 'Set CHROME_BIN to run the Chrome regression',
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'long-cut-chrome-'));
  const server = createServer(async (req, res) => {
    if (req.url === '/') return res.end(fixture);
    if (!/^\/(src|icons)\/[\w.-]+$/.test(req.url)) {
      res.statusCode = 404;
      return res.end();
    }
    try {
      const file = await readFile(new URL('..' + req.url, import.meta.url));
      const type = req.url.endsWith('.js') ? 'text/javascript'
        : req.url.endsWith('.css') ? 'text/css' : 'image/png';
      res.setHeader('content-type', type);
      res.end(file);
    } catch {
      res.statusCode = 404;
      res.end();
    }
  });
  try {
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const { stdout } = await run(chromePath, [
      '--headless', '--disable-background-networking', '--disable-extensions', '--no-first-run',
      '--user-data-dir=' + profile, '--virtual-time-budget=9000', '--dump-dom',
      'http://127.0.0.1:' + server.address().port,
    ], { timeout: 20000 });
    assert.equal(stdout.match(/<output>([^<]*)<\/output>/)?.[1], 'passed');
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(profile, { recursive: true });
  }
});
