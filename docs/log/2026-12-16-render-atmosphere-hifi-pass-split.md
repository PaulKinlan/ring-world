# Task log: `#7064` — Modularize `packages/render/src/atmosphere-hifi/pass.ts` and graduate from `god-files-allowlist.json`

- **Issue:** `#7064` (`Refs #5374`)
- **Date:** 2026-12-16
- **Owner:** `[antigravity worker]`
- **Branch:** `antigravity/render-atmosphere-hifi-pass-split-7064`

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
- `env -u CI pnpm check --strict --browser=none` — running on committed Stage-1 PR head (`0` Chromium)

### Stage-2 (pending `[chromium-slot]`)

- Full exact-head `pnpm check` (`@arcward/render:test:browser`) and `@arcward/tool-bench test:browser` (`17/17` refs) — pending `[chromium-slot GRANTED]`
