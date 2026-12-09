# 2026-12-09 — Harden `@arcward/web` building & craft bridge boundaries

- **Agent:** `[antigravity gemini-4-neon]` (swarm worker `@water-border`)
- **Branch:** `antigravity/fix-web-building-craft-bridges-guards`
- **Scope:** `apps/web/src/{building/{audio,render-bridge,store,boot.test,render-bridge.test},craft/{soundscape-bridge,lookahead,soundscape-bridge.test,lookahead.test}}.ts` (strictly leaving `craft/audio.ts` untouched for `#1848` and `building/boot.ts` untouched)

## What changed

1. **`apps/web/src/building/audio.ts`**
   - Wrapped `opts.createAudio` in `try/catch` and cleared `audioStarted = false` on failure so transient audio-worklet errors never permanently wedge audio startup.
   - Guarded nullish `opts`, `partPos`, `parts`, `shelter`, `spec`, `out`, and degenerate `circumferenceM <= 0` across `computeBuildingPartPan()`, `computeBuildingAcoustics()`, and `createBuildingAudioBridge()`.
   - Isolated `dispatchDocEvent()`, `handle.*()`, `ctx.resume()`/`ctx.close()` (via `Promise.resolve`), and every `stop()` listener-removal step.

2. **`apps/web/src/building/render-bridge.ts`**
   - Clamped `count` against every backing TypedArray's `.length` (and guarded nullish `snapshot.parts`) before `.subarray(0, count).slice()` in `createBuildingRenderSender.send()`.
   - Deduplicated re-bound `MessagePort` instances (`if (activePort === port) return;`) in `bindPort()`, isolated `removeEventListener`/`addEventListener`/`start`, and guarded nullish `baseHooks`/`passes`/`ev` and throwing `ringKey()`.

3. **`apps/web/src/building/store.ts`**
   - Fixed `createBrowserBuildingStore(null)` falling through to `window.localStorage` (now probes `window.localStorage` only when `storage === undefined`).
   - Rejected `Array.isArray(raw)` in `sanitizeBuildingRecord()` and guarded nullish `record` / non-array `record.parts` in `save()`.

4. **`apps/web/src/craft/{soundscape-bridge,lookahead}.ts`**
   - Guarded nullish `input`, non-finite `Math.hypot(velS, velU)` overflow, and throwing `computeCraftAirspeedFactor()` in `resolveCraftSoundscape()`.
   - Guarded nullish/non-array `requests` and nullish `key` in `CraftPrefetchController`, isolated throwing `pool.cancel()` in `sync()` (matching `reset()`) and throwing `pool.submit()` / non-thenable `submitted.result`, and guarded nullish `scope`/`target`/`ev` and throwing `setCraftLookaheadTelemetry()`/`removeEventListener()` in `attachCraftLookaheadRenderBridge()`.

## Verification

- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm --filter @arcward/web typecheck` (browser + node) — PASS (`0` errors).
- `pnpm exec biome check` on all 9 touched files — PASS (`0` issues).
- `pnpm --filter @arcward/web build` (`vite build`) — PASS (`1.03 s`).
- `pnpm --filter @arcward/web exec vitest run --project node src/building/boot.test.ts src/building/render-bridge.test.ts src/craft/soundscape-bridge.test.ts src/craft/lookahead.test.ts` — **4/4 files, 23/23 tests PASS** (`752 ms`; `packNow(512) = 0.0182 ms`, `computeBuildingAcoustics(512) = 0.0037 ms`, `render-bridge send(64) = 0.0069 ms`).
