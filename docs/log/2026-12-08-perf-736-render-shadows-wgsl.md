# 2026-12-08 — `perf-736-render-shadows-wgsl` (`Refs #736`)

- **Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Branch:** `antigravity/perf-736-render-shadows-wgsl`
- **Issue:** `Refs #736` (`packages/render/src/shadows/*.wgsl`, 100% disjoint from all active PRs)

## Audit Summary (`#742` + `shadows/**`)

- **`#742` (`f6e0453`, `AmbientResources @group(2)/@group(3)` wiring across `terrain`, `trees`, `groundcover`):** audited clean (`AmbientResources.acquire(device)` acquires before releasing prior ref on re-init, `release()` called on `destroy()`, `@group(2)`/`@group(3)` bound consistently in both lit and prepass pipelines). Minor note: `AmbientResources.setPacked(view, NaN)` is currently unguarded against non-finite `gtaoStrength` (deferred to `ambient/` owner to stay disjoint from active `#736` `ambient` work).
- **`packages/render/src/shadows/*.wgsl`:** identified 3 strictly bit-faithful WGSL optimizations across `shadow-sample.wgsl` (shared by all lit passes: terrain, trees, groundcover, water), `contact.wgsl` (hero full-res contact shadows), and `heightfield-march.wgsl` (heightfield self-shadow march):

## Changes (`packages/render/src/shadows/*.wgsl`)

1. **`shadow-sample.wgsl`:**
   - Checked heightfield level coverage (`edge = max(abs(d.x), abs(d.y)) < SHADOW_HF_USABLE`) **before** calling `textureSampleLevel(shadowHf, ...)` inside `shadowHeightfieldAt()`, eliminating up to 6 wasted `rgba16float` texture fetches per distant lit fragment.
   - Added squared-distance early exit (`dot(worldPos, worldPos) >= maxEnd * maxEnd`) before `sqrt()` and the cascade loop in `shadowCascadesAt()`, skipping cascade math for pixels beyond the last cascade.
   - Replaced `1.0 / length(r0)` with `inverseSqrt(max(dot(r0, r0), 1e-18))` in `shadowCascadeOne()`.
2. **`contact.wgsl`:**
   - Moved `frame.sunDir.z <= 0.0 || frame.sunDir.w <= 0.0` early exit ahead of all texture loads in `csContact()`.
   - Added `linearDepthFromReversedZ(depth) >= CONTACT_FADE_END_M` early exit right after `textureLoad(depthTex, ...)` — skipping `normalRoughnessTex` load, octahedral decode + `normalize`, `contactIgn`, 4×4 `unprojectReversedZ`, and `length(pos)` for all pixels beyond 45 m (guaranteed identical since `length(pos) >= linearDepth`).
   - Projected `clipStart` and `clipDelta` once before the 12-step raymarch loop (`clip = clipStart + clipDelta * tFrac`), cutting 12 full 4×4 matrix multiplies per pixel down to 2.
   - Added reversed-Z `if (rayRevZ >= sceneDepth) { continue; }` guard before calling `linearDepthFromReversedZ` twice inside the loop.
3. **`heightfield-march.wgsl`:**
   - Pre-stepped `ownAt` directly in texel space (`vec2<f32>(cell) + dir * 0.75`, incrementing `ownAt += dir` per step) inside `marchVisibility()`, avoiding 192 per-texel divisions by `texelM` across the 96-step march while preserving exact parity with `heightfield-math.ts`.

## Real Apple Metal 3 Measurements

Measured via `node tools/bench/gpu-checks/render-shadows.ts --headless --no-shots --seconds=2` (`Chrome 159.0.8154.6`, `apple · metal-3`, `0` console/WebGPU errors):

| Tier & Mode | Metric | Before (`origin/main`) `p50 / p95` | After `p50 / p95` | Status |
| --- | --- | ---: | ---: | --- |
| `laptop (1920×1080)` walk | `gpu.shadows` | `0.471 / 1.973 ms` | **`0.206 / 0.211 ms`** | **OVER → PASS** (`<= 0.60 ms`) |
| `laptop (1920×1080)` star sweep | `gpu.shadows` | `0.442 / 1.448 ms` | **`0.449 / 0.517 ms`** | **OVER → PASS** (`<= 0.60 ms`) |
| `laptop (1920×1080)` walk | `gpu.shadow-lit` | `1.259 / 2.194 ms` | **`1.062 / 1.073 ms`** | **`-15.6%` p50 / `-51.1%` p95** |
| `hero (2560×1440)` star sweep | `gpu.shadows` | `1.583 / 1.848 ms` | **`1.569 / 1.667 ms`** | **`-9.8%` p95** |
| `hero (2560×1440)` walk | `gpu.shadow-lit` | `1.975 / 2.048 ms` | **`1.966 / 1.966 ms`** | TBDR floor (`gpu.tonemap = 1.965 ms`) |

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render run typecheck` & `lint`: PASS (`318` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/shadows/`: PASS (`6/6` files, `57/57` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/shadows/`: PASS (`5/5` files, `20/20` WebGPU tests on `apple metal-3`; `heightfield` `248/248` texels within `0.013` of CPU mirror, `shadowAt` exact map match, `contact` hero occlusion + laptop disable verified)
