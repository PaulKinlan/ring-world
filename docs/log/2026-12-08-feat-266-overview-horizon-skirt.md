# 2026-12-08 — Overview horizon skirt pass (`Closes #266`, PR 2 of 2)

- **Tool / model:** Antigravity (`auto`), worker `worldgen-terrain`
- **Issue:** `#266` (`Closes #266`, completing item 3 after PR 1 `PR #567` merged the 2-ring LRU overview cache and bounded 1× failed-band retry at `dd0bf59`).
- **Branch:** `antigravity/feat-266-overview-horizon-skirt` (branched off `origin/main` `f320c07`)
- **Flag:** `?flags=overview-skirt` (auto-discovered via `packages/render/src/frame/passes.ts` `../*/pass.ts`, keeping default flag-off rendering and `visual.test.ts` software baselines untouched and avoiding edits to `packages/render/src/terrain/**` while `#212` is active).

## Changes

- `packages/render/src/horizon-skirt/geometry.ts`: pure constants and float64-reduced uniform packing (`SKIRT_FLAG = 'overview-skirt'`, `SKIRT_PASS_ORDER = 210` right after `TerrainPass`, `SKIRT_ANGULAR_SEGS = 96`, `SKIRT_RADIAL_RINGS = 24`, `SKIRT_VERTEX_COUNT = 13,824` = `4,608` triangles, `SKIRT_UNIFORM_BYTES = 80`, `computeSkirtRange`, `packSkirtUniforms` reusing `ringFraction` from `../frame/view.ts` and keeping rim offsets exact near `±halfWidthM` via float64 subtraction before storing float32).
- `packages/render/src/horizon-skirt/skirt.wgsl`: bufferless procedural exponential polar skirt mesh (single `draw(13_824)` call, zero vertex/index buffer allocation) displaced by streamed `OverviewData` heights (clamping sea/lake pixels `waterMask > 0.5` to `>= waterLevelM`), biased vertically downward (`biasBaseM + r * biasSlope`, default `18 m + 0.008 * r`) so resident CDLOD tiles reject covered fragments via Early-Z, curved onto the inner ring cylinder using the same cancellation-free `sincSafe` projection as `packages/render/src/terrain/terrain.wgsl:422-443`, shaded with linear `overviewAlbedo`, 4-tap finite-difference relief normals, `frame.sunDir` / `frame.sunColor`, and atmosphere bounce tint — emitting un-hazed linear scene radiance matching `TerrainPass` so `AtmospherePass` applies aerial perspective once.
- `packages/render/src/horizon-skirt/pass.ts`: `OverviewSkirtPass implements RenderPass` (`depthCompare: 'greater'`, `depthWriteEnabled: true`, reversed Z), reusing `prepareOverviewBand`, `overviewMipCount`, and `buildAlbedoMipLevels` directly from `../sky/overview.ts`; tracks `#ringKey` and per-row readiness (`#rowReady` / `#uploadedRows`) so partial in-flight or mismatched-ring bands never flash black strips, resets cleanly in `setRing()`, emits zero GPU commands until all rows arrive, and tears down idempotently in `destroy()`.
- `packages/render/src/horizon-skirt/geometry.test.ts`: 2 Node unit tests covering radial span bounds across all 5 ring presets and float64 `camSNorm` wrap / near-rim precision on `presets.great`.
- `packages/render/src/horizon-skirt/pass.browser.test.ts`: 2 WebGPU tests verifying strict `?flags=overview-skirt` discovery gating, no draw before upload or on partial bands, curved horizon fill once all bands complete, strict occlusion by closer reversed-Z terrain depth (`0.5`), readiness reset on `setRing()`, warm encode CPU timing, and idempotent `destroy()`.
- `apps/web/src/integration/worldgen-link.ts` + `worldgen-link.test.ts`: generalised the single `sky` `OverviewTaker` slot to `overviewTakers: OverviewTaker[]` so both `SkyPass` and `OverviewSkirtPass` receive streamed, throttled inland-water-flushed, and 2-ring-cached `OverviewData` bands (+ multi-consumer regression test).

## Checks & measurements (Mac, Apple Metal 3, off-screen headless Chromium)

- `pnpm exec biome check` (`6` files) — PASS (`0` errors, `0` warnings).
- `pnpm --filter @arcward/render exec tsc --noEmit -p tsconfig.json` — PASS.
- `pnpm --filter @arcward/web exec tsc --noEmit -p tsconfig.json` — PASS.
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/render exec vitest run --project node src/horizon-skirt/` — PASS (`2/2`, `3 ms`).
- `pnpm --filter @arcward/web exec vitest run --project node src/integration/worldgen-link.test.ts` — PASS (`17/17`, `143 ms`).
- `pnpm --filter @arcward/web build` — PASS (`282 ms`, `worldgen-link-*.js` `9.39 kB`).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/horizon-skirt/pass.browser.test.ts` — PASS (`2/2`, `279 ms` / `1.77 s` total, `0` WebGPU validation errors, warm CPU `encodeMedianMs = 0.005 ms`).

## Notes / remaining GPU check

- Tagged `needs-gpu-check` strictly for dedicated active-clock GPU timestamp verification of the `<= 0.05 ms` draw target (`4,608` Early-Z-tested triangles behind resident terrain; CPU encode measured `0.005 ms` on Apple Metal 3).
- Remains safely behind `?flags=overview-skirt`; flipping it on by default should follow a dedicated `tools/bench/visual` baseline refresh once the distant displaced horizon silhouettes are reviewed alongside `SkyPass`.
