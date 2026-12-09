# 2026-12-09 — Sunlit Salar & Desert Inferior Heat-Mirage Sky-Reflection Pools (`?flags=salt-mirage`)

- **Agent:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-salt-mirage`
- **Flag & Order:** `?flags=salt-mirage`, unused `PASS_ORDER.clouds + 71` (`381`, strictly after `parhelic-circle` `380` and strictly before `PASS_ORDER.resolve` `800`).

## What was built

Six self-contained files strictly inside `packages/render/src/salt-mirage/**` (+ this log):

1. `packages/render/src/salt-mirage/placement.ts`:
   - Auto-discovered behind `SALT_MIRAGE_FLAG = 'salt-mirage'` at unused `PASS_ORDER.clouds + 71` (`381`).
   - Generator-aware biome gating (`saltMirageBiomeMode`): `'mirage-rich'` on `salt-flats-v1`, `desert-dunes-v1`, `mesa-buttes-v1`; `'selective'` on dry flats elsewhere; strict `0`-draw `'non-arid'` skip on `glacial-icecap-v1`, `alpine-fjord-v1`, `coral-atoll-v1`, `braided-delta-v1`, and `cloud-forest-v1`.
   - Wrap-safe concentric-outward `90 m` flat-basin shell grid (`±8` shells = `720 m` radius, `low: 32` / `high: 64` max pools, surrounding the explorer symmetrically in 360°) with warm-frame `0`-probe cell cache AND `0`-probe AGL cache (`SaltMirageCellCache`), injectable `SaltMirageHeightSampler` (defaulting to tile-precision `syntheticHeightRaw`), and zero per-frame allocations.
   - Flat dry basin detection (`h >= 0.2 m`, `slope <= 0.14`, all neighbors `>= 0.1 m`, rejecting open ocean & steep hills/cliffs) placing pools `0.4..2.5 m` above the salt/sand floor across the authentic receding mirage zone (`55..680 m`, smoothly evaporating `< 45 m`).
   - Strict O'Neill Option B glass window-strip exclusion (`isSaltMirageInOneillWindow`, even `6` & odd `3` bands, `1.5%` margin checked at BOTH cell center AND `±halfSpanS` span edges).
   - Strict `0`-draw / `0`-`writeBuffer` fast-skips (`inactive`, `vacuum <= 0.02`, `wrecked`, `non-arid`, `low-sun` `sunElevRad < 0.20 || sunVisible <= 0.12`, `high-altitude > 160 m AGL`, `no-flats`, `zero-viewport`, `uninitialized`).
2. `packages/render/src/salt-mirage/salt-mirage.wgsl`:
   - Single instanced draw (`draw(6, visible)`), `shader-f16` (`smf16`/`smvec3`/`smvec4`) + `f32` fallback, exact `cylinderCamRelPos(ds, du, mirageZ, frame.cameraRing.z, frame.ring.x)`.
   - Authentic receding inferior mirage envelope (`smoothstep(45, 95, distM) * (1 - smoothstep(520, 680, distM))`) + grazing-angle refraction boost + algebraic convective heat-haze shimmer waves (zero `pow()`, zero fragment derivatives, all `smoothstep(lo < hi)`), silvery-azure inferior sky-reflection palette (`B > G > R`), premultiplied alpha WCAG-calm HDR clamp (`<= 0.30`), and exact `0`-px `reducedMotion` freeze.
3. `packages/render/src/salt-mirage/pass.ts`:
   - Coalesces directly into any depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe `applySharedColorViewport(shared.encoder, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)`, `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, standalone `depthReadOnly: true` fallback, zero-alloc `lightAtInto` & prebuilt quality options, stale `#initToken` guard, and clean `destroy()`.
4. `packages/render/src/salt-mirage/pass.test.ts` & `pass.browser.test.ts`:
   - Full Node unit coverage (discovery at `381`, generator-aware gating, flat dry salar vs steep hills vs ocean discrimination, warm `0`-probe cell & AGL cache, wrap-safe `s = 0 / C` delta, O'Neill Option B window-strip exclusion for even `6` & odd `3` bands at center & span edge, `f16`/`f32`/`cylinderCamRelPos`/zero-`pow(` WGSL checks, HiFi-TAA `640×360` coalesced viewport + depthless fallback, `0` `writeBuffer` on skip, mid-init `destroy()`).
   - Real Apple Metal 3 Chromium WebGPU verification (`0` GPU validation errors, `usedF16 === true`, silvery-azure sky-reflection pools `B > G > R`, warm `0`-probe cache hit, live convective shimmer vs exact `0`-px `reducedMotion` freeze across `+4 s`, non-arid / low-sun / high-AGL / vacuum / wrecked / O'Neill Option B window-strip `0`-draw & `0`-RGB skips vs Land Strip active, reversed-Z `depth = 0.5` exact `0`-px occlusion, and `isSoftwareWebGpuAdapter`-guarded `1080p high` GPU `timestamp-query` budget).

## Verification & Measurements

- `pnpm exec biome check packages/render/src/salt-mirage/`: 4 files checked, `0` issues.
- `pnpm --filter @arcward/render exec tsc -p tsconfig.json --noEmit`: `0` errors.
- `node tools/check/src/cli.ts`: **16/16 checks passed** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene`).
- `pnpm --filter @arcward/render exec vitest run --project node src/salt-mirage/ src/frame/passes.test.ts`: **6/6 tests passed**.
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/salt-mirage/pass.browser.test.ts` (real Apple Metal 3 Chromium WebGPU): **2/2 tests passed** (`187 ms`, `0` GPU validation errors, `f16=true`, `sw=false`).
  - `gpu.salt-mirage 1080p high (f16=true, sw=false, drawn=64, calls=1)`: **`p50 = 0.0270 ms`**, **`p95 = 0.0488 ms`**, `n = 6` (nearly 2× under `< 0.05 ms` real hardware budget!).
