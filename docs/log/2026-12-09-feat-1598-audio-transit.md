# 2026-12-09 — Wave M4-A `audio-transit` (`#1598`)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`swarm-light`)
- **Issue:** `#1598` (`feat(audio/transit): procedural AudioWorklet maglev hum, viaduct wind, tunnel echo & station chimes`)
- **Spec:** `docs/tasks/audio-transit.md`
- **Branch:** `antigravity/feat-audio-transit`

## What Was Built

1. **Contract & Snapshot Adapter (`packages/audio/src/transit/types.ts`, exported via `packages/audio/src/transit/index.ts` & `packages/audio/src/index.ts`):**
   - `AUDIO_TRANSIT_FLAG = 'transit'`, `BUDGET_TRANSIT_AUDIO_BLOCK_MS = 0.25`, `TRANSIT_AUDIO_CUE_EVENT = 'arcward:audio-transit-cue'`, `TRANSIT_VACUUM_AIR_DENSITY = 0.005`, `TRANSIT_CUE_KINDS`, `TRANSIT_STATION_AUDIO_KINDS`.
   - `transitParamsFromSnapshot()` cleanly adapts `@arcward/sim` `TransitStateSnapshot` fields (`phase`, `direction`, `isRimExpress`, `visualSpeedMps`, `physicalSpeedMps`, `altitudeM`, `nearestStation.kind`) with zero cross-package runtime dependency.
   - `formatTransitCue()` produces directional WCAG captions (`(left)`, `(right)`, center) for `departure-chime`, `arrival-chime`, `tunnel-entry`, `rim-express`, and `station-beacon`.
2. **Zero-Allocation Procedural DSP Voice (`packages/audio/src/transit/voice.ts`):**
   - `TransitVoice`: speed-proportional maglev traction harmonics (`baseHz = 54 + 158 * speed`, 2nd/3rd/Rim Express shimmer), `TptSvf` + `XorShift32` viaduct crosswind slipstream, pre-allocated stereo tunnel comb/echo delay buffers (`1999`/`2593` samples) with low-pass muffling, `8`-slot SoA polyphonic station bell/cue pool, exact `0` vacuum silence (`airDensity <= 0.005`) with stale-trigger drain, and stereo-to-mono collapse (`L === R`).
3. **AudioWorklet & Lazy Lifecycle (`packages/audio/src/transit/{protocol,worklet,start}.ts`):**
   - `'arcward-transit'` `AudioWorkletProcessor` with `0` allocations in `process()`.
   - `startTransitAudio(ctx, opts)` creates `0` nodes when dormant (`active: false` or idle snapshot), restores configured `targetVolume` cleanly across `setActive(false) -> setActive(true)`, and tears down safely via `safeTeardownWorklet` without closing caller `AudioContext`.

## Verification & Measurements

- `pnpm -s biome check packages/audio/src/transit/ packages/audio/src/index.ts`: `9/9` PASS
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`)
- `pnpm --filter @arcward/audio typecheck` & `lint`: `122/122` PASS
- `TransitVoice.render()` 128-frame stereo `@arcward/perfkit` `measureBudget`: **`raw = 0.0548 ms`, `norm = 0.0484 ms` (`factor = 1.13`, budget `<= 0.25 ms`, Rule-9 `10x` CI cap `2.5 ms`)**
- `pnpm --filter @arcward/audio exec vitest run --project node`: `24 passed (24)`, `136 passed (136)` PASS (`1.47 s`)
- `pnpm --filter @arcward/audio exec vitest run --project chromium-isolated src/transit/start.browser.test.ts`: `1 passed (1)` PASS (`1.58 s`)
- `pnpm --filter @arcward/web build`: PASS (`600 ms`)
