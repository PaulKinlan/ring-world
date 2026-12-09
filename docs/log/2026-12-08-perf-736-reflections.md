# 2026-12-08 — `gpu.reflections` optimization (`#736`)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-xhigh`)
- **Branch:** `antigravity/perf-736-reflections`
- **Task / Issue:** `docs/tasks/render-reflections.md` (#736 GPU performance)
- **Owns:** `packages/render/src/reflections/**`

## Summary of optimizations

1. **Single-pass `1/4` Hi-Z + Hi-Z gating (`hiz.wgsl`, `ssr.ts`):** Replaced the 2-pass `csHiZInit` (`1/2`) + `csHiZDown` (`1/4`) pyramid with a single-pass `csHiZQuarter` (`4x4` max directly into `1/4 x 1/4` `hizTex`), and gated `csHiZQuarter` off cleanly for interactive temporally-resolved SSR (`#runHiZ = !opts.probeOnly && !temporalWanted`) while preserving Hi-Z for static 32-step mirror traces (`temporalAlpha == 0`).
2. **Tile classification + compact indirect dispatch (`SSR_CLASSIFY_WGSL`, `ssr.ts`, `ssr.wgsl`):**
   - Added Pass-1 `csClassifyTiles` over `16x16` reflection (`8x8` wet) tiles using `textureGather(3, waterSurface, nearestSampler, ...)` on `1:1` interior quads plus 2-bit water history and 1-bit wet history in `tileStateBuf` to compact active tiles, `allWater` flags (bit `31`), and wet-to-dry transition clear tiles into `#indirectBuf`.
   - Pass-2 dispatches `csHiZQuarter`, `csClearWaterTiles`, `csWaterSsr[Quarter|Checker]`, `csClearResolveTiles`, `csResolve[Quarter]`, `csClearWetTiles`, and `csWetOpaqueSsr` via `dispatchWorkgroupsIndirect` (`0` workgroups on dry scenes).
3. **Quarter-resolution & SIMD32 checkerboard SSR tracing + shared-cache resolve (`ssr.wgsl`, `ssr.ts`):**
   - `csWaterSsrQuarter` traces `1` temporally staggered `(frameIndex & 3)` ray per `2x2` reflection quad with shoreline wet-texel fallback (`>= 640px`), and `csWaterSsrChecker` packs `32` checkerboard rays into `@workgroup_size(8, 4, 1)` (`>= 1920px` hero) for full 32-wide Metal SIMD utilization.
   - Clamped interactive `traceSsr` to `waterMaxSteps = 6` (`5` when `roughness > 0.15`), `waterBinSteps = 2`, vectorized reversed-Z `REVERSED_Z_NEAR_M` divisions, eliminated `dsFull`/`s0`/`hizSize` live registers inside the loop, and replaced global `atomicLoad(&wetFlag)` contention with workgroup-shared `wgWetFound`.
   - Added `csResolveQuarter` (`1` WG per `16x16` tile) using a `10x10` `workgroup` cache for `curTex` (`5x` fewer global loads), `1` `motionTex` fetch per `2x2` quad (`4x` fewer motion reads), `allWater` shoreline mask bypass, and `+`-cross neighbor fill for skipped checkerboard parity.
4. **Instanced tile-only `wetComposite` (`OPAQUE_COMPOSITE_WGSL`, `ssr.ts`):** Bound `wetTiles` as an instanced vertex buffer and dispatched `drawIndirect(#indirectBuf, 96)` (`6` verts x active `wetTileCount` with `discard` on empty texels), avoiding full-screen `3.69M`-fragment blending over dry sky/water/terrain while keeping `vsFull` + `draw(3)` compatibility for minimal test mocks.
5. **Merged `origin/main` (`#889` OOM lifecycle):** Preserved `#ensureTargets` allocate-before-retire/destroy guarantees and `SsrEngine` constructor allocation order before `reflections.wetFlag.staging` with full `try/catch` cleanup of indirect/tile buffers.

## Apple Metal 3 measurements (macOS arm64, Chrome `159.0.8154.6`)

### 12-flag full-engine (`bench12-refl.mjs`: `render-hifi,atmo-hifi,taa,render-shadows,render-ambient,render-reflections,render-clouds,render-post,render-water,micro-life,sky-delighters,digging`)

| Tier & Scene | Baseline `ceabaea` (p50 / p95 ms) | Optimized (p50 / p95 ms) | Delta | Budget |
| --- | ---: | ---: | ---: | --- |
| `hero 2560x1440` `ref-high-day` | `0.684 / 0.884` | **`0.240 / 0.475`** | **`-65%` / `-46%`** | `<= 0.50 / 0.80 ms` |
| `hero 2560x1440` `ref-first-light` | `0.687 / 0.956` | **`0.224 / 0.411`** | **`-67%` / `-57%`** | `<= 0.50 / 0.80 ms` |
| `laptop 1920x1080` `ref-high-day` | `0.167 / 0.229` | **`0.122 / 0.298`** | **`-27%`** | `<= 0.20 ms` |
| `laptop 1920x1080` `ref-first-light` | `0.146 / 0.241` | **`0.115 / 0.221`** | **`-21%`** | `<= 0.20 ms` |

### Isolated `2560x1440` compute & `workbench/reflections.html` kernel breakdown

- Isolated `1.dry_full` (`2560x1440`): `0.592 ->` **`0.1034 ms p50 / 0.2986 ms p95`** (`-83%` p50).
- Isolated `2.halfWater_full` (`2560x1440`): `1.043 ->` **`0.4158 ms p50`** (`-60%`).
- `workbench` `hero-wet` `wetComposite`: `3.7614 ms` (Pass-1 `draw(3)`) `->` **`0.1128 - 0.2377 ms`** (`drawIndirect(wetTiles)`, `-94%..-97%`).
- Standalone `workbench/reflections.html` (`render-reflections.ts` under low-duty idle GPU P-state): `laptop 0.355 / 0.433 ms`, `hero 1.163 / 1.331 ms`, `hero wet-shore 1.126 / 1.382 ms`, `probe rebuilds delta: 0`, `errors: none`; visually inspected all 7 screenshots (`ref-first-light-{off,on,probe,split}`, `into-the-star-on`, `flat-mirror-on`, `wet-shore-on`).

## Checks

- `pnpm --filter @arcward/render exec vitest run --project node` (`89/89` files, `542/542` tests PASS, `2.81 s`)
- `pnpm --filter @arcward/render exec vitest run src/reflections/pass.browser.test.ts` (`1/1` file, `4/4` tests PASS on Metal 3, `1.17 s`)
- `pnpm bench --flash-check ref-high-day ref-first-light --headless --duration 2` (PASS: `0` flashes, `0.0%` peak area)
- `node tools/check/src/cli.ts` (PASS: layers, imports, determinism, task files, wgsl)
- `TURBO_SCM_BASE=origin/main pnpm turbo run typecheck lint --affected` (`4/4` PASS, `783 ms`)
- `pnpm biome check packages/render/src/reflections/` (`0` issues)
- `pnpm --filter @arcward/web build` (PASS, `401` modules, `333 ms`)
