# 2026-12-09 — `@arcward/audio` Runtime & AudioWorklet Guards (`Refs #1644`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/fix-audio-voices-runtime-guards`
- **Scope:** Runtime files across `packages/audio/src/{building,chimes,craft,echo-stones,fauna,footsteps,stings,survival,system-space,transit,weather}/` + new regression suite `packages/audio/src/voices-guards.test.ts` (`0` edits to `ambience/`, `soundscape/`, `worklet/`, `workbench.ts`, `index.ts`, `public.ts`, or existing `*.test.ts`).

## Fixes

1. **`render()` buffer & nullish-`params` guards across all 11 voice engines:**
   - Added `!(left instanceof Float32Array) || (right !== null && !(right instanceof Float32Array))` checks across `building`, `craft`, `echo-stones`, `fauna`, `footsteps`, `stings` (`outL`/`outR`), `survival` (now also accepting `right: Float32Array | null` cleanly in both `#renderWasm` and `#renderTs`), `system-space`, `transit`, and `weather` (`chimes` already had this guard).
   - Added nullish/non-object `params` silence guards in `survival/voice.ts` and `transit/voice.ts`.
   - Guarded `initialParams` in `building/voice.ts`, `survival/voice.ts`, and `fauna/voice.ts` (`mergeFaunaAudioParams(emptyFaunaAudioParams(), initialParams)` so partial/null `initialParams` never leave fields `undefined`).
2. **Param sanitizer nullish guards:**
   - Guarded `null`/`undefined`/non-object patches cleanly in `footsteps/types.ts`, `stings/types.ts`, `survival/types.ts`, `system-space/types.ts`, `transit/types.ts`, and `weather/types.ts`.
3. **Multi-channel `AudioWorkletProcessor.process()` safety (0 allocations):**
   - Guarded `for (let c = 2; c < out.length; c++)` across `building`, `chimes`, `craft`, `echo-stones`, `fauna`, `footsteps`, `survival`, `system-space`, `transit`, and `weather` worklets against missing channel arrays (`!ch`) or mismatched channel lengths (`ch.length !== left.length`).
4. **Resilient Chime WASM base64 decode (`packages/audio/src/chimes/wasm/index.ts`):**
   - Wrapped `globalThis.atob(b64)` in `try/catch` so throwing `atob` environments fall through cleanly to the pure-JS base64 decoder.

## Checks

Re-run cleanly after the final edit:

- `pnpm --filter @arcward/audio exec biome check .` — `Checked 195 files`, 0 errors
- `pnpm --filter @arcward/audio exec tsc --noEmit` — pass
- `pnpm --filter @arcward/audio exec vitest run --project node` — `41` files / `248` tests passed
- `node tools/check/src/cli.ts` — `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden`
