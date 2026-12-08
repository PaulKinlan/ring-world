# Worker-based architecture, Chrome first

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul

## Context
Paul said: make sure we are using workers, which might mean `OffscreenCanvas`; consider `SharedArrayBuffer` or `MessagePort` for message passing; focus on Chrome first, with other browsers fine where polyfilling is easy; use `AudioWorklet` for sound.

## Decision
The game runs on workers. Rendering happens in a worker on an `OffscreenCanvas`; simulation and world generation run in their own workers; sound runs in an `AudioWorklet`. Threads talk over `MessagePort`, with `SharedArrayBuffer` for per-frame state where the page is cross-origin isolated. Chrome is the first target. Other browsers are supported only through thin fallbacks behind existing interfaces.

## Consequences
- The page must be cross-origin isolated for shared memory, so the Cloudflare Worker sends `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`, all assets are served from the game's own origin, and third-party resources are kept out of the game page.
- Shared memory is optional at run time: without isolation the same interface copies over ports.
- The main thread is left with input, DOM and UI only.
- The thread layout and messaging rules in `docs/design/14-threads-and-workers.md` are a proposal for Paul to edit.
