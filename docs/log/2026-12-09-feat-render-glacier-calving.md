# 2026-12-09 — Tidewater Glacier Ice-Cliff Calving Mist & Brash-Ice Plumes (`?flags=glacier-calving`)

- **Agent:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-glacier-calving`
- **Flag & Order:** `?flags=glacier-calving`, unused `PASS_ORDER.clouds + 63` (`373`, strictly after `ocean-dolphins` `372` and strictly before `PASS_ORDER.resolve` `800`).

## What was built

Six self-contained files strictly inside `packages/render/src/glacier-calving/**` (+ this log):

1. `packages/render/src/glacier-calving/placement.ts`:
   - Auto-discovered behind `GLACIER_CALVING_FLAG = 'glacier-calving'` at unused `PASS_ORDER.clouds + 63` (`373`).
   - Generator-aware biome gating (`glacierCalvingBiomeMode`): `'glacial-rich'` on `glacial-icecap-v1` & `alpine-fjord-v1`, `'selective'` on other cold/temperate worlds, and strict `0`-draw `'non-glacial'` skip on `desert-dunes-v1`, `coral-atoll-v1`, `mesa-buttes-v1`, and `volcanic-caldera-v1`.
   - Wrap-safe `36 m` coastal ice-cliff grid (`±12` cells = `432 m` radius, `low: 48` / `high: 96` max plumes) with warm-frame `0`-probe per-cell cache (`GlacierCalvingCellCache`), injectable `GlacierCalvingHeightSampler` (defaulting to tile-precision `syntheticHeightRaw`), and zero per-frame allocations.
   - Steep tidewater ice-cliff detection (`-4.0 m <= h <= +16.0 m`, `slope >= 0.35`, adjacent cold fjord sea `minNeighborH <= +1.5 m`, rejecting gentle beaches, dry inland cliffs, and open sea) + outward seaward cliff normal (`-grad / slope`).
   - Strict O'Neill Option B glass window-strip exclusion (`isGlacierCalvingInOneillWindow`, even `6` & odd `3` bands, `1.5%` margin checked at both cell center & jittered anchor).
   - Strict `0`-draw / `0`-`writeBuffer` fast-skips (`inactive`, `vacuum <= 0.02`, `wrecked`, `non-glacial`, `high-altitude > 1400 m`, `no-glaciers`, `zero-viewport`, `uninitialized`).
2. `packages/render/src/glacier-calving/glacier-calving.wgsl`:
   - Single instanced draw (`draw(6, visible)`), `shader-f16` (`gcf16`/`gcvec3`/`gcvec4`) + `f32` fallback, exact `cylinderCamRelPos(ds, du, worldZ, frame.cameraRing.z, frame.ring.x)`, left-handed camera-facing horizontal billboard axis perpendicular to camera ray.
   - Algebraic rolling glacier-blue calving mist puffs, gentle cyclic calving-surge envelope (`0.06..0.11 Hz`), sparkling brash-ice spray flecks near the fjord waterline, and Henyey-Greenstein backlit frost Mie scatter (`g = 0.54`, zero `pow()`, zero fragment derivatives, all `smoothstep(lo < hi)`), premultiplied alpha with WCAG-calm HDR clamp (`<= 0.36`), and exact `0`-px `reducedMotion` freeze.
3. `packages/render/src/glacier-calving/pass.ts`:
   - Coalesces directly into any depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe `applySharedColorViewport(shared.encoder, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)`, `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, standalone `depthReadOnly: true` fallback, zero-alloc `lightAtInto` & prebuilt quality options, stale `#initToken` guard, and clean `destroy()`.
4. `packages/render/src/glacier-calving/pass.test.ts` & `pass.browser.test.ts`:
   - Full Node unit coverage (discovery at `373`, generator-aware gating, steep tidewater cliff vs gentle beach vs dry inland cliff discrimination, warm `0`-probe cache, wrap-safe `s = 0 / C` delta, O'Neill Option B window-strip exclusion for even `6` & odd `3` bands, `f16`/`f32`/`cylinderCamRelPos`/zero-`pow(` WGSL checks, HiFi-TAA `640×360` coalesced viewport + depthless fallback, `0` `writeBuffer` on skip, mid-init `destroy()`).
   - Real Apple Metal 3 Chromium WebGPU verification (`0` GPU validation errors, `usedF16 === true`, glacier-blue/frost mist `B > R`, warm `0`-probe cache hit, live billowing surge vs exact `0`-px `reducedMotion` freeze across `+12 s`, `non-glacial` desert / vacuum / wrecked / high-altitude / O'Neill Option B window-strip `0`-draw & `0`-RGB skips vs Land Strip active, reversed-Z `depth = 0.5` exact `0`-px occlusion, and `isSoftwareWebGpuAdapter`-guarded `1080p high` GPU `timestamp-query` budget).

## Verification & Measurements

- `pnpm exec biome check packages/render/src/glacier-calving/`: 4 files checked, `0` issues.
- `pnpm --filter @arcward/render exec tsc -p tsconfig.json --noEmit`: `0` errors.
- `node tools/check/src/cli.ts`: **16/16 checks passed** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene`).
- `pnpm --filter @arcward/render exec vitest run --project node src/glacier-calving/ src/frame/passes.test.ts`: **6/6 tests passed**.
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/glacier-calving/pass.browser.test.ts` (real Apple Metal 3 Chromium WebGPU): **2/2 tests passed** (`181 ms`, `0` GPU validation errors, `f16=true`, `sw=false`).
  - `gpu.glacier-calving 1080p high (f16=true, sw=false, drawn=15, calls=1)`: **`p50 = 0.0270 ms`** (`< 0.05 ms` real hardware budget!), **`p95 = 0.0424 ms`**, `n = 6`.
