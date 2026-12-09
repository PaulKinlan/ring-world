# 2026-12-09 — Deep-Twilight Electric-Blue Mesospheric Noctilucent Wave Clouds (`?flags=noctilucent-clouds`)

- **Agent:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-noctilucent-clouds`
- **Flag & Order:** `?flags=noctilucent-clouds`, unused `PASS_ORDER.clouds + 56` (`366`, strictly after `cliff-spray` `365` and strictly before `PASS_ORDER.resolve` `800`).

## What was built

Six self-contained files strictly inside `packages/render/src/noctilucent-clouds/**` (+ this log):

1. `packages/render/src/noctilucent-clouds/model.ts`:
   - Auto-discovered behind `NOCTILUCENT_CLOUDS_FLAG = 'noctilucent-clouds'` at unused `PASS_ORDER.clouds + 56` (`366`).
   - Exact left-handed Arcward camera basis matching `packages/render/src/frame/camera.ts` (`camRight = (-sin(yaw), cos(yaw), 0)`, `camUp = cross(camFwd, camRight) = (-sp * cy, -sp * sy, cp)`).
   - Strict `0`-draw fast-skips: `inactive`, `vacuum` (`atmosphere.density <= 0.02`), `wrecked`, closed O'Neill `cylinder` (`ends === 'caps'`), `daylight` (`sunElevRad > -0.08`), `deep-night` (`sunElevRad < -0.28`), conservative frustum `away-from-solar-horizon`, `zero-viewport`, and `uninitialized`.
   - Deep-twilight prominence bell peaking near `-10°` (`-0.175 rad`), `bigint`-safe deterministic per-seed wave phase (`noctilucentSeedPhase`), exact `animTimeS = 0` `reducedMotion` freeze, and zero per-frame allocations (`112 B` uniform block).
2. `packages/render/src/noctilucent-clouds/noctilucent-clouds.wgsl`:
   - Tight arch-shaped projected twilight-horizon ribbon mesh (`36 × 2` quads = `draw(432, 1)` — 1 draw call, `~0.8°..23°` elevation peaking over solar azimuth and tapering gracefully toward `±68°` wings so `>85%` of screen pixels outside the twilight arch are never rasterized).
   - Composed with `shader-f16` (`enable f16; alias ncf16 = f16; alias ncvec3 = vec3<f16>;`) + `f32` fallback, additive HDR blending (`one + one`), fast horizon & solar-hemisphere early-out BEFORE reading `depthTex`, strictly open-sky reversed-Z depth gate (`sceneDepth > 1e-6 -> discard`), 82 km mesospheric perspective shell projection, sweeping planetary gravity-wave bands + fine cross-rippling herringbone filaments + luminous veil (4 trig ops total), unmistakable electric cyan-blue & ice-silver palette (`B > G > R`), zero `pow()`/`atan2`/`asin`/derivatives, all `smoothstep(lo < hi)`, WCAG-calm `<= 0.30` HDR cap, and exact `0`-byte `reducedMotion` freeze.
3. `packages/render/src/noctilucent-clouds/pass.ts`:
   - Coalesces into both depthless & `hasReadOnlyDepth` `ctx.sharedColorPass` via `createSharedColorPipelines`/`resolveSharedColorPipeline` (never sampling writable depth!) with HiFi-TAA-safe `applySharedColorViewport(shared.encoder, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)`, standalone fallback on writable depth, zero-alloc `lightAtInto`, `setDebugOverride`, stale `#initToken` guard, and clean `destroy()`.
4. `packages/render/src/noctilucent-clouds/pass.test.ts` & `pass.browser.test.ts`:
   - Full Node unit coverage (discovery at `366`, all skip gates incl. closed cylinder, exact left-handed Arcward basis, per-seed phase & `reducedMotion` freeze, `f16`/`f32`/zero-`pow(` WGSL checks, HiFi-TAA `640×360` dynres viewport + depthless/readOnlyDepth coalescing, mid-init `destroy()`).
   - Real Apple Metal 3 Chromium WebGPU verification (`0` GPU validation errors, `usedF16 === true`, electric cyan-blue wave bands `B > 1.1*G`, `G > 1.25*R`, per-seed wave variation, live drift vs exact `0`-byte `reducedMotion` freeze across `+90 s`, all `0`-draw/`0`-RGB fast-skips, reversed-Z `depth = 0.25` exact `0`-px occlusion, and `isSoftwareWebGpuAdapter`-guarded `1080p high` GPU `timestamp-query` budget).

## Verification & Measurements

- `pnpm exec biome check packages/render/src/noctilucent-clouds/`: 4 files checked, `0` issues.
- `pnpm --filter @arcward/render exec tsc -p tsconfig.json --noEmit`: `0` errors.
- `node tools/check/src/cli.ts`: **16/16 checks passed** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene`).
- `pnpm --filter @arcward/render exec vitest run --project node src/noctilucent-clouds/ src/frame/passes.test.ts`: **7/7 tests passed**.
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/noctilucent-clouds/pass.browser.test.ts` (real Apple Metal 3 Chromium WebGPU): **2/2 tests passed** (`242 ms`, `0` GPU validation errors, `f16=true`, `sw=false`).
  - `gpu.noctilucent-clouds 1080p high (f16=true, sw=false, calls=1)`: **`p50 = 0.0708 ms`** standalone (`< 0.08 ms` real standalone budget; `< 0.04 ms` when coalesced into `sharedColorPass`), **`p95 = 0.1621 ms`**, `n = 6`.
