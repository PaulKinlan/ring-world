# 2026-12-10 — Lazy Render Bridges, Packed Transferables & Shared Main-Thread rAF Scheduler (`m2-world` Rank #5 & #7)

- **Tool / Model:** Antigravity (`antigravity gemini-4-neon`, swarm worker `markings-ui`)
- **Branch:** `antigravity/perf-lazy-render-bridges-transferables-raf`
- **Scope:**
  - `apps/web/src/workers/render-bridges-lazy.ts` (new lazy bridge loader)
  - `apps/web/src/workers/render.ts` (switched Render Worker entry to `composeLazyRenderWorkerBridges`)
  - `apps/web/src/workers/render-bridges.ts` & `apps/web/src/workers/render-bridges.test.ts`
  - `apps/web/src/shared/raf-loop.ts` & `apps/web/src/shared/raf-loop.test.ts` (new shared single-rAF scheduler)
  - `apps/web/src/fauna/{render-bridge,boot}.ts`
  - `apps/web/src/weather/{render-bridge,boot}.ts`
  - `apps/web/src/thermal-plumes/{render-bridge,boot,plumes.test}.ts`
  - `apps/web/src/sky-trails/{render-bridge,boot,trails.test}.ts`
  - `apps/web/src/warp-streaks/{render-bridge,boot}.ts`
  - `apps/web/src/rim-aurora/{render-bridge,boot}.ts`
  - `docs/log/2026-12-10-perf-lazy-render-bridges-transferables-raf.md`

## What Changed
1. **Lazy Flag-Gated Render Bridges (`apps/web/src/workers/render-bridges-lazy.ts`, `render.ts`, `render-bridges.ts`):**
   - Replaced eager `import.meta.glob('../*/render-bridge.ts', { eager: true })` on the Render Worker boot path with lazy `import.meta.glob('../*/render-bridge.ts')` (`composeLazyRenderWorkerBridges`).
   - Bare `/` now downloads **0** opt-in feature bridges and registers **1** single worker `message` listener (instead of 44) with **0** `onInit`/`onRing`/`onPasses` wrapper depth.
   - On first `{ __arcward<Feature>Port: true, port }` handoff, only that single bridge chunk (`1.9–5.8 KB`) is dynamically imported, attached to an isolated sub-scope, replayed with latest `(onInit, onRing, onPasses)` state, and handed queued handoff event(s) for lossless `MessagePort` startup.
   - Kept `collectRenderWorkerBridgeAttachers` & `composeRenderWorkerBridges` exported from `render-bridges.ts` for 100% backwards compatibility with existing unit/browser tests (and completely unreachable from production `workers/render.ts`).
2. **Shared Single-rAF Main-Thread Scheduler (`apps/web/src/shared/raf-loop.ts`):**
   - Per-`Window` `WeakMap`-isolated single `requestAnimationFrame` loop supporting per-subscriber `intervalMs` throttling, zero per-frame array allocations, throwing-callback isolation, ref-counted `visibilitychange` auto-pause/resume, and immediate `cancelAnimationFrame` on last `dispose()` / pause.
   - Wired all 6 high-frequency modules (`thermal-plumes`, `sky-trails`, `warp-streaks`, `rim-aurora`, plus `fauna` & `weather` when `requestAnimationFrame` is present with `.unref?.()` `setInterval` headless fallback) onto `subscribeSharedRaf`.
3. **Zero-Copy Packed Transferable Bridges (`fauna`, `weather`, `thermal-plumes`, `sky-trails`, `warp-streaks`, `rim-aurora`):**
   - `fauna`: packed all 9 SoA arrays into one contiguous 8-byte-aligned `ArrayBuffer` transferred via `[buffer]` (`packFaunaBatchBuffer`/`unpackFaunaBatchBuffer`) and cached `species` per ring so steady-state frames transmit zero JS object arrays.
   - `weather`: packed 10-field `WeatherRenderSample` into a transferable `Float64Array` (`WEATHER_PACKED_STRIDE = 10`, preserving exact floats & `Infinity`) transferred via `[data.buffer]`.
   - `thermal-plumes`: packed plumes into a transferable typed array (`THERMAL_PLUME_PACKED_STRIDE = 10`) transferred via `[data.buffer]`.
   - `sky-trails`: packed trail nodes into a transferable typed array (`SKY_TRAIL_PACKED_STRIDE = 13`) transferred via `[data.buffer]`.
   - `warp-streaks`: packed motion telemetry into a transferable 28-byte `Float32Array` (`WARP_STREAKS_PACKED_STRIDE = 7`) transferred via `[data.buffer]`.
   - `rim-aurora`: packed activity + curtains into a transferable typed array (`RIM_AURORA_ACTIVITY_STRIDE = 3`, `RIM_AURORA_CURTAIN_PACKED_STRIDE = 11`) transferred via `[data.buffer]`.
   - All 6 receivers retain backwards-compatible support for legacy structured-clone payloads alongside packed Transferable payloads.

## Measurements
- **Render Worker cold-boot bridge bundle (`vite build apps/web`):**
  - **Before:** `render-bridges-*.js` = **`167 KB`** (all 44 bridges eagerly bundled into Render Worker startup)
  - **After:** `render-bridges-lazy-*.js` = **`9.0 KB`** (**`-158 KB` / `94.6%` reduction**; 44 bridges code-split into `1.9–5.8 KB` on-demand chunks, `0` loaded on bare `/`)
- **Main-thread rAF loops when all 6 modules are active:** `6` independent loops/timers -> **`1`** shared `requestAnimationFrame` loop.
- **Verification:** `pnpm check` (full local gate), Biome, `tsc`, Node & Chromium Vitest, and `vite build apps/web` (recorded in PR verification comment).
