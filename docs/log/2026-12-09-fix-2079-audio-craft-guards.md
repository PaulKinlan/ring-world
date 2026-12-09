# Session Log — 2026-12-09 — Fix #2079: `@arcward/audio` Craft Audio Guards (`Refs #331`)

- **Agent / Model:** `m2-craft` (`antigravity gemini-4-neon`)
- **Issue:** `#2079` (`Refs #331`)
- **Branch:** `antigravity/fix-2079-audio-craft-guards`
- **Scope:** Strictly `packages/audio/src/craft/{types.ts,voice.ts,player.ts,craft.test.ts}` + this session log.

## Summary of Changes
1. **`packages/audio/src/craft/player.ts`**:
   - Coalesced pre-boot `pending` `'params'` messages via `pendingParamsIndex` and skipped superseded `'params'` messages when draining `pending` after `new AudioWorkletNode(..., { processorOptions: { initialParams: { ...current } } })`, preventing stale pre-boot tier/boost state from overwriting the newly initialized processor.
   - Wrapped `createCtxFn()` in `try/catch` inside `tryCreateContext()`.
   - Wrapped `output.gain.value = masterVolume` fallback in `try/catch` inside `setVolume()`.
   - Wrapped `resumable.resume()` and `closable.close()` in `Promise.resolve(...)` to handle non-thenable mocks/hosts cleanly.
2. **`packages/audio/src/craft/voice.ts`**:
   - Guarded `softLimit(raw)` against non-finite `raw` (`Infinity / Infinity = NaN`).
   - Guarded `render()` against nullish `left`.
   - Symmetrically mixed `0.5 * (engRawL + engRawR)` when `mono` or `right === null` so mono Flycycle/Ship engines balance port and starboard rotors cleanly.
3. **`packages/audio/src/craft/types.ts`**:
   - Guarded `computeCraftSlipstreamFactor()` via `!isCraftTier(tier) || tier === 'none' -> 0` so unknown tiers never fall through to suit-dash scaling.
   - Guarded `isCraftAudioActive()`, `sanitizeCraftAudioParams()`, `mergeCraftAudioParams()`, and `craftAudioParamsFromTelemetry()` against nullish inputs.
4. **`packages/audio/src/craft/craft.test.ts`**:
   - Added regression test `#2079` covering pre-boot stale `pending` replay prevention, throwing `createContext` / readonly `gain.value` / non-thenable `resume`/`close`, unknown tier slipstream, and nullish inputs.

## Verification & Measurements
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/audio run typecheck`: PASS
- `biome check packages/audio/src/craft`: PASS (`7` files, `0` issues)
- `pnpm --filter @arcward/audio exec vitest run --project node src/craft/craft.test.ts`: ALL tests PASS.
