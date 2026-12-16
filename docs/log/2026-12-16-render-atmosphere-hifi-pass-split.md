# Task log: `#7064` — Modularize `packages/render/src/atmosphere-hifi/pass.ts` and graduate from `god-files-allowlist.json`

- **Issue:** `#7064` (`Refs #5374`)
- **Date:** 2026-12-16
- **Owner:** `[antigravity worker]`
- **Branch:** `antigravity/render-atmosphere-hifi-pass-split-7064` (merged `origin/main@c8b5c312b`)

## Summary

Split `packages/render/src/atmosphere-hifi/pass.ts` (974 LOC) into a strictly acyclic four-module layout (`pass-shared.ts`, `pass-init.ts`, `pass-encode.ts`, `pass.ts`) preserving 100% export parity, GPU resource lifetimes, exact shader/uniform bindings, and zero added `performance.now()` calls, graduating the entry from `tools/check/src/ratchets/god-files-allowlist.json` (`-974` cap LOC).

## Module breakdown & LOC

| File | Role | LOC |
| --- | --- | --- |
| `packages/render/src/atmosphere-hifi/pass-shared.ts` | Shader builders, WGSL constants, WebGPU bitflag fallbacks, `AtmosphereHifiPrepareStats`, `safeDestroy`, CPU SkyLight diagnostic mirror | 138 |
| `packages/render/src/atmosphere-hifi/pass-init.ts` | Async GPU resource & pipeline creation (`initAtmosphereHifiResources` with f16->f32 fallback & cleanup) + `scheduleSkyLightReadback` | 355 |
| `packages/render/src/atmosphere-hifi/pass-encode.ts` | Zero-alloc frame validation, dirty uniform write check, and LUT/Sky-View/SkyLight/Froxel compute dispatches (`0` `performance.now()`) | 249 |
| `packages/render/src/atmosphere-hifi/pass.ts` | `AtmosphereHifiPass` lifecycle/state facade (`encode()` timing untouched at `4` calls), `flag`, `createAtmosphereHifiPass`, public re-exports | 565 |
| `packages/render/src/atmosphere-hifi/pass-barrel.test.ts` | Node parity & invariant locks (`<= 600` LOC, `<= 4` / `0` `performance.now()`, acyclic DAG, export/prototype parity, WGSL SHA-256 parity) | 118 |

## Invariants preserved

- **Public API parity:** All exports (`AtmosphereHifiPass`, `HIFI_FROXEL_SHADER_WGSL`, `HIFI_SKYLIGHT_SHADER_WGSL`, `buildHifiFroxelShaderWgsl`, `buildHifiSkyLightShaderWgsl`, `createAtmosphereHifiPass`, `default`, `flag`, `type AtmosphereHifiPrepareStats`) preserved unchanged from `packages/render/src/atmosphere-hifi/pass.ts`.
- **Timing & zero-alloc encode discipline:** Existing 4 `performance.now()` calls stay strictly inside `AtmosphereHifiPass.encode()`; `pass-shared.ts`, `pass-init.ts`, and `pass-encode.ts` contain `0` `performance.now()` calls and zero steady-state frame allocations.
- **Shader & GPU lifetime parity:** Bit-exact `f32`/`f16` froxel and skylight shader composition, async pipeline cancellation (`initToken`), rollback cleanup on init throw, and deferred texture retirement preserved identically.

## Verification

### Stage-1 (no Chromium)

- `pnpm exec biome check --write packages/render/src/atmosphere-hifi/pass*.ts tools/check/src/ratchets/god-files-allowlist.json` — passed (`Checked 7 files in 16ms`)
- `pnpm --filter @arcward/render exec tsc --noEmit` — passed
- `pnpm --filter @arcward/render exec vitest run --project node src/atmosphere-hifi/` — `9 passed (9)` (`50 passed (50)` in `778ms`)
- `env -u CI pnpm check --strict --browser=none` — `pnpm check passed on e11e8efa1 in 48 s` (`repo checks` `24/24` in `4.8 s`, `10/10` tasks in `42.8 s`, `@arcward/tool-check:test:node` `33/33` `242/242`, `@arcward/render:test:node` `350/350` `2,554/2,554`, `@arcward/web:test:node` `498/498` `2,975/2,975`, `0` Chromium)

### Stage-2 (with `[chromium-slot GRANTED]`, `origin/main@c8b5c312b`)

- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check` on code/test head `58c8976d6` — `pnpm check passed on 58c8976d6 in 102 s`:
  - `repo checks`: passed in `5.5 s`
  - `typecheck, lint, Node tests, and build (affected)`: passed in `45.6 s` (`@arcward/render:test:node` `351/351` `2,558/2,558`, `@arcward/tool-check:test:node` `33/33` `242/242`, `@arcward/web:test:node` `501/501` `2,985/2,985`, `bundle-budget: passed`)
  - `@arcward/render:test:browser`: `181 passed | 1 skipped (182)`, `566 passed | 1 skipped (567)` in `50.0 s` (`apple · metal-3`)
- `env -u CI pnpm --filter @arcward/tool-bench test:browser` on `58c8976d6` — `17 passed (17)` in `31.11s` (`7/7` `apple · metal-3` visual refs):
  - `ref-first-light`: `0.02%` changed (`14/57600` px, mean Δ=`0.18`, `126ms+2101ms`, `apple · metal-3`)
  - `ref-from-the-ridge`: `1.24%` changed (`717/57600` px, mean Δ=`0.67`, `149ms+2096ms`, `apple · metal-3`)
  - `ref-high-day`: `0.45%` changed (`257/57600` px, mean Δ=`3.30`, `140ms+12467ms`, `apple · metal-3`)
  - `ref-into-the-ground`: `0.03%` changed (`19/57600` px, mean Δ=`3.49`, `186ms+2118ms`, `apple · metal-3`)
  - `ref-into-the-star`: `0.17%` changed (`100/57600` px, mean Δ=`0.26`, `153ms+2129ms`, `apple · metal-3`)
  - `ref-long-dusk`: `0.04%` changed (`23/57600` px, mean Δ=`0.18`, `152ms+2093ms`, `apple · metal-3`)
  - `ref-under-the-plate`: `0.20%` changed (`117/57600` px, mean Δ=`0.87`, `179ms+3098ms`, `apple · metal-3`)
- Final exact-head `pnpm check` run after committing this log update (code/test tree identical to `58c8976d6`).
