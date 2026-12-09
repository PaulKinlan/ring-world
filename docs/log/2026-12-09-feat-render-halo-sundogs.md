# 2026-12-09 — 22° Solar Ice Halo, Twin Prismatic Parhelia Sun Dogs & Upper Tangent Arc (`?flags=halo-sundogs`)

- **Agent:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-halo-sundogs`
- **Flag & Order:** `?flags=halo-sundogs`, unused `PASS_ORDER.clouds + 50` (`360`, strictly after `anticrepuscular-rays` `359` and strictly before `PASS_ORDER.resolve` `800`).

## What was built

Six self-contained files inside `packages/render/src/halo-sundogs/**` (+ this log):

1. `packages/render/src/halo-sundogs/model.ts`:
   - Exact left-handed Arcward camera basis matching `packages/render/src/frame/camera.ts` (`camRight = (-sin(yaw), cos(yaw), 0)`, `camUp = cross(camFwd, camRight) = (-sp * cy, -sp * sy, cp)`).
   - Strict `0`-draw fast-skip gates: `inactive`, `vacuum` (`atmosphere.density <= 0.02`), `wrecked`, `cylinder-enclosed` (O'Neill Option A `ends === 'caps' && bands <= 1` while Option B `bands >= 2` permits open glass-strip sky halos), `overcast >= 0.85`, `night` (`sunElev <= 0.01` or `sunVisible <= 0.08`), conservative frustum `away-from-sun`, `zero-viewport`, and `uninitialized`.
   - Elevation-dependent hexagonal crystal refraction (`parheliaAzRad = 22° + 0.14 * sunElev^2`, `parheliaGain` peaking at low-to-mid sun, `upperArcGain` peaking at `0.02..0.95 rad`), high-altitude & cool-star prominence, exact `animTimeS = 0` freeze under `reducedMotion`, and zero per-frame allocations (`112 B` uniform block).
2. `packages/render/src/halo-sundogs/halo-sundogs.wgsl`:
   - Tight `48`-segment projected angular halo-annulus mesh (`draw(288, 1)` — 1 draw call, `~3.0°`-wide ring flaring smoothly at `±parhelia` horizontal tails and 12-o'clock crown so `>90%` of screen pixels outside the halo band are never rasterized).
   - Composed with `shader-f16` (`enable f16; alias hsf16 = f16; alias hsvec3 = vec3<f16>;`) + `f32` fallback, additive HDR blending (`one + one`), strictly open-sky reversed-Z depth gate (`sceneDepth > 1e-6 -> discard`), zero `pow()`, zero fragment derivatives, strict `smoothstep(lo < hi)`, WCAG-calm HDR cap (`<= 0.35`), and exact `0`-byte `reducedMotion` freeze.
   - Renders prismatic `22°` circular halo (red inner edge -> gold -> pale-blue outer glow), twin vivid prismatic parhelia sun dogs with outer parhelic tails on the parhelic circle, and the 12-o'clock upper tangent arc.
3. `packages/render/src/halo-sundogs/pass.ts`:
   - Auto-discovered `HaloSundogsPass` using `createSharedColorPipelines` / `resolveSharedColorPipeline` to coalesce into both depthless AND `hasReadOnlyDepth` `ctx.sharedColorPass` (never sampling writable depth!) with HiFi-TAA-safe `applySharedColorViewport(shared.encoder, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)`, standalone fallback, zero-alloc `lightAtInto`, `setOvercast`, `setDebugOverride`, stale `#initToken` guard, and clean `destroy()`.
4. `packages/render/src/halo-sundogs/pass.test.ts` & `packages/render/src/halo-sundogs/pass.browser.test.ts`:
   - Full Node unit coverage (discovery, all skip gates, exact Arcward left-handed basis, elevation-widening parhelia, `f16`/`f32`/zero-`pow(` WGSL checks, HiFi-TAA `640×360` dynres viewport + depthless/readOnlyDepth coalescing, mid-init `destroy()`).
   - Real Apple Metal 3 Chromium WebGPU verification (`0` GPU validation errors, `usedF16 === true`, dark inner gap, twin symmetric prismatic sun dogs with warm red inner edge `R > B` vs cool blue-white outer edge, 12-o'clock upper tangent arc brighter than 6-o'clock halo, live cirrus shimmer vs exact `0`-byte `reducedMotion` freeze, Option A skip vs Option B render, reversed-Z `depth = 0.25` exact `0`-px occlusion, and `isSoftwareWebGpuAdapter`-guarded `1080p high` GPU `timestamp-query` budget).

## Verification & Measurements

- `pnpm exec biome check packages/render/src/halo-sundogs/`: 4 files checked, `0` issues.
- `pnpm --filter @arcward/render exec tsc -p tsconfig.json --noEmit`: `0` errors.
- `node tools/check/src/cli.ts`: **16/16 checks passed** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene`).
- `pnpm --filter @arcward/render exec vitest run --project node src/halo-sundogs/ src/frame/passes.test.ts`: **7/7 tests passed**.
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/halo-sundogs/pass.browser.test.ts` (real Apple Metal 3 Chromium WebGPU): **2/2 tests passed** (`208 ms`, `0` GPU validation errors, `f16=true`, `sw=false`).
  - `gpu.halo-sundogs 1080p high (f16=true, sw=false, calls=1)`: **`p50 = 0.0566–0.0647 ms`** standalone (`< 0.07 ms` real standalone budget; `< 0.04 ms` when coalesced into `sharedColorPass`), **`p95 = 0.4958 ms`**, `n = 6`.
