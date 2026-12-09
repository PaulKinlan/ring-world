# 2026-12-09 — Unified Multi-Voice AudioWorklet Mixer & Lock-Free SAB Parameter Ring-Buffer (`packages/audio/src/unified-worklet/`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
- **Branch:** `antigravity/feat-audio-unified-worklet`
- **Track:** Concept Sweep Lens 3 #5 (`#2823` / `#3049`)

## What changed

Built a consolidated, zero-allocation, real-time AudioWorklet mixer and lock-free `SharedArrayBuffer` transport inside `packages/audio/src/unified-worklet/`:

1. **Types & quality-tier voice budgets (`packages/audio/src/unified-worklet/types.ts`):**
   - `UNIFIED_WORKLET_PROCESSOR_NAME = 'arcward-unified-mixer'`, `UNIFIED_VOICE_BUDGETS = { low: 32, high: 64 }` per `docs/design/25-audio.md`, closed `UNIFIED_CUE_VOICE_KINDS` (`chime`, `echo`, `drip`, `footstep`, `cairn`, `sting`), and zero-allocation sanitizers (`sanitizeUnifiedMixerParams`, `sanitizeUnifiedVoiceTriggerInto`).
2. **Lock-free SAB seqlock + SPSC trigger ring-buffer (`packages/audio/src/unified-worklet/shared.ts`):**
   - Cache-line-aligned `UNIFIED_SHARED_BYTES = 1792` `SharedArrayBuffer` with ARM64 release-acquire seqlock (`Atomics.add` + `Atomics.or(..., 0)`, int32 wraparound skipping `0` so virgin `seq === 0` is distinct from contention) and separate-cache-line `64`-slot SPSC trigger ring-buffer (`pushUnifiedTrigger` / `drainUnifiedTriggers` / `readUnifiedDroppedTriggers`) delivering zero `postMessage` allocations on COOP/COEP hosts.
3. **Zero-allocation multi-bed & polyphonic cue DSP (`packages/audio/src/unified-worklet/voice.ts`):**
   - `UnifiedMixerDSP` mixes continuous wind + ring-seeded harmonic ambient pad + equal-power spatial water/surf beds alongside a pre-allocated SoA polyphonic voice pool (`32` low / `64` high) with deterministic `(priority, remainingEnergy, oldestAge)` voice stealing, click-free `8 ms` fast-release on `high -> low` tier downshift, vacuum silence (`airDensity === 0`), mono fold-down, sidechain ducking, denormal cleanup, and a C1 soft-knee limiter (`SOFT_KNEE = 0.72`, `PEAK_CEILING = 0.94`).
4. **AudioWorkletProcessor & host controller (`worklet.ts`, `start.ts`, `public.ts`):**
   - `UnifiedMixerProcessor` survives nullish options/messages, undersized buffers, closed-port stats, and 1/2/3+-channel outputs (registered & verified in `packages/audio/src/worklets.test.ts` across all 12 processors).
   - `startUnifiedAudioWorklet(ctx, destination, opts)` selects lock-free SAB transport automatically on COOP/COEP hosts, falls back cleanly to 1-per-microtask coalesced `params` + `triggerBatch` `postMessage` batching on non-COOP/COEP hosts, and emits `@arcward/obs` telemetry (`audio.unified.init`, `audio.unified.underrun` deltas from `ctx.playbackStats.fallbackFramesEvents`).
5. **Exports & tests (`packages/audio/src/{index,workbench.test,worklets.test}.ts`, `unified-worklet.test.ts`):**
   - Regenerated `packages/audio/src/index.ts` via `exports-cli.ts`, registered `'unified-worklet'` in `workbench.test.ts`'s `NON_ENGINE_DIRS`, added `unified-worklet/worklet.ts` to `worklets.test.ts` (`12/12` processors), and added full unit + SAB seqlock/SPSC + voice-stealing + fallback-coalescing + underrun-telemetry + Rule-9 CPU budget tests.

## Measurements & Checks

- `node tools/check/src/cli.ts`: PASS (14/14 checks incl. `exports`, `layers`, `perf-now`, `content-manifest`)
- `biome check` (`10` files): PASS (`0` errors, `0` warnings)
- `@arcward/audio tsc --noEmit`: PASS (`0` errors)
- `@arcward/audio` Node Vitest (`unified-worklet.test.ts`, `worklets.test.ts`, `workbench.test.ts`, `seqlock.test.ts`, `music.test.ts`, `bus.test.ts`): **6/6 files, 31/31 tests PASS (`2.99 s`)**
- Rule-9 CPU budget (`UnifiedMixerDSP.processBlock`, 128 frames at 48 kHz, 32 active voices + 3 continuous beds via `measureBudget`): **`0.0710 ms` normalised** (`0.0710 ms` raw, `factor = 1.00`) vs `0.50 ms` real budget (`7.0×` headroom; `2.67%` of a `2.67 ms` audio render quantum).
