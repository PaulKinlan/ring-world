# Arch telescope: generate far-ground patches in a worldgen worker (`#5147`)

- **Tool / Model:** Antigravity (`swarm render-trees`)
- **Issue:** [`#5147`](https://github.com/PaulKinlan/ring-world/issues/5147) (*Found while building `web-arch-telescope`, `#4932`*)
- **Branch:** `antigravity/perf-5147-arch-telescope-worker`

## Problem
`apps/web/src/arch-telescope/boot.ts` previously generated the `128×128` far-ground patch synchronously on the main UI thread (`telescopePatch(ctx, sighting.pos, fieldM, ringTime(spec))`) each time the telescope settled on a new terrain block (`5–10 ms` per cold block, `0.2 ms` warm — causing dropped frames on the page).

## Changes (`apps/web/src/arch-telescope/`)
- Added [`patch-worker-boot.ts`](../../apps/web/src/arch-telescope/patch-worker-boot.ts) and [`patch-worker.ts`](../../apps/web/src/arch-telescope/patch-worker.ts) (matching `apps/web/src/models/site-worker*.ts`):
  - Dedicated off-main-thread Web Worker running `telescopePatch` via `bootstrapSeededWorker` + `ringContext` + `ensureGeneratorForSpec` / `needsWorldGeneratorLoad`.
  - Transfers standalone `ArrayBuffer`s (`heights`, `cover`, `water`, `cloud`, `albedo`) zero-copy via `postMessage(msg, transfer)` (deduplicated with `collectPatchTransferBuffers`; safe with `staticCache` because `telescopePatch` returns freshly sliced buffers).
  - Drops superseded queued `generate` requests while awaiting async pluggable generator loads (`reqId !== latestGenerateReqId`).
- Updated [`boot.ts`](../../apps/web/src/arch-telescope/boot.ts):
  - Spawns `new Worker(new URL('./patch-worker.ts', import.meta.url), { type: 'module' })` lazily ONLY when raised (`raised === true`) and aiming at a ground block (`0` workers on cold boot or open sky).
  - Eliminates main-thread `telescopePatch` calls whenever Web Workers are available, tracks `activePatchReqId` + `wantedPatchKey` to discard stale/canceled responses after slewing, lowering (`raise(false)`), or switching rings, and terminates the worker cleanly on `stop()`.
  - Falls back cleanly to synchronous `telescopePatch` in headless Node environments lacking `Worker` or if worker initialization fails.
- Updated [`render-bridge.ts`](../../apps/web/src/arch-telescope/render-bridge.ts): transfers standalone `patch` buffers (`heights`, `albedo`, `cloud`, `cover`) zero-copy to the render worker port as well.
- Added [`patch-worker.test.ts`](../../apps/web/src/arch-telescope/patch-worker.test.ts) (`3` Node tests) and updated [`boot.browser.test.ts`](../../apps/web/src/arch-telescope/boot.browser.test.ts) (`expect.poll` verifying real module Worker delivery end-to-end in Chromium).

## Verification
- `biome check` (`10` files in `src/arch-telescope/`), `tsc --noEmit` PASS.
- Targeted Node tests (`src/arch-telescope/`, `dev/worklet-dist.test.ts`, `src/skeleton/bundle-diet.test.ts`): `5/5` files, `23/23` tests PASS (`7.02 s`).
- `vite build`: `2,695` modules, `✓ built in 3.16s` (`patch-worker.ts` bundled cleanly via `vite:worker-import-meta-url`).
- Pending `[chromium-slot]` real-Chromium run for `apps/web:test:browser` (`src/arch-telescope/boot.browser.test.ts`) + full uncached `pnpm check --strict`.
