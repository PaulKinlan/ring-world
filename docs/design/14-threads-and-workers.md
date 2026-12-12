# 14. Threads and workers

Paul's direction (2026-12-08, decision `2026-12-08-workers-and-threads.md`): the game is
built on workers, which may mean `OffscreenCanvas`; `SharedArrayBuffer` and `MessagePort`
are the candidates for passing data; sound uses `AudioWorklet`; Chrome comes first and
other browsers are supported where a polyfill is easy.

The thread layout and rules below are a proposal that follows from that direction.

## Who runs where

| Thread | Owns | Never does |
| --- | --- | --- |
| Main (the page) | DOM, input events, pointer lock, HTML UI, start-up wiring | Generation, simulation, GPU work |
| Render worker | The canvas (handed over with `transferControlToOffscreen`), the WebGPU device, the frame loop | Game rules |
| Sim worker | Game state and rules at a fixed tick: the local "server" from 05 | Drawing |
| Worldgen pool | Terrain, meshing, digging remesh, life placement. Several workers, sized from `navigator.hardwareConcurrency` | Holding state between jobs |
| Audio thread | Mixing and synthesis in an `AudioWorklet` | Loading or decoding (done in a worker, handed over) |

The main thread's whole job is to stay free, so input and UI never wait behind a slow
frame, and a long generation job can never make the page unresponsive. Its budget is a
couple of milliseconds per frame.

The step 3 prototype needs only three of these: main, render worker and the worldgen
pool. Starting with rendering already in a worker is cheaper than moving it later.

## How threads talk

Three tools, each for one job:

1. **`MessagePort` for commands and events.** Each pair of threads that talk gets its
   own `MessageChannel`, set up once by the main thread. After that, workers talk to
   each other directly and the main thread is not a relay. Messages are small, typed
   and versioned.
2. **Transferred buffers for bulk results.** A finished chunk mesh moves from a
   worldgen worker to the render worker as a transferred `ArrayBuffer`: no copy, one
   owner at a time.
3. **`SharedArrayBuffer` for state that is read every frame.** Camera and player
   transform, the current input snapshot, the positions the sim hands to the renderer,
   and the audio ring buffers. Written by one thread, read by others, with `Atomics`
   for hand-over. Workers may block with `Atomics.wait`; the main thread never does.

Rules that keep this safe:

- All of it sits behind one small `@arcward/transport` interface (`packages/transport/src/port.ts`
  for `PortLike`, with `channel.ts`, `snapshot.ts`, and `ws-port.ts` exported from
  `@arcward/transport`; `@arcward/core` owns message/buffer schemas only). Game code sends and
  receives typed messages and reads snapshots; it does not know which tool carried
  them. This is the same seam that later carries the sim over a WebSocket to a
  Durable Object (05).
- Every shared buffer has exactly one writer, and its layout is defined in one file.
- **Shared memory is an optimisation, never a requirement.** If the page is not
  cross-origin isolated (`crossOriginIsolated` is false), the same interface falls
  back to copying over ports. This is the main thing that keeps other browsers, and
  embedded views, working without a second code path in the game.

## What `SharedArrayBuffer` requires

Browsers only allow `SharedArrayBuffer` on a **cross-origin isolated** page. That means
two response headers on the page (and on the worker scripts):

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

What this changes for us:

- **Cloudflare.** The Worker that serves the game already sets `Reporting-Endpoints`
  (08); it sets these two headers the same way, on every response. Preview deployments
  get them too.
- **Everything the page loads must be same-origin, or opt in.** Assets in R2 are served
  through our own Worker on the game's origin, not from a separate bucket domain. Any
  third-party script, font, image or iframe would have to send CORS or
  `Cross-Origin-Resource-Policy` headers, so the simple rule is: no third-party
  resources in the game page.
- **Sign-in later.** `same-origin` opener policy cuts the link to pop-up windows, so
  pop-up based sign-in flows will not work. Use redirect flows.
- **Embedding.** A shared link opened inside someone else's page (an iframe) is only
  isolated if that page is too. The copy fallback covers this.
- **Local development.** The local collector Worker and the dev server send the same
  headers, so dev behaves like production.
- **Rollout.** Both headers have report-only forms that send violations through the
  Reporting API. These go to our collector like every other report (08), so we can
  see what would break before enforcing.
- **A bonus for measurement.** Isolated pages get finer timer resolution and access to
  `performance.measureUserAgentSpecificMemory()`, both useful to `obs`.

`require-corp` is chosen over the easier `credentialless` because it works in every
browser that supports isolation, and with everything same-origin it costs nothing.

## UI when the canvas lives in a worker

HTML UI stays on the main thread, where the DOM is. For HTML drawn into the canvas
(decision `2026-12-07-ui-html-in-canvas.md`), the current HTML-in-canvas proposal
supports this layout: the main thread captures an element as an `ElementImage`, which
can be transferred to a worker and drawn there, including into a WebGPU texture, and
the worker reports back where it drew the element so clicks land correctly. The API is
still experimental and its names are still changing, so it stays inside the `ui`
module, and the plain overlay path (HTML above the canvas, on the main thread) is the
one that must always work. The overlay is unaffected by moving rendering to a worker.

## Sound

Sound is mixed and synthesised in an `AudioWorklet`, on the browser's audio thread, so
it cannot stutter when a frame is slow. The sim sends sound events; continuous
parameters (listener position, wind, engine tone) are read from shared memory where
available. Procedural sound suits a procedural world: dig and impact sounds can be
driven by the material being hit (10). `AudioWorklet` is available in all current
browsers, so no fallback is planned.

## Browser support

Chrome first. Other browsers are supported where it costs a thin shim behind an
existing interface, and not where it would need a second implementation.

| Feature | If missing |
| --- | --- |
| WebGPU | No game. A clear message. (Unchanged from 04.) |
| WebGPU in a worker with `OffscreenCanvas` | Run the same renderer on the main thread. The renderer takes "a canvas" and does not care which thread it is on. |
| `SharedArrayBuffer` (not isolated) | Copy over ports, as above. |
| HTML-in-canvas | HTML overlay. |
| `AudioWorklet` | None planned. |

Support outside Chrome for WebGPU inside workers has been changing and is not checked
here; it is checked when another browser becomes a target.

## Observability across threads

Each thread records `obs` spans into its own buffer and flushes over its port, so
tracing never blocks a hot thread. Frame reports show time per thread (main, render,
sim, worldgen, audio underruns) and time spent waiting on messages. A budget check
fails if main-thread work per frame goes over its limit.

## Open points

- **T1.** Sim and render in one worker or two. Two is cleaner and matches the server
  shape; one avoids a frame of hand-over delay. Proposal: two, measured in the
  prototype.
- **T2.** How many worldgen workers on low-core laptops. To be measured.
- **T3.** Whether input should reach the render worker directly through shared memory
  to cut latency for camera look. Proposal: yes where isolated.
