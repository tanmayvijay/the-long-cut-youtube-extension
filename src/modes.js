import { MAX_VIDEOS, uniqueVideos } from './core.js';

/**
 * Mode contract: { id, icon, label, description, collect(context) -> Promise<Video[]> }.
 * Context: { source, signal, report({videos, message}), wait() }.
 * source.subscriptions(limit, onPage, options?) paginates the subscription feed.
 * source.related(videoId, onBatch?, limit?) fetches up to three recommendation batches.
 * Add another object here to expose a mode in the viewer automatically.
 */
export const modes = [
  {
    id: 'subscriptions',
    icon: '▤',
    label: 'Subscriptions',
    description: 'Shuffle up to 1,000 of your latest subscription videos.',
    async collect({ source, report }) {
      return source.subscriptions(MAX_VIDEOS, videos => report({
        videos, message: `Collecting subscriptions · ${videos.length.toLocaleString()} videos`,
      }));
    },
  },
  {
    id: 'discovery',
    icon: '✧',
    label: 'Subscription discovery',
    description: 'Start with 30 recent subscription videos, then explore their recommendations toward 1,000 videos.',
    async collect({ source, signal, report, wait }) {
      const seeds = await source.subscriptions(30, videos => report({
        videos: [], message: `Finding seed videos · ${videos.length} of 30`,
      }), { seedsOnly: true });
      if (!seeds.length) throw new Error('No regular subscription videos found. Check that you are signed in to YouTube and have subscriptions.');
      // Seeds guide discovery; the result pool consists of their recommendations.
      const pool = new Map();
      const pending = seeds.map(video => video.id);
      const scheduled = new Set(pending);
      let failures = 0;
      for (let i = 0; i < pending.length && i < 100 && pool.size < MAX_VIDEOS && source.remainingRelatedRequests !== 0; i++) {
        signal.throwIfAborted();
        if (i) await wait();
        let related;
        const merge = videos => {
          for (const video of uniqueVideos(videos)) {
            if (pool.size < MAX_VIDEOS) pool.set(video.id, video);
            if (!scheduled.has(video.id)) { scheduled.add(video.id); pending.push(video.id); }
          }
        };
        try {
          related = await source.related(pending[i], (videos, batch) => {
            merge(videos);
            report({ videos: [...pool.values()], message: `Exploring recommendations · ${pool.size.toLocaleString()} videos · seed ${i + 1}, batch ${batch} of 3` });
          }, MAX_VIDEOS - pool.size);
          failures = 0;
        } catch (error) {
          if (error.name === 'AbortError' || error.fatal) throw error;
          if (++failures >= 3) throw new Error('Three recommendation requests failed in a row. Try again after checking YouTube.');
          report({ videos: [...pool.values()], message: 'One recommendation page failed; trying the next video…' });
          continue;
        }
        merge(related);
        report({ videos: [...pool.values()], message: `Exploring recommendations · ${pool.size.toLocaleString()} videos · ${i + 1} pages` });
      }
      return [...pool.values()];
    },
  },
];
