# 2026-12-08 — Fix `#995` (`packages/render/src/atmosphere/`): non-finite guards, LUT NaN rebuild loop, and render-pass `try/finally`

**Tool / model:** `antigravity gemini-4-neon-xhigh` (`render-terrain`)  
**Issue:** `#995` (`bug, found, size-S`)  
**Branch:** `antigravity/fix-995-atmosphere-guards` (from `origin/main@737c7ff`)

## What was fixed

Strictly inside `packages/render/src/atmosphere/`:

1. **`packages/render/src/atmosphere/pass.ts` (`AtmospherePass`):**
   - Sanitized `verticalTau`, `tintRGB`, and `star.colorRGB` with `finiteNonNeg` in `#rebuildLutsIfNeeded` before comparing against `#lastLutKey` and writing `#lutUniformData`, preventing infinite per-frame LUT rebuilds (`NaN !== NaN`) and `NaN` LUT uniforms.
   - Validated finite positive `ring.radiusM`, `ring.widthM`, and `ring.circumferenceM` in `encode()`, sanitized `ctx.view.{ts0,s,u,h}`, `absS(ctx.view)`, `ctx.timeS`, `localLight.{skyLight,sunDirLocal}`, `tintRGB`, `star.colorRGB`, and `#fallbackLight`, and normalized `sunDir` via division instead of `invLen` multiplication.
   - Wrapped all 3 `beginRenderPass` blocks (`#lutPassDesc`, `#blendPassDesc`, `#passDesc`) in `try/finally { pass.end(); }`.
2. **`packages/render/src/atmosphere/lut.ts`:**
   - Guarded `computeAtmosWarmth` and `smoothstep` against non-finite inputs across `squares` and `orbital`.
   - Guarded `computeAtmosSunCos` against non-finite inputs across all three light schemes and normalized both vectors before taking their dot product to prevent `1e200` overflow (`Infinity - Infinity = NaN`).
   - Guarded `sampleAtmosLutsCpu`, `terrainAirPathAirmasses`, `terrainAirPathAirmassesF32`, and `evalTerrainAtmosphereCpu` against non-finite `airmass`/`verticalTau`/`skyLight`/`warmth`/`distM`/`dx`/`dy`/`dz`/`setup.*`/`timeS`, non-positive `radiusM`/`widthM`, and huge-vector `dx^2 + dz^2` overflow.

## Verification

- **TDD red (before fix):** `pnpm --filter @arcward/render exec vitest run --project node src/atmosphere/` — `2 failed | 11 passed` (`computeAtmosWarmth('squares', NaN, 0)` returned `NaN`; `nanColorRing` triggered `3` LUT rebuilds instead of `1`).
- **After fix (Node + static checks):**
  - `pnpm --filter @arcward/render exec vitest run --project node src/atmosphere/`: **`2/2` files, `13/13` tests PASS (`210 ms`)**
  - `pnpm --filter @arcward/render exec vitest run --project node`: **`91/91` files, `565/565` tests PASS (`2.99 s`)**
  - `pnpm lint`: **`0` errors (`1366` files checked)**
  - `node tools/check/src/cli.ts`: **PASS**
  - `pnpm turbo run typecheck --affected`: **`2/2` PASS (`@arcward/render`, `@arcward/web`)**
  - `pnpm --filter @arcward/web build`: **PASS (`377 ms`)**
- **WebGPU browser test (Apple M4 Pro Metal 3, headless Chromium `chromium-isolated`):**
  - `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/atmosphere/pass.browser.test.ts`: **`1/1` file, `7/7` tests PASS (`1.58 s`, `0.00%` golden diff)**
