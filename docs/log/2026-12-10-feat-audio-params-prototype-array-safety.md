# 2026-12-10 — Audio Parameter Sanitizers Prototype, Array & Infinity Safety (`packages/audio/src/{soundscape/params,ambience/params,footsteps/types,fauna/types,weather/types,stings/types}.ts`)

- **Agent:** `m2-audio` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/feat-audio-params-prototype-array-safety`
- **Scope (`8` files, `6 M` + `2 A`):**
  - `packages/audio/src/soundscape/params.ts`
  - `packages/audio/src/ambience/params.ts`
  - `packages/audio/src/footsteps/types.ts`
  - `packages/audio/src/fauna/types.ts`
  - `packages/audio/src/weather/types.ts`
  - `packages/audio/src/stings/types.ts`
  - `packages/audio/src/params-safety.test.ts` (new)
  - `docs/log/2026-12-10-feat-audio-params-prototype-array-safety.md` (new)

## Real Bugs Fixed & Hardening

1. **Prototype-pollution & array-input isolation across all 6 core audio param/types modules:**
   - Enforced `!Array.isArray(...)` + `Object.hasOwn` (`ownProp`) across `sanitizeSoundscapeParams`/`mergeSoundscapeParams`, `sanitizeAmbienceParams`/`mergeAmbienceParams`, `sanitizeFootstepParams`/`mergeFootstepParams`/`advanceFootstepCadence`, `sanitizeFaunaAudioParams`/`mergeFaunaAudioParams`/`computeFaunaActivityWeights`/`faunaParamsFromWorldState`, `sanitizeWeatherParams`/`mergeWeatherParams`, and `sanitizeStingParams`.
2. **Fauna `Infinity`/`NaN` activation & count bugs (`fauna/types.ts`):**
   - Fixed `isFaunaAudioActive` returning `true` when `airDensity === Infinity`, `heightM === NaN`, or `submerged === NaN` by requiring finiteness on every environmental gate and activity weight.
   - Fixed `faunaParamsFromWorldState` spiking `gliderActivity`/`herdProximity` to `1` when `gliderCount`/`grazerCount` is `+Infinity` via `clampFinite(..., 0, 1e6, 0)`.

## Verification

- `./node_modules/.bin/biome check` (`7` touched TS files): **7 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/audio --project node src/params-safety.test.ts src/soundscape/params.test.ts src/ambience/params.test.ts src/footsteps/footsteps.test.ts src/fauna/fauna.test.ts src/weather/weather.test.ts src/stings/stings.test.ts`: **7/7 files, 47/47 PASS (`1.09 s`)**
