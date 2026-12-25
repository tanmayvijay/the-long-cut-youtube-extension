# The Long Cut: Product

<!-- impeccable:product-schema 1 -->

## Platform
web

## Users
A YouTube Premium subscriber with many subscriptions who wants to watch without choosing from a crowded feed.

## Product Purpose
A Chrome extension that turns full-length YouTube videos into a shuffled, one-at-a-time feed with forward and backward navigation. Each video opens as its full native YouTube watch page, including description, comments, and related videos, with a compact floating extension toolbar. Preserve the normal page layout without reserved extension space.

## Capabilities and Constraints
- Subscription mode: collect up to the latest 1,000 subscription videos and shuffle them.
- Discovery mode: seed from the latest 30 subscription videos, expand through related videos toward 1,000 unique videos, then shuffle.
- Discovery collects up to three recommendation batches per video using watch-next continuations, with deduplication and a 100-request overall cap.
- Modes must be extensible.
- Automatically cache the latest created feed independently per mode and account/channel, preserving its shuffled order and current position. Switching modes can resume that mode's saved feed.
- Resume opens the last watched video recorded for that feed. Next/Previous should use native in-page YouTube navigation without full document reloads.
- Reuse the already-open Chrome profile's exact YouTube account/channel on the normal YouTube tab; no separate sign-in or user-provided API keys.
- The extension icon opens a Chrome popup with preferences and a button to show or hide the floating shuffle toolbar in the current YouTube tab. Collection must not take over the page or navigate until the user chooses to watch.
- Native watch-page scrolling, comment reading/writing, and related-video exploration must remain available alongside shuffle navigation.
- Manual advance at video end, confirmed by the user.
- Regular videos only; exclude Shorts and live streams, confirmed by the user.
- Use the signed-in YouTube website; personalized recommendations are not available through the public Data API.
- Actual collection size depends on what YouTube exposes. Website integration requires maintenance as YouTube changes.

## Open Decisions
- Visual identity has not been established.
- Implementation assumption: install locally as an unpacked Manifest V3 extension first.
