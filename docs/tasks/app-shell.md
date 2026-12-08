---
id: app-shell
title: "Game page, boot sequence and worker wiring"
milestone: M1
wave: 2
package: apps/web
owns:
  - apps/web/**
depends_on: [transport, obs-client, address, collector]
critical_path: false
size: M
design: [05-architecture.md, 07-world-addresses.md, 14-threads-and-workers.md]
---

## Goal

The page that starts everything: checks, workers, channels, shared buffers, the URL,
and the dev server that serves it all with the collector running locally.

## Consumes

`Channel`, `createSnapshotBuffer` from `transport`; `startHub` from `obs`;
`parseAddress`, `formatAddress` from `address`; `ringSpecFromName` from `ringspec`
(stub until it merges); `startInput` from `input`; worker start functions from
`render`, `sim`, `worldgen` (each a one-line entry file here).

## Produces

- `index.html`, `src/main.ts`, `src/workers/{render,sim,worldgen}.ts` (one-line entries),
  `vite.config.ts` with the Cloudflare Vite plugin pointing at `apps/collector`,
  workbench discovery from `packages/*/workbench/*.html`, and module workers.
- Boot sequence, each step timed with `obs`: (1) start obs hub; (2) check
  `navigator.gpu` (clear message if missing) and `crossOriginIsolated` (log, use copy
  fallback); (3) parse the address, build the ring spec, write the corrected address
  back with `history.replaceState`; (4) create channels and snapshot buffers; (5) start
  render worker with the transferred `OffscreenCanvas`, N worldgen workers, sim worker;
  (6) start input and UI; (7) `obs.event('first-frame')` when render reports it.
- URL sync: `view` messages from sim update the address at most every 5 s with
  `replaceState` (never adding history); `obs` context address updated with it.
- Flags from `?flags=` passed to every worker in `init`.

## Steps

1. Browser test: page boots with stub workers; isolated and not isolated paths; a bad
   address shows an error and falls back to a random ring.
2. Implement; measure time to first frame and main-thread work per frame.

## Definition of done

`pnpm dev` serves the page with all headers from the local collector; boot steps visible
as spans in the local D1; main-thread work under 2 ms per frame (measured with the
debug pass running).

## Out of scope

The UI panels (`ui-overlay`), game behaviour (`sim-core`).
