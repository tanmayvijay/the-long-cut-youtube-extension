import test from 'node:test';
import assert from 'node:assert/strict';
import { modes } from '../src/modes.js';

const mode = modes.find(({ id }) => id === 'older-uploads');
const uploads = Array.from({ length: 1_100 }, (_, index) => ({
  id: String(index).padStart(11, '0'),
  title: `Upload ${index}`,
  channel: 'Subscribed channel',
  duration: '12:34',
}));

test('Older uploads reports and returns only subscription videos after the first 100', async () => {
  const reports = [];
  const videos = await mode.collect({
    source: {
      async subscriptions(limit, onPage) {
        assert.equal(limit, 1_100);
        onPage(uploads.slice(0, 40));
        onPage(uploads.slice(0, 100));
        onPage(uploads.slice(0, 102));
        onPage(uploads);
        return uploads;
      },
    },
    report: progress => reports.push(progress),
  });
  const older = uploads.slice(100);
  assert.deepEqual(reports.map(({ videos }) => videos), [[], [], older.slice(0, 2), older]);
  assert.deepEqual(videos, older);
});

test('Older uploads explains exhausted feeds without falling back to recent uploads', async () => {
  const reports = [];
  await assert.rejects(mode.collect({
    source: {
      async subscriptions(limit, onPage) {
        const recent = uploads.slice(0, 100);
        onPage(recent);
        return recent;
      },
    },
    report: ({ videos }) => reports.push(videos),
  }), /did not expose any subscription uploads beyond the first 100/);
  assert.deepEqual(reports, [[]]);
});

test('Older uploads skips recent videos before applying any source filter', async () => {
  const reports = [];
  const videos = await mode.collect({
    source: {
      acceptsVideo: video => video.id === uploads[101].id,
      async subscriptions(_limit, onPage, options) {
        assert.equal(options.seedsOnly, true);
        onPage(uploads.slice(0, 102));
        return uploads.slice(0, 102);
      },
    },
    report: ({ videos }) => reports.push(videos),
  });
  assert.deepEqual(reports, [[uploads[101]]]);
  assert.deepEqual(videos, [uploads[101]]);
});

test('pausing Older uploads leaves only the qualifying partial results', async () => {
  const reports = [];
  const abort = new DOMException('Collection stopped', 'AbortError');
  await assert.rejects(mode.collect({
    source: {
      async subscriptions(limit, onPage) {
        onPage(uploads.slice(0, 101));
        throw abort;
      },
    },
    report: ({ videos }) => reports.push(videos),
  }), { name: 'AbortError' });
  assert.deepEqual(reports, [[uploads[100]]]);
});
