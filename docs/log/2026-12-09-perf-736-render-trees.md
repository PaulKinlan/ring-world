# Session log — `perf(render/trees)` (`Refs #736`)

- **Tool / Model:** Antigravity (`gemini-flash-next`)
- **Date:** 2026-12-09
- **Branch:** `antigravity/perf-736-render-trees` (`origin/main` `9856fa4f`)
- **Scope (`6` files strictly inside `packages/render/src/trees/` + this log):**
  - `packages/render/src/trees/cull.wgsl`
  - `packages/render/src/trees/pass.ts`
  - `packages/render/src/trees/shadow-caster.ts`
  - `packages/render/src/trees/shadow-cull.wgsl`
  - `packages/render/src/trees/pass.browser.test.ts`
  - `docs/log/2026-12-09-perf-736-render-trees.md`

## What changed

1. **64-lane compute visibility bitmasks (`cull.wgsl` & `pass.ts`, `shadow-cull.wgsl` & `shadow-caster.ts`):**
   - Appended a `MAX_CHUNKS * 2` `u32` chunk visibility bitmask (`CHUNK_MASK_OFFSET = 960u` in `trees/cull.wgsl`; `SHADOW_CHUNK_MASK_OFFSET = 768u` in `trees/shadow-cull.wgsl`) to the existing `@binding(6) counters` storage buffers (zero new bindings or layout changes).
   - `csCount` / `csShadowCount` accumulate surviving thread bits in workgroup-shared `wgLaneMasks` / `wgShadowLaneMasks` (clearing stale bits even on zero-`tileMask` early-out), skip global atomic flushes on empty chunks, and persist the chunk's 64-bit mask.
   - `csScatter` / `csShadowScatter` broadcast the chunk's 2-`u32` mask once per workgroup and return immediately for zero chunks or culled lanes before reading `packedPool` or re-evaluating frustum/cylinder/band transforms.
2. **Parallel `@workgroup_size(256)` shadow prefix scan (`shadow-cull.wgsl`):**
   - Replaced the single-threaded `@workgroup_size(1)` sequential `256`-iteration `csShadowPrefix` loop with a 256-thread parallel Hillis-Steele intra-cascade scan (`shadowPrefixScan[256]`) + cascade prefix reduction (`shadowCascadeTotals[4]`), preserving exact per-cascade `cascadeCaps`, global `maxVis`, and `indirectArgs` (`lod1` with `lod0` fallback) semantics while updating all `256` buckets in parallel.
3. **Concurrent GPU pipeline compilation & distant impostor wind taper (`pass.ts`):**
   - Concurrent `Promise.all` startup for `ImpostorAtlas.create(...)`, `TreeShadowCaster.create(...)`, and all `12` `TreePass` compute/render pipelines in `TreePass.init()` (preserving `initGen` teardown safety if destroyed or re-initialized mid-flight), removing the 3-stage pipeline waterfall on startup frames.
   - Smoothly faded impostor `windOffset` over `420..600 m` and skipped `windOffset` past `600 m` consistently in both `TREE_IMP_WIND_HOOKED` (`vs`) and `TREE_IMP_PREPASS_WGSL` (`vsPrepass`) where vertex displacement is sub-pixel.
4. **Targeted WebGPU regression tests (`pass.browser.test.ts`):**
   - Added parallel `csShadowPrefix` per-cascade/global clamping + `lod1`/`lod0` indirect args test.
   - Added `csCount` -> `csScatter` 64-lane visibility mask + stale zero-`tileMask` reset test.

## Apple Metal 3 measurements (`Chrome 159.0.8154.6`, `--headless`, `--enable-dawn-features=disable_timestamp_query_quantization`, `0` errors)

### `node tools/bench/gpu-checks/render-trees.ts --headless --no-shots --seconds=3..4` (`1920x1080`, `low`)

| Metric | Baseline (`origin/main@bfa92d0f`) | After (`origin/main@9856fa4f`) | Delta |
| --- | --- | --- | --- |
| `trees.html` frame rate | 55.8 fps | 63.9 fps | +14.5% |
| `trees.html` `gpu.trees` p50 / p95 / max | 1.011 / 1.775 / 2.013 ms | 0.727 / 1.414 / 1.614 ms | -28.1% p50 / -20.3% p95 |
| `wb-trees-only` `gpu.trees` p50 / p95 | 0.381 / 1.030 ms | 0.380 / 0.893 ms | -13.3% p95 |
| Live `great-forest-walk` `gpu.prepass` p50 / p95 | 0.875 / 1.340 ms | 0.644 / 0.946 ms | -26.4% p50 / -29.4% p95 |
| Live `great-forest-walk` `gpu.shadows` p50 / p95 / max | 1.104 / 1.791 / 2.165 ms | 0.139 / 0.586 / 0.993 ms | -87.4% p50 / -67.3% p95 |
| Live `great-forest-walk` `gpu.terrain` (coalesced) p50 / max | 1.704 / 12.354 ms | 1.444 / 2.913 ms | -15.3% p50 |

### High quality (`2560x1440` hero & `1920x1080`, `great-forest-walk` / `workbench/trees.html`)

| Scenario (`apple metal-3`) | Baseline | After | Delta |
| --- | --- | --- | --- |
| `wb-trees-only` `1440p high` (`176` vis tiles, `471` chunks) `gpu.trees` p50 / p95 | 0.646 / 0.915 ms | 0.654 / 1.534 ms | ~0.65 ms steady p50 |
| Live `no-render-hifi` `1440p high` `gpu.trees` p50 / p95 / max | 1.002 / 1.740 / 2.816 ms | 0.822 / 1.651 / 1.873 ms | -18.0% p50 / -33.5% max |
| Live `no-render-hifi` `1440p high` `firstFrame` | 572.8 ms | 392.0 ms | -31.6% |
| Live `default` `1440p high` `firstFrame` | 1,599.4 ms | 892.1 ms | -44.2% |
| Live `default` `1440p high` `gpu.shadows` p95 / max | 1.274 / 4.295 ms | 0.182 / 1.378 ms | -85.7% p95 / -67.9% max |
| Live `default` `1440p high` `gpu.terrain` (coalesced) p50 / p95 | 4.578 / 8.735 ms | 4.306 / 7.064 ms | -5.9% p50 / -19.1% p95 |
| Live `great-greenwood` `1080p high` `firstFrame` | 2,806.16 ms | 849.205 ms | -69.7% |

### Visual diff (`compareRgba`, `channelThreshold = 16`, budget `<= 2.50%`)

- `great-10m.png`: `0.4305%` (`8926 / 2073600 px`)
- `great-200m.png`: `0.3295%` (`6832 / 2073600 px`)
- `great-1km.png`: `0.6630%` (`13748 / 2073600 px`)
- `live-great-greenwood.png`: `0.8129%` (`16856 / 2073600 px`)

## Verification

- `pnpm --filter @arcward/render exec biome check src/trees` — PASS (`19` files, `0` issues)
- `pnpm --filter @arcward/render exec tsc --noEmit` — PASS
- `pnpm --filter @arcward/render exec vitest run --project node` — `119/119` files (`758/758` tests) PASS (`3.93 s`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/trees/pass.browser.test.ts` — `1/1` (`10/10` tests) PASS (`383 ms`, `2.15 s` total)
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm turbo run typecheck lint --affected` — PASS (`4/4` tasks)
- `pnpm --filter @arcward/web build` — PASS (`584 ms`)
- `node tools/bench/gpu-checks/render-trees.ts --headless --no-shots --seconds=4` — PASS (`0` errors)
