# Log: fix(#1319) PR 2/2 — Calibrate HorizonSkirtPass ocean Fresnel sky reflection

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon]` (`contracts`)
- **Issue:** `Closes #1319` (PR 2/2 — `HorizonSkirtPass` WGSL; complements PR 1/2 #1408 on `TerrainPass`)
- **Branch:** `antigravity/fix-1319-horizon-skirt-ocean`

## What I did

1. **Calibrated `packages/render/src/horizon-skirt/skirt.wgsl` ocean grazing Fresnel sky reflection:**
   - Replaced the over-bright pale-cyan `skyBase = mix(tint * 0.65, tint * 1.45 + vec3(0.08, 0.10, 0.14), horizonLift)` lift with `skyZen = skirt.tint.xyz * 0.52` and `skyHor = mix(vec3(0.54, 0.64, 0.80), skirt.tint.xyz * 1.05, 0.50)` — calibrated to `skyNearAtmosphere` / `WaterPass` sky probe and `TerrainPass` (`#1408`) across both Earthlike and non-Earthlike sky tints without `> 1.0` pale-cyan blow-out.
   - Modulated `skyReflDay` with `sunTint = mix(vec3(1.0), frame.sunColor.rgb, 0.45)` so dusk, sunset, and warm stars tint the distant ocean horizon consistently with `WaterPass` and `TerrainPass`.
   - Blended `skyReflNight` -> `skyReflDay` via `smoothstep(0.0, 0.15, sunVis)` instead of unconditionally adding `0.16 * skyBase`, eliminating daytime cyan ocean glow during night and total eclipse (`sunVis == 0`).
   - Aligned Fresnel mix weight to `clamp(fresnel * 0.86, 0.0, 0.88)` (matching `TerrainPass`).
2. **Extended `packages/render/src/horizon-skirt/pass.browser.test.ts`:**
   - Added regression assertions verifying daytime grazing ocean stays calibrated (`max(r, g, b) < 0.85` while clearly reflecting sky above matte albedo) and night/eclipse (`sunVis == 0`) collapses cleanly to dark starlit ocean (`max(r, g, b) < 0.05`).

## Checks & measurements

- `node tools/check/src/cli.ts`: **PASS**
- `pnpm --filter @arcward/render typecheck`: **PASS**
- `pnpm --filter @arcward/render lint` (`biome check .`): **PASS** (`404` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/horizon-skirt/`: **2/2 files, 6/6 tests PASS** (`370 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/horizon-skirt/pass.browser.test.ts`: **1/1 file, 3/3 tests PASS** (`732 ms`, `encodeMs = 0.006`, `0` WebGPU validation errors)
