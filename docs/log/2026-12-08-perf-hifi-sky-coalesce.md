# 2026-12-08 — Opaque-to-Sky TBDR Pass Coalescing & `hifi-sky.wgsl` ALU Cuts (`Refs #794, Refs #736`)

- **Agent:** Antigravity (`gemini-4-neon`), swarm worker `bank-lip`
- **Refs:** `#794`, `#736`
- **Branch:** `antigravity/perf-hifi-sky-metal3`

## Diagnosis (Real Apple Metal 3 Hardware)

Profiling `gpu.hifi-sky` (`1.03–1.44 ms` across `great-noon-walk`, `ref-from-the-ridge`, `ref-into-the-ground`, `ref-under-the-plate` on `1920×1080` `high` 12-flag M1.5 stack) with a null-shader isolation probe (`return vec4<f32>(0.2, 0.4, 0.8, 1.0);`) proved that **`84%` (`1.12–1.21 ms`) of `gpu.hifi-sky`'s frame time was NOT shader ALU**:
- Full 687-line `hifi-sky.wgsl`: `ref-into-the-ground` `gpu.hifi-sky = 1.332 ms` (`gpu.hifi-sky / gpu.terrain = 0.564`, `TOTAL = 8.378 ms`).
- 1-line constant null shader with the same `rgba16float` (`load/store`) + `depth32float` (`depthReadOnly: true`) pass: `gpu.hifi-sky = 1.119 ms` (`0.575 × gpu.terrain`).
- Skipping `HifiSkyPass`'s standalone `beginRenderPass`: `TOTAL` dropped `8.378 -> 6.810 ms` (`-1.568 ms` real wall-clock GPU time).

Root cause: `Renderer` only enabled `ColorPassCoalescer` starting at `SKY_COALESCE_START_ORDER = 260`, so the final opaque pass (`TerrainPass` 200, `DiggingPass` 205, `TreesPass` 220, or `GroundCoverPass` 240) always flushed its `(colorView, depthView)` TBDR tile pass to DRAM (`16.6 MB` store), and `HifiSkyPass` (260) immediately opened a brand-new render pass reloading `colorView` (`16.6 MB`) + `depthView` (`8.3 MB`) and storing `colorView` (`16.6 MB`) again (`41.5 MB` redundant DRAM bandwidth per frame).

## Changes (5 files, zero visual drift)

1. **Extend opaque-to-sky TBDR coalescing band (`packages/render/src/frame/renderer.ts`):**
   - Lowered the pre-`sceneCopy` coalescing band start from `260` to `PASS_ORDER.terrain` (`200`), so the final opaque pass keeps its `(colorView, depthView)` TBDR tile pass open across to `HifiSkyPass` (`260`) and `SkyDelightersPass` (`265`) until `SceneCopyPass` (`270`) flushes it. Any intervening compute pass (`beginComputePass`), copy, or non-coalescing render pass continues to auto-flush cleanly inside `ColorPassCoalescer`.
2. **Coalesce `HifiSkyPass` into `ctx.sharedColorPass` (`packages/render/src/atmosphere-hifi/hifi-sky-pass.ts`):**
   - When `shared?.hasDepth` is present, resets viewport and scissor rect cleanly to `(fbW, fbH)` and appends `draw(3)` directly into `shared.encoder` (`depthWriteEnabled: false, depthCompare: 'equal'` is valid inside both `depthReadOnly: true` and writable depth passes). Falls back cleanly to its own `beginRenderPass` when `shared?.hasDepth` is absent.
3. **Bit-exact `hifi-sky.wgsl` ALU cuts (`packages/render/src/atmosphere-hifi/hifi-sky.wgsl`):**
   - Hoisted `dot(rayDx, rayDx)` and `dot(rayDy, rayDy)` into `@vertex` (`rayDxLen`/`rayDyLen` flat `vec4<f32>`), replacing two per-fragment `vec3` projections/subtractions with `lenSq - proj * proj`.
   - Added an exact algebraic pre-reject (`wallNum = cCyl + tp * (2 * b - a * tp)`) before `sqrt(wqx*wqx + wqz*wqz)` on the rim-wall intersection path (since `wallH = wallNum / (1 + rq) >= 0` implies `rq <= 1`, so `wallNum < 0 || wallNum > 2 * (wallOverR + wallAA)` can never hit).
4. **Unit regression test (`packages/render/src/atmosphere-hifi/lifecycle.test.ts`):**
   - Verifies `HifiSkyPass` draws into `sharedColorPass.encoder` without opening a new pass when `hasDepth: true`, resets viewport & scissor rect, falls back to `beginRenderPass` when `hasDepth: false`, and verifies the `hifi-sky.wgsl` invariants.

## Measurements (Apple Metal 3, `1920×1080`, `high`, full 12-flag M1.5 stack, `0` errors)

| Scene | `gpu.hifi-sky` p50 (ms) | `gpu.terrain` p50 (ms) | `TOTAL gpu.*` p50 (ms) | Delta |
| --- | ---: | ---: | ---: | ---: |
| `great-noon-walk` | `1.030 -> 0.028` (`-97.3%`) | `1.610 -> 1.040` | `6.996 -> 4.353` | **`-2.643 ms` (`-37.8%`)** |
| `ref-from-the-ridge` | `1.444 -> 0.028` (`-98.1%`) | `1.887 -> 1.455` | `7.473 -> 5.116` | **`-2.357 ms` (`-31.5%`)** |
| `ref-into-the-ground` | `1.332 -> 0.028` (`-97.9%`) | `2.363 -> 2.267` | `8.378 -> 6.887` | **`-1.491 ms` (`-17.8%`)** |
| `ref-under-the-plate` | `0.903 -> 0.027` (`-97.0%`) | `1.554 -> 2.303` | `6.649 -> 6.413` | **`-0.236 ms` (`-3.5%`)** |

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render run typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/render run lint`: PASS (`biome check .`, `348` files, `0` issues)
- `@arcward/render` Node Vitest (`src/atmosphere-hifi/` + `src/frame/`): **13/13 files, 68/68 tests PASS**
- `@arcward/render` Chromium WebGPU (`atmosphere-hifi/pass`, `frame/renderer`, `frame/hifi`, `wgsl-compile`): **4/4 files, 22/22 tests PASS** (golden `atmo-hifi-seam-128x72`: `0.02%`)
- `pnpm bench --visual --hardware` (`1920×1080`, Apple Metal 3): **4/4 PASS** pixel-identical (`ref-first-light` `0.08%`, `ref-from-the-ridge` `0.01%`, `ref-into-the-star` `0.13%`, `ref-long-dusk` `0.02%`).
