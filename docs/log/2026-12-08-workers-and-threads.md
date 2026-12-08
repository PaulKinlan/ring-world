# 2026-12-08: workers and threads (Claude, Fable 5.2)

- Paul gave tech direction: workers throughout (so `OffscreenCanvas`), `SharedArrayBuffer` or `MessagePort` for messaging, `AudioWorklet` for sound, Chrome first with easy polyfills only. Recorded as decision `2026-12-08-workers-and-threads.md`; design in `docs/design/14-threads-and-workers.md`; pointers added in 05 and 08.
- `SharedArrayBuffer` needs cross-origin isolation (COOP `same-origin` plus COEP). Consequences for Cloudflare: headers set by the serving Worker, R2 assets served on the game's origin, no third-party resources in the page, redirect-based sign-in later.
- Checked against the HTML-in-canvas explainer (github.com/WICG/html-in-canvas, read 2026-12-08): `ElementImage` snapshots can be transferred to a worker and drawn to an `OffscreenCanvas`, with a WebGPU texture path. So in-canvas UI and a worker-owned canvas are compatible in the current proposal.
- Not checked: Cloudflare's `_headers` file for static assets (docs could not be fetched from here). The design does not depend on it because the Worker sets the headers itself. Also not checked: WebGPU-in-worker support outside Chrome.
