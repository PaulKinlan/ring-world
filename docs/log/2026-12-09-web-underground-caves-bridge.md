# Log: Live `UndergroundCavesPass.setCaveContext` render bridge (`?flags=underground-caves`)

- **Date:** 2026-12-09
- **Tool / Model:** `antigravity gemini-flash-next` (`ui-craft`)
- **Branch:** `antigravity/fix-web-underground-caves-bridge` (from `origin/main@8781ed01`)

## Problem found

- `apps/web/src/flags/underground-caves.ts` probed terrain height (`groundH`) and geometric cave enclosure (`acoustics.enclosure`), dispatched `arcward:underground-cave-acoustics`, and updated `CaveReverb` audio parameters, but had no MessagePort bridge to push `setCaveContext(surfaceHeightM, enclosure)` to `UndergroundCavesPass` (`packages/render/src/underground-caves/pass.ts`).
- `apps/web/src/caves-lighting/render-bridge.ts` checks for `setCaveContext && setShafts && setPointLights && setSuitHeadlamp`, so it never matched `UndergroundCavesPass`.
- `apps/web/src/flags/underground-caves.ts` also read only `app.readLiveView()`, which returns `null` when shared memory is inactive (`copy-snapshots` / non-isolated browsers).

## What we changed

1. **`apps/web/src/underground-caves/render-bridge.ts` (new, auto-discovered by `apps/web/src/workers/render-bridges.ts`):**
   - Exported `attachUndergroundCavesRenderBridge`, `createUndergroundCavesSender`, `isUndergroundCavesPortMessage`, and `sanitizeUndergroundCavesState`.
   - Restricted pass matching (`takesUndergroundCaves`) strictly to `pass.name === 'underground-caves'` with `typeof setCaveContext === 'function'` and `typeof setShafts !== 'function'` so active `CavesLightingPass` instances never double-receive cave context updates.
   - Added `onPasses` device-recovery replay (ignoring unmatched-ring messages so active state cannot be clobbered), `onRing` ring-swap reset to `(null, 0)`, sender deduplication across identical consecutive polls, port re-bind cleanup, finite/range sanitization, and `obs.error(..., { kind: 'render.underground-caves.set' })` isolation.
2. **`apps/web/src/flags/underground-caves.ts`:**
   - Added `configure(boot)` to create a `MessageChannel` and transfer `{ __arcwardUndergroundCavesPort: true, port }` only to `'render'` workers, with abort/unclaimed port cleanup.
   - Decoupled visual/worldgen bridge loading (`lazyRender`) from Web Audio module loading (`ensureAudioMod`) so visual cave context starts without blocking on `@arcward/audio`.
   - Streamed `(surfaceHeightM, acoustics.enclosure)` via `renderSender.send` with `readLiveView() ?? readCurrentView()` support (shared + copy fallback), cleared/re-synced cleanly on `onRingChange`, emitted transition `obs.event` telemetry (`underground_caves.render_bridge`, `underground_caves.context`), and cleared/closed the sender/port cleanly on `stop()`.
3. **Tests (`apps/web/src/underground-caves/render-bridge.test.ts`, `apps/web/src/flags/underground-caves.test.ts`):**
   - Verified auto-discovery via `workers/render-bridges`, port validation, state sanitization, `UndergroundCavesPass`-only delivery vs `CavesLightingPass`, sender deduplication, ring-swap reset, device-recovery replay, port re-binding, malformed payload isolation, `obs.error` / `obs.event` telemetry, `configure()` worker filtering + abort cleanup, copy-fallback (`readCurrentView`) streaming, and teardown reset.

## Verification

- `pnpm biome check apps/web/src/underground-caves/ apps/web/src/flags/underground-caves.ts apps/web/src/flags/underground-caves.test.ts` — PASS (`Checked 4 files`)
- `pnpm --filter @arcward/web lint` — PASS (`Checked 366 files`)
- `pnpm --filter @arcward/web typecheck` — PASS (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`)
- Targeted Node Vitest (`render-bridges.test.ts`, `render-bridge.test.ts`, `underground-caves.test.ts`) — PASS (`3` files, `18` tests, `600ms`)
- Full `@arcward/web` Node Vitest (`pnpm --filter @arcward/web exec vitest run --project node`) — PASS (`116` files, `531` tests, `8.22s`)
- `pnpm --filter @arcward/web build` — PASS (`built in 824ms`)
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
