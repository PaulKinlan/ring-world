# 2026-12-09 — `#1284` `atmosphere-hifi` compute pass coalescing & deferred texture retirement

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Issue:** Closes `#1284` (`found`, `size-S`)
- **Branch:** `antigravity/perf-1284-atmo-hifi-coalesce`

## What changed

- `packages/render/src/atmosphere-hifi/retire.ts`:
  - Added zero-allocation 2-slot `DeferredTextureRetirer` helper (`retire`, `flushFrame`, `drain`), keeping replaced `GPUTexture` objects alive across at least one full command-buffer submission before `.destroy()` and draining immediately on `destroy()` / `init()`.
- `packages/render/src/atmosphere-hifi/pass.ts`:
  - Pre-allocated `readonly #computePassDesc: GPUComputePassDescriptor = { label: 'atmo-hifi compute' }` to eliminate per-frame descriptor object allocations at 60 Hz.
  - Coalesced up to 4 compute passes per rebuild frame (`static luts` + `skyview` + `skylight` + `froxel`) into a single `ctx.encoder.beginComputePass(this.#computePassDesc)` wrapped in `try/finally`, copying `skyLightStaging` immediately after `cp.end()` when needed.
  - Replaced synchronous `#froxelTex?.destroy()` in `#ensureFroxelTexture` with 2-frame deferred `DeferredTextureRetirer` flushed at the start of `encode(ctx)` and drained on `destroy()`.
- `packages/render/src/atmosphere-hifi/hifi-sky-pass.ts`:
  - Replaced synchronous `#albedoTex?.destroy()` / `#heightsTex?.destroy()` in `#uploadOverviewData` with 2-frame deferred `DeferredTextureRetirer` flushed at the start of `encode(ctx)` and drained on `destroy()`.
- `packages/render/src/atmosphere-hifi/lifecycle.test.ts`:
  - Added TDD test covering 1-pass compute coalescing across full LUT+SkyView+SkyLight+Froxel rebuilds (from 4 passes down to 1), descriptor pointer identity reuse across rebuild frames, 2-frame deferred `#froxelTex` retirement on `high <-> low` toggles, 2-frame deferred `#albedoTex`/`#heightsTex` retirement on overview dimension resize, and immediate reclamation on `destroy()`.

## Checks

- `pnpm exec biome check packages/render/src/atmosphere-hifi/` -> 0 errors, 0 warnings
- `pnpm --filter @arcward/render run typecheck` -> PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/atmosphere-hifi/` -> 4/4 files (21/21 tests) PASS
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/atmosphere-hifi/pass.browser.test.ts` -> **1/1 (8/8 tests) PASS (`2.27 s`)** (`0.02%` pixel diff vs `atmo-hifi-seam-128x72.json`, `0.500 ms` frame CPU, `0` WebGPU validation errors).
- `node tools/check/src/cli.ts`, `pnpm turbo run typecheck lint --affected`, `pnpm --filter @arcward/web build` -> PASS
