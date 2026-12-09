# 2026-12-09 — Harden `@arcward/audio` lifecycle & 11 AudioWorkletProcessors

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Scope:** `packages/audio/src/lifecycle.ts`, `packages/audio/src/lifecycle.test.ts`, `packages/audio/src/worklets.test.ts`, `packages/audio/src/worklet/wind.ts`, and `packages/audio/src/{building,chimes,craft,echo-stones,fauna,footsteps,survival,system-space,transit,weather}/worklet.ts` (100% disjoint from open audio PRs `#2015`, `#2041`, `#2070`, `#2071`, `#2093`, `#2102`, `#2109`, `#2115`, `#2117`, and `#2419`).

## What changed

1. **`packages/audio/src/lifecycle.ts`**:
   - `nextUnderrunDelta()`: sanitize non-finite/negative `base` and `prevTotal` so corrupt host counters never produce `NaN` totals/deltas.
   - `safeTeardownWorklet()`: safely handle nullish `output`, missing or throwing `current.port`, read-only `port.onmessage` / `current.onprocessorerror`, and throwing `disconnect()`/`close()` so every cleanup step runs independently.
2. **11 AudioWorkletProcessors (`worklet/wind.ts`, `{building,chimes,craft,echo-stones,fauna,footsteps,survival,system-space,transit,weather}/worklet.ts`)**:
   - Guard `options?.processorOptions` and nullish/non-object `ev?.data` in `#onMessage()`.
   - Wrap `this.port.postMessage(...)` stats replies (and `weather/worklet.ts` `thunderArrive` posts inside `process()`) in `try/catch` so a closed port never crashes the audio render thread.
   - `chimes/worklet.ts`: catch undersized/malformed `paramsBuffer` in `chimeViews()` and fall back cleanly to `null` (`postMessage` path).
   - `worklet/wind.ts`: guard non-finite `m.heightM`/`m.speedMps` from shared view snapshots and clamp negative speeds before `windStrength()`.
   - `survival/worklet.ts`: fix mono-bus rendering (`out[1] === undefined`) where passing `right = left` clobbered `left[i]` with `outR` (silencing hard-left-panned cues), by rendering with temporary mono collapse and copying extra channels `c >= 2` from `left`.
3. **Tests (`lifecycle.test.ts`, `worklets.test.ts`)**:
   - Added Node regression suites verifying `nextUnderrunDelta`, `safeTeardownWorklet` failure isolation, all 11 registered AudioWorkletProcessors under nullish/malformed messages & closed-port throws, `arcward-chimes` undersized buffer fallback, `arcward-weather` closed-port `thunderArrive`, and `arcward-survival` mono-bus left-pan downmix.

## Checks run

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `tsc -p packages/audio/tsconfig.json --noEmit`: PASS.
- `biome check` across all 14 touched files: PASS (0 errors).
- Vitest `@arcward/audio` (`--project node` `src/lifecycle.test.ts src/worklets.test.ts`): 2/2 files, 6/6 tests PASS.
