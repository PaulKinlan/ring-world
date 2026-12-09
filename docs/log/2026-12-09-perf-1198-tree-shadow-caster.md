# 2026-12-09 — `perf(render/trees,shadows)`: bound `TreeShadowCaster` reach, LOD, and per-cascade budgets (`Closes #1198`)

**Tool / model:** Antigravity (`gemini-4-neon`, swarm builder `bank-lip`)  
**Issue:** `Closes #1198`

## Root cause

In dense forests at low dawn sun (`ref-first-light`, `ref-into-the-star`, `t = 0.268`), `TreeShadowCaster` (`#1067`) used terrain `CASTER_REACH_M = 1000 m` (sized for kilometre-tall mountain ridges), full `lod0` foliage on Cascade 0, no rank thinning on Cascades 1–2, active Cascade 3 (~1.2 km), and a `49,152`-instance shared cap — pushing `gpu.shadows` to **`4.80–5.13 ms` p50 / `5.93–5.98 ms` p95** on Apple Metal 3 (`1920×1080 high`, full 16-pass M1.5).

## Optimization (`packages/render/src/trees/{shadow-caster.ts,shadow-cull.wgsl,shadow-caster.test.ts}`)

1. **Elevation-scaled physical tree reach `treeShadowReachM(sunZ)`:** Replaces `1000 m` ridge reach with `clamp(36 / max(sunZ, 0.15), 64, 240) m` — `64 m` at noon and up to `240 m` at grazing dawn sun (4.2× tighter frustum).
2. **Active cascades capped to `MAX_TREE_SHADOW_CASCADES = 3` (Cascades 0–2):** Disables sub-texel Cascade 3 tree shadows (~250 m–1.2 km where `HeightfieldPart` ridge shadows dominate).
3. **Simplified `lod1` across all active shadow cascades (`vInfo.lods.w > 0u`, falling back to `lod0` when absent):** Cuts Cascade 0 shadow vertex count 3–4× while keeping PCF-filtered crown silhouettes crisp.
4. **Per-cascade rank thinning & instance ceilings (`ShadowCullConfig.limits` & `cascadeCaps`):**
   - `SHADOW_CASCADE_MAX_RANK = [1.0, 0.65, 0.25, 0.0]`
   - `SHADOW_CASCADE_MAX_INSTANCES = [1536, 2048, 2048, 0]` (`5,632` total vs `49,152` -> `180 KB` GPU buffer, down from `1.5 MB`).

## Real Apple Metal 3 Measurements (`1920×1080 high`, full 16-pass default-on M1.5, 5 s/scene)

| Scene | Metric | Before (`#1198`) | After (`#1198` fix) | Speedup |
| --- | --- | --- | --- | --- |
| `ref-first-light` | `gpu.shadows` p50 / p95 | `4.80 ms` / `5.98 ms` | **`1.11–1.21 ms` / `1.71–1.80 ms`** | **~4.0–4.3× faster (`-3.6 ms`)** |
| `ref-first-light` | Total GPU p50 | `9.08 ms` | **`~5.1 ms`** | **~44% faster (`< 12 ms` hero)** |
| `ref-into-the-star` | `gpu.shadows` p50 / p95 | `5.13 ms` / `5.93 ms` | **`1.08–1.10 ms` / `1.45 ms`** | **~4.7× faster (`-4.0 ms`)** |
| `ref-into-the-star` | Total GPU p50 | `9.92 ms` | **`~6.0 ms`** | **~40% faster (`< 12 ms` hero)** |

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `@arcward/render` `typecheck` & `lint` (`353` files, `0` issues): PASS
- `@arcward/render` Node (`src/trees/`): **6/6 files, 33/33 tests PASS**
- `@arcward/render` Chromium WebGPU (`src/trees/pass.browser.test.ts`): **1/1 file, 8/8 tests PASS** (`warm encode CPU max=0.095 ms`)
