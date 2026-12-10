# 2026-12-09 — Dawn & Dusk Mountain-Valley Radiation Fog Sea (`?flags=valley-inversion`)

- **Agent:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-valley-inversion`
- **Flag & Order:** `?flags=valley-inversion`, unused `PASS_ORDER.clouds + 68` (`378`, strictly after `subsun-glint` `377` and strictly before `PASS_ORDER.resolve` `800`).

## What was built

Six self-contained files strictly inside `packages/render/src/valley-inversion/**` (+ this log):

1. `packages/render/src/valley-inversion/placement.ts`:
   - Auto-discovered behind `VALLEY_INVERSION_FLAG = 'valley-inversion'` at unused `PASS_ORDER.clouds + 68` (`378`).
   - Wrap-safe `120 m` basin grid (`±8` cells = `960 m` radius, `low: 32` / `high: 64` max fog decks) with warm-frame `0`-probe per-cell cache (`ValleyInversionCellCache`), injectable `ValleyInversionHeightSampler` (defaulting to tile-precision `syntheticHeightRaw`), and zero per-frame allocations.
   - Enclosed inland valley detection (`18 m <= h <= 220 m`, surrounding ridge relief `maxNeighborH - h >= 40 m` with `>= 2` raised basin walls, strictly rejecting open oceans, flat coastal plains, and high alpine peaks), positioning each horizontal fog sea deck so surrounding mountain peaks & karst spires rise cleanly above the mist.
   - Strict O'Neill Option B glass window-strip exclusion (`isValleyInversionInOneillWindow`, even `6` & odd `3` bands, `1.5%` margin checked at BOTH cell center AND `±halfSpanS` span edges).
   - Strict `0`-draw / `0`-`writeBuffer` fast-skips (`inactive`, `vacuum <= 0.02`, `wrecked`, `arid` on `desert-dunes-v1` & `mesa-buttes-v1`, `high-sun > 0.34`, `deep-night < -0.06`, `high-altitude > 2400 m`, `no-basins`, `zero-viewport`, `uninitialized`).
2. `packages/render/src/valley-inversion/valley-inversion.wgsl`:
   - Single instanced draw (`draw(6, visible)`), `shader-f16` (`vif16`/`vivec3`/`vivec4`) + `f32` fallback, exact `cylinderCamRelPos(ds, du, fogZ, frame.cameraRing.z, frame.ring.x)`.
   - Algebraic drifting horizontal radiation fog strata + backlit golden-hour Henyey-Greenstein Mie forward scatter (`g = 0.56`, warm amber-gold toward low sun vs serene silver-blue twilight mist in shade; zero `pow()`, zero fragment derivatives, all `smoothstep(lo < hi)`), premultiplied alpha WCAG-calm HDR clamp (`<= 0.32`), and exact `0`-px `reducedMotion` freeze.
3. `packages/render/src/valley-inversion/pass.ts`:
   - Coalesces directly into any depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe `applySharedColorViewport(shared.encoder, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)`, `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, standalone `depthReadOnly: true` fallback, zero-alloc `lightAtInto` & prebuilt quality options, stale `#initToken` guard, and clean `destroy()`.
4. `packages/render/src/valley-inversion/pass.test.ts` & `pass.browser.test.ts`:
   - Full Node unit coverage (discovery at `378`, all skip gates incl. arid/midday/night/high-altitude, enclosed valley vs flat plain vs ocean discrimination, warm `0`-probe cache, wrap-safe `s = 0 / C` delta, O'Neill Option B window-strip exclusion for even `6` & odd `3` bands at center & span edge, `f16`/`f32`/`cylinderCamRelPos`/zero-`pow(` WGSL checks, HiFi-TAA `640×360` coalesced viewport + depthless fallback, `0` `writeBuffer` on skip, mid-init `destroy()`).
   - Real Apple Metal 3 Chromium WebGPU verification (`0` GPU validation errors, `usedF16 === true`, backlit golden-hour `R > B` vs shaded twilight `B > R`, warm `0`-probe cache hit, live katabatic drift vs exact `0`-px `reducedMotion` freeze across `+40 s`, arid / midday / night / vacuum / wrecked / high-altitude / O'Neill Option B window-strip `0`-draw & `0`-RGB skips vs Land Strip active, reversed-Z `depth = 0.5` exact `0`-px occlusion, and `isSoftwareWebGpuAdapter`-guarded `1080p high` GPU `timestamp-query` budget).

## Verification & Measurements

- `pnpm exec biome check packages/render/src/valley-inversion/`: 4 files checked, `0` issues.
- `pnpm --filter @arcward/render exec tsc -p tsconfig.json --noEmit`: `0` errors.
- `node tools/check/src/cli.ts`: **16/16 checks passed** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene`).
- `pnpm --filter @arcward/render exec vitest run --project node src/valley-inversion/ src/frame/passes.test.ts`: **6/6 tests passed**.
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/valley-inversion/pass.browser.test.ts` (real Apple Metal 3 Chromium WebGPU): **2/2 tests passed** (`89–198 ms`, `0` GPU validation errors, `f16=true`, `sw=false`).
  - `gpu.valley-inversion 1080p high (f16=true, sw=false, drawn=17, calls=1)`: **`p50 = 0.0859–0.0929 ms`** standalone (`< 0.10 ms` standalone / `< 0.05 ms` coalesced), **`p95 = 0.1037–0.1336 ms`**, `n = 6`.
