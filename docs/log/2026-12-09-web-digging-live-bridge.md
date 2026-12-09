# 2026-12-09 — Live `?flags=digging` Main-Thread, VolumeStore & `MessagePort` `DiggingPass` Bridge

- **Tool / Model:** `[antigravity gemini-flash-next]` (`player-controller`)
- **Branch:** `antigravity/feat-web-digging-live-bridge` (branched from `origin/main@4e554a5b`)
- **Owned files (7 total; zero edits to `apps/web/src/workers/render.ts`, `packages/render/src/digging/`, `packages/sim/src/digging/`, `packages/core`, or `pnpm-lock.yaml`):**
  - `apps/web/src/flags/digging.ts`
  - `apps/web/src/digging/render-bridge.ts`
  - `apps/web/src/digging/store.ts`
  - `apps/web/src/digging/boot.ts`
  - `apps/web/src/digging/render-bridge.test.ts`
  - `apps/web/src/digging/boot.test.ts`
  - `docs/log/2026-12-09-web-digging-live-bridge.md`

## What Was Built

1. **Lazy zero-cost flag activation (`apps/web/src/flags/digging.ts`):**
   - `configure()` allocates a `MessageChannel` only when `?flags=digging` is active and transfers `port2` (`{ __arcwardDiggingRenderPort: true, port }`) into the `'render'` worker.
   - `apply()` dynamically imports `../digging/boot.ts` and tears down both the controller and transferred/unclaimed ports cleanly on abort or shutdown (`0 B` / `0 CPU` when dormant on bare `/`).

2. **Auto-discovered render-worker `MessagePort` bridge (`apps/web/src/digging/render-bridge.ts`):**
   - Auto-discovered via `import.meta.glob('../*/render-bridge.ts')` inside `apps/web/src/workers/render-bridges.ts` without modifying `workers/render.ts`.
   - Note on pass method surface: `DiggingPass` (`packages/render/src/digging/pass.ts`) exposes `enqueueDensityChunk`, `removeChunk`, `setDebugSeamOverlay`, and `clearChunks` (rather than `queueVolumeChunk`/`queueMeshChunk`); `takesDiggingPass` detects `enqueueDensityChunk` (and falls back cleanly to `queueVolumeChunk` if provided by mock/alt passes) alongside `removeChunk` and `setDebugSeamOverlay`.
   - `createDiggingRenderSender` slices density/material buffers before `postMessage(..., transfer)` so caller scratch buffers stay intact across transfers.
   - `attachDiggingRenderBridge` validates incoming chunk payloads, enforces `DIGGING_BRIDGE_MAX_CACHED_CHUNKS` (`512`), forwards upserts/removals/`setDebugSeamOverlay` to matching passes, replays cached state across GPU device recovery (`onPasses`), and resets cleanly on ring swap (`onRing`).

3. **Private per-ring OPFS edit-log persistence (`apps/web/src/digging/store.ts`):**
   - `createDiggingStore` persists validated per-`RingKey` `DiggingRingSave` records (`DIG_EDIT_LOG_STORE_VERSION = 1`, `MAX_PERSISTED_DIG_EDITS = 512`) under OPFS directory `arcward-digging/<hash>.json`, automatically falling back to IndexedDB (`arcward-digging-v1`) and then in-memory storage when persistent stores are unavailable.
   - Rejects malformed JSON, non-finite brush parameters, out-of-range coordinates, or mismatched `ringKey` records cleanly (`obs.count('dig.store.rejected', 1)`), and checks `disposed` across async writes to prevent post-dispose overwrites.

4. **Main-thread sim/worldgen integration & UI controls (`apps/web/src/digging/boot.ts`):**
   - Creates a dedicated `World` (`[DIGGING_FLAG]`), synchronizes live pose via `readCurrentView` / `readLiveView` / `app.sim.on('view', ...)`, runs `@arcward/sim` (`applyDigAtView`, `applyDigOp`, `undoWorldDig`, `setDigBrush`, `setWorldDigging`), and extracts padded `18^3` density volumes via `@arcward/worldgen` (`fillPaddedChunk`, `chunkOriginS`, `chunkKeyId`) mapped to `DiggingPass.enqueueDensityChunk` / `removeChunk`.
   - Verified across `apps/web/src/`, `packages/input/src/`, and `packages/ui/src/` that `KeyQ` is conflict-free; binds unshifted `KeyQ` to apply active brush at gaze and `Shift+Q` to toggle the zero-`innerHTML` corner Digging HUD pill (`dig`/`fill`/`flatten`/`smooth`, radius step, `Undo`, `Seam Grid`, `Reset`), guarded via `keyboard-guards.ts` and `.aw-clean`.
   - Provides discrete `aria-live="polite"` (`role="status"`) feedback and `obs` telemetry (`dig.web.ready`, `dig.web.apply`, `dig.web.miss`, `dig.web.foundation`, `dig.web.undo`, `dig.web.restore`, `dig.web.clear`, `dig.store.rejected`).

## Verification & Measurements (`antigravity/feat-web-digging-live-bridge`, Node v25.3.0)

- `pnpm exec biome check --write apps/web/src/flags/digging.ts apps/web/src/digging/`: PASS (`6` files, `0` errors/warnings).
- `pnpm --filter @arcward/web exec vitest run --project node src/digging/render-bridge.test.ts src/digging/boot.test.ts`: **`2/2` files (`9/9` tests) PASS in `807 ms`**:
  - `syncChunks(4x 18^3)`: **`0.0124 ms`** normalized (`raw=0.0124 ms`, `factor=1.00`, Rule-9 limit `2.5 ms`).
  - `digAtView + fillPaddedChunk sync`: **`0.230 ms`** normalized (`raw=0.230 ms`, `factor=1.00`, Rule-9 limit `50 ms`).
- `pnpm --filter @arcward/web exec vitest run --project node`: **`117/117` files (`532/532` tests) PASS in `6.15 s`**.
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm exec turbo run typecheck lint --affected`: PASS (`8/8` tasks, `@arcward/web:typecheck` & `@arcward/web:lint` across `369` files).
- `pnpm --filter @arcward/web build`: PASS (`718 ms`, Vite split `digging/boot.ts` cleanly into its own lazy chunk).
