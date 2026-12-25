# The Long Cut: Viewer design

## Direction
User-approved compact floating toolbar over the completely normal YouTube watch page. Keep the actual player, description, comments, and related videos accessible. No page-layout adjustments or reserved space for the extension.

## Scene and system
The viewer is used for sustained video watching, often in dim light. A charcoal surround reduces glare around the video. Use system sans-serif, off-white primary text, muted gray secondary text, and a restrained blue for the primary action and focus. No decorative gradients or external fonts.

## Layout
A bottom-centered floating toolbar owns mode selection, collection, return-to-feed, exit, queue position, and previous/next controls. It appears automatically on ordinary YouTube pages. Collection uses a small dismissible panel anchored above the toolbar, hidden initially; never a full-page surface or scrim. It wraps within narrow screens. All styles are scoped to the extension's shadow DOM. Never change document padding, page width, masthead position, player sizing, or native visibility. Page interaction and existing playback continue during collection. Collection completion requires an explicit Watch action before navigating.

## Interaction
Manual navigation with buttons, ArrowUp/ArrowDown when extension controls have focus, and always-enabled deliberate wheel gestures over the shuffle rail only; no checkbox. Normal page scrolling and keyboard interactions must continue to work in comments, player controls, and native dialogs. Related-video clicks open their complete watch page inside the shuffle frame without changing queue position; Return to feed returns to that position. At the end of a video, wait. Respect reduced motion, show visible keyboard focus, and make loading, partial collection, cancellation, and errors explicit.

The extension icon toggles toolbar visibility in the existing tab and never opens a new tab. Showing the toolbar alone does not activate shuffle playback. Exit stops collection and hides the toolbar; closing only the panel leaves collection running.

Next/Previous and Resume dispatch YouTube's native in-page navigation and keep the toolbar mounted. Scroll back to the video at the top after navigation, smoothly unless reduced motion is requested. Do not animate or replace the entire native page. Commit the last-watched feed entry after navigation completes; a failed navigation must not advance the cached resume position.

## Tokens
- Background #111318; surface #1c2028; border #363d49.
- Foreground #f3f5f7; secondary #b5bdcb; accent #9bc2ff; accent text #122442.
- Radius 8px for controls; spacing uses 4px multiples.
- Body 14px, supporting copy 13px, video title 20px; compact layout at 720px.
