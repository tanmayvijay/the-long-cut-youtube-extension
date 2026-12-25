# The Long Cut

A local Manifest V3 Chrome extension that opens full native YouTube watch pages one at a time in a shuffled feed. A compact floating toolbar overlays the ordinary page; the extension does not resize, reposition, or rebuild YouTube's player, masthead, comments, or related videos. Uses the Chrome profile's existing YouTube session and normal Premium behavior.

## Install

1. Open `chrome://extensions` in Chrome.
2. Enable **Developer mode**.
3. Click **Load unpacked** and select the project folder containing `manifest.json`.
4. Sign in to your account at `https://www.youtube.com`.
5. Open or refresh YouTube. Click **The Long Cut** in Chrome’s toolbar, then click **Enable** to show the floating toolbar in that tab.
6. Choose a mode and click **Reload** to build a feed. You can keep using YouTube while collection runs.
7. Click **Play** between the arrows to start the new feed or resume a saved one. Collection never navigates away automatically.

No build, API key, npm install, or OAuth setup is required. After editing extension code, reload it on `chrome://extensions` and reload its YouTube tab.

The extension icon opens a Chrome popup with settings. **Enable** or **Disable** shows or hides the floating shuffle toolbar across YouTube tabs. Chrome remembers the choice for new tabs and after browser restarts. The toolbar is off until first enabled.
On other sites, **Open YouTube** opens YouTube Home in a new tab. The popup groups shuffle controls, YouTube view preferences, and your saved videos separately.

## Hide YouTube Shorts

Click the Chrome toolbar icon and turn on **Hide YouTube Shorts** to hide Shorts shelves, cards, and the Shorts shortcut. Settings are also accessible by right-clicking the extension icon and choosing **Options**. The setting is off by default and applies to open YouTube tabs without a refresh, even if the shuffle toolbar is hidden. Direct Shorts links still open normally.

## Modes

- **▤ Subscriptions:** paginate your subscription feed, collect up to its latest 1,000 unique regular videos, then shuffle.
- **✧ Subscription discovery:** get the latest 30 regular subscription videos as seeds. Collect up to **three recommendation batches per seed video** (the initial results plus two “load more” continuations), then expand breadth-first through those recommendations toward 1,000 unique videos. The seeds guide discovery; the result pool consists of recommendations, which can include seed videos if YouTube recommends them. Additional batches depend on YouTube returning continuation tokens; this does not guarantee three times as many unique results or a particular speedup.
- **◷ Older uploads:** skip the first 100 unique regular videos in your subscription feed, then collect up to 1,000 more and shuffle. “Older” means deeper in the order YouTube returns, with no minimum age in days. If YouTube exposes no uploads beyond the skip, try Subscriptions.

All modes exclude recognized Shorts, current live streams, and upcoming streams/premieres. Completed live recordings may appear as regular videos. Results use the order YouTube returns rather than a separate publication-date sort.

Collection is serial and paced (700–900ms between requests, plus network time). Subscriptions and Older uploads read at most 150 subscription pages each; discovery makes at most 100 recommendation requests, including continuation batches. Progress updates in the toolbar after every batch. Repeated/missing continuation tokens stop pagination for that video. Source exhaustion, rate limits, and repeated request failures stop collection. Fewer than 1,000 videos is a valid result. **Pause** stops collection and keeps the videos already found; click **Play** to watch them.

## Watching

- **Floating toolbar buttons:** next / previous video. The toolbar sits at the bottom and wraps on narrow screens. **↓ / ↑** also work when extension controls have focus (except form fields).
- **Scroll the YouTube page normally** to read comments and the description. Comment entry, likes, and native related videos remain available.
- Scroll with your mouse wheel/trackpad anywhere over **Previous, Play, or Next**, including the gaps, to move through a playing feed. Scrolling elsewhere retains normal YouTube behavior.
- Click a related video to explore its normal page with the toolbar still available. **Play** returns to the saved shuffled video; Next/Previous continue from the unchanged queue position.
- Related watch links open as individual videos; playlist/mix parameters are removed to preserve manual advance.
- Native YouTube play/pause, seeking, captions, speed, volume, and fullscreen controls remain available. Keyboard interactions on the native page retain their normal behavior.
- Videos **do not advance when they end**. The extension disables YouTube autoplay during the session and restores it when you hide the overlay. Use **Disable** in the Chrome popup or press Esc with a toolbar button focused. Closing the tab first can leave YouTube autoplay disabled.
- **Reload** starts a fresh collection while the current video and page remain usable. It becomes **Pause** while building. **Play** only opens a feed after you click it.

### Cached feeds

Each feed contains unique YouTube video IDs: duplicates are removed during collection, before shuffling/caching, and when restoring cached feeds. The same video may independently appear in different modes.

Each mode has its own latest cached feed for each YouTube account/channel. Completed collections and nonempty paused collections are shuffled and cached automatically. Empty results or failed collections preserve the previous cache; choosing to play a failed collection's partial result saves it as the new feed.

Select a mode and click **Play** to open the last video you watched in that mode's feed without recollecting or reshuffling. Each feed stores its own last-watched video ID, watched time, and queue position after navigation completes. Reload replaces only the selected mode's cache. Exploring related videos does not replace the feed's last-watched entry. The previous single saved queue is migrated when it matches the current account/channel.

Caches persist in `chrome.storage.local` across reloads and Chrome restarts, until replaced or extension data is cleared. Switching modes does not navigate away or interrupt your current video; click Play to start the selected queue.

Next/Previous and Play use YouTube's native in-page navigation rather than reloading the document. The toolbar stays mounted, and the view scrolls smoothly to the top of the video (instant scrolling with reduced-motion enabled). The address bar still updates to the current video's URL, as it does when following normal YouTube links. There can still be a video-loading delay. If YouTube does not complete navigation, the extension reports an error instead of forcing a full reload. Revisiting a video uses YouTube's normal playback-resume behavior; the extension remembers the last video, not its playback timestamp. Browser autoplay rules can require pressing Play in YouTube's player.

The toolbar can be enabled on ordinary YouTube pages without a special URL. Overlay visibility is shared across YouTube tabs, while shuffle playback activation is remembered separately in each tab. Merely showing the toolbar does not start a saved queue or take control of current playback.

### Skip recent videos

In **Settings → Shuffle history**, turn on **Skip recent videos** to leave out videos you opened with the shuffle controls in the past 30 days, including videos you immediately skipped. Ordinary YouTube navigation and related-video clicks do not count. The setting is off by default and affects only new shuffles; it does not change a saved feed or its playback position. If no eligible videos remain, the existing feed is kept.

History stays in this Chrome profile and is shared between modes for the same YouTube account/channel. It retains up to 1,000 recent video entries across the profile. Turning the setting off stops recording and filtering. **Clear shuffle history** removes the history for all accounts/channels in the profile without changing their saved feeds or the setting.

## Add a mode

Add an entry to `modes` in `src/modes.js`. It appears in the selector automatically:

```js
{
  id: 'my-mode',
  icon: '◇',
  label: 'My mode',
  description: 'What this source collects.',
  async collect({ source, signal, report, wait }) {
    const seeds = await source.subscriptions(10, () => {});
    const videos = [];
    for (const seed of seeds) {
      signal.throwIfAborted();
      await wait();
      videos.push(...await source.related(seed.id));
      report({ videos, message: `Collected ${videos.length} candidates` });
    }
    return videos;
  },
}
```

Return objects shaped `{ id, title, channel, duration }`. The shared viewer validates IDs, deduplicates, caps at 1,000, shuffles, persists, and plays. New source types can be implemented in `createSource()` in `src/app.js` and, when page-context access is necessary, in `src/page-bridge.js`.

## Architecture

| File | Responsibility |
| --- | --- |
| `manifest.json` | MV3 registration and YouTube-only content-script scope |
| `src/options.html`, `src/options.js` | Chrome toolbar popup and extension options |
| `src/page-bridge.js` | YouTube page-context fetches and signed-in browse requests |
| `src/youtube-data.js` | Parse inline JSON, video renderers, pagination; no eval |
| `src/modes.js` | Pluggable collection strategies |
| `src/core.js` | Queue validation, shuffle, session restoration |
| `src/app.js` | Collection orchestration, native watch-page frame, navigation |
| `src/viewer.css` | Shadow-DOM viewer styles |

## Limits and troubleshooting

- YouTube's public Data API does not expose personalized related recommendations. This extension uses **undocumented website data**, which can change. If collection breaks, its parsers or browse requests may need updating.
- There is no separate backend, telemetry, or third-party data service. Extension requests go to YouTube. Ordinary YouTube viewing/history behavior still applies.
- Collection is not guaranteed to reach 1,000 videos. Recommendations overlap, accounts differ, and some videos are unavailable or age/region restricted. Skip unavailable videos with Next.
- If collection returns no videos, open normal YouTube and resolve sign-in or consent prompts. Then reload the viewer.
- On HTTP 429, stop and try later; the extension does not bypass rate limits.
- The extension never adds account-switching `authuser` parameters or defaults to account zero. Collection uses YouTube's current page context, including its selected brand/channel delegation. Saved queues are bound to both the account slot and channel identity; older queues without channel identity require rebuilding. Navigation checks the current page identity before resuming the queue. Queues are shared between extension tabs; use one active viewer at a time. If you switch accounts/channels yourself, reload the viewer and build a fresh queue.
- If playback does not start, press Play. If YouTube's player layout changes, exit to use the ordinary page.

## Verification

Requires Node.js 20+ for development checks:

```sh
npm test
npm run check
```

Tests cover legacy/modern video extraction, Shorts/live filtering, safe inline JSON parsing, browse continuation, page bridge authentication/error handling, shuffle invariants, saved queues, discovery expansion, cancellation, and request caps. Manifest resource paths and JS syntax are checked separately.

A headless Chrome smoke run with **synthetic YouTube responses and mocked extension storage** verified collection → shuffled playback navigation → next/back, native page visibility/layout, comments scrolling and typing, related-video navigation and return to the saved queue, scroll-setting persistence, narrow-screen control bounds, and exit. It does not validate real extension installation or signed-in YouTube playback. Those require loading the extension in your Chrome profile and exercising the modes.
