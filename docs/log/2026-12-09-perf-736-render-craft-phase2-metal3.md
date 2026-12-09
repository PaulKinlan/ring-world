# 2026-12-09 — `CraftPass` Phase 2 Real Apple Metal 3 Optimization (`Refs #736, #2280, #1115`)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-high`, agent `render-terrain`)
- **Branch:** `antigravity/perf-736-render-craft-phase2-metal3` (branched from `origin/main` at `444dfe79`)
- **Owned Scope:** `packages/render/src/craft/{pass.ts,craft.wgsl,craft.test.ts}` and this log (`0` edits to `particles.ts`, `wasm/`, `index.ts`, `public.ts`, `device/`, `packages/core`, `pnpm-lock.yaml`, or `.github/workflows`).

## Optimizations (`packages/render/src/craft/`)

1. **Asynchronous pipeline specialization (`pass.ts`, `craft.wgsl`):**
   - Added 9 WGSL pipeline overrides (`C_USE_SPEC: bool = false`, `C_TIER`, `C_HAS_ROLL`, `C_HAS_MACH`, `C_HAS_PULSE`, `C_HAS_WAKE`, `C_HAS_WASH`, `C_REDUCED_MOTION`, `C_TRAIL_KIND`) defaulting to `C_USE_SPEC = false` so `init()` still compiles only the exact 2 baseline pipelines (`craft.frame` and `craft.trails`) and sync-only devices continue working with zero extra pipelines.
   - `encode()` lazily dispatches `createRenderPipelineAsync` into fixed preallocated slot tables (`#frameSpecPipes[192]`, `#trailSpecPipes[32]`, `0` steady-state heap allocations), passing only the overrides referenced by each shader stage (`vsFrame`/`fsFrame`/`vsTrail`/`fsTrail`) and detecting whether all active trail instances are slipstream-only (`C_TRAIL_KIND = 1`), puff-only (`2`), or mixed (`0`).
   - Guarded async completions with `#initToken = this.#initGen` + device-identity check, swallowed async rejections safely without per-frame retry loops, and cleared all specialization caches in `destroy()`.
2. **Fragment & vertex early-outs / attribute packing (`craft.wgsl`):**
   - `TrailVOut.colorAlpha` marked `@interpolate(flat)` (constant per quad instance).
   - `suit` (`tierId == 1`): early `discard` on `boost <= 0.002 || cy >= 0.115 || abs(cx) <= 0.24` before `smoothstep`.
   - `flycycle` (`tierId == 2`): early `discard` at `uv.y >= 0.138` and calm-cruise outer bounds; moved `exp(-ax * ax * 95.0)`, `cowlMask`, `vaneMask`, and `visorBand` inside `ax < 0.445 + aa && mounted > 0.0`, plus sub-box `ax`/`cy` guards around `vaneMask`, `visorBand`, and `mistAlpha`.
   - `ship` (`tierId == 3`): early `discard` on the inner clear-glass margin (`clearX && uv.y >= safeBot && uv.y <= safeTop`), replaced eager `select(sin/cos, ...)` and `select(..., smoothstep, ...)` with explicit `if` branches (`shimmerWave`, `harmonic`, `wakeWave`, `panelGroove`, `strutRib`, `curl`), and deferred `bandCap`/`noseMask`/`pillarMask` inside `if (frameMask > 0.002)`.
   - `fsTrail`: moved `peak * longTaper <= 0.002` discard before `exp(-v2 * 11.0)`.
   - Note on `#5060` TBDR dependency check: `CraftPass` samples zero upstream depth or scene color textures and coalesces cleanly into `ctx.sharedColorPass` (`hasDepth: false`), so no `#5060` depth-stage barrier applies.

## Rejected Approaches (Measured on Apple Metal 3 & Parity Checked)

- **Conditional `shader-f16` on `fsTrail` / `shadeCraftMetal`:** Tested directly against `adapter.features.has('shader-f16')` (`hasF16 = true` on Metal 3). Caused `628` `gt1Lsb` (`maxAbs = 0.001953`) on `2560x1440_ship_atmo_boost` and `433` `gt1Lsb` on `ship_low_wash` due to HDR (`> 1.0`) color precision loss without beating `v2F32` (`0.3344 ms` vs `0.3345 ms` p50; `-5.68%` vs `-5.93%` `ship_calm_cruise`). Retained verified `f32`.
- **Tightened `vsFrame` `PERIMETER_RECTS` bounds:** Reduced fragment footprint by `-14%..-29%`, but Metal 3's interpolated `@location(0) uv` gradient shifted `smoothstep(-aa, aa, openDist)` at sharp 1 px bevel edges by `maxAbs = 0.0278` (`4,559` `gt1Lsb` on `ship_calm_cruise`). Preserving exact `PERIMETER_RECTS` delivered `0` `gt1Lsb` across all 6 scenes.
- **Pre-normalized `vsTrail` `dirPx` literal (`0.94037664, 0.34013623`):** Shifted rotated flycycle spray quad edges by `365` `gt1e4` (`maxAbs = 0.001221`); retained `normalize(vec2<f32>(side * 0.94, 0.34))`.

## Real Apple Metal 3 Measurements & Parity (`apple / metal-3`)

1. **Isolated `frameOnly` vs `trailsOnly` X-Ray (`ablate-craft-r7.mts`, `loadOp: 'load'`, `BATCH = 16`):**
   - `trailsOnly` is `0.0020..0.0056 ms` p10 (`2..6 us`), while `frameOnly` (`vsFrame` + `fsFrame`) accounts for `> 95%` of pass GPU cost (`0.05..0.13 ms` p10 / `0.13..0.34 ms` p50).
2. **Live `CraftPass` (`frameSwitched: true`, `trailSwitched: true`) vs `origin/main` ABBA (`ablate-craft-final.mts`, `n = 40`, `errors = []`, `selfCheck` noise `+0.47%` / `-0.43%`):**

| Scene | `origin/main` p10 / p50 (ms) | Branch p10 / p50 (ms) | `dP10` / `dP50` / `pairedMedPct` | `rgba16float` Parity (`gt1Lsb` / `maxAbs`) |
| --- | --- | --- | --- | --- |
| `2560x1440_ship_atmo_boost` | `0.1345` / `0.3452` | `0.1146` / `0.3388` | **`-14.80%` / `-1.85%` / `-2.20%`** | **`0` / `0.000244`** |
| `2560x1440_ship_low_wash` | `0.1129` / `0.2801` | `0.0894` / `0.2625` | **`-20.81%` / `-6.28%` / `-3.01%`** | **`0` / `0.000488`** |
| `2560x1440_ship_calm_cruise` | `0.0985` / `0.2502` | `0.0734` / `0.2281` | **`-25.48%` / `-8.83%` / `-5.57%`** | **`0` / `0.000244`** |
| `2560x1440_flycycle_water_boost` | `0.0541` / `0.1428` | `0.0492` / `0.1342` | **`-9.06%` / `-6.02%` / `-2.60%`** | **`0` / `0.000244`** |
| `2560x1440_flycycle_cruise` | `0.0515` / `0.1295` | `0.0391` / `0.1191` | **`-24.08%` / `-8.03%` / `-5.49%`** | **`0` / `0.000244`** |
| `1920x1080_ship_atmo_boost` | `0.0813` / `0.1778` | `0.0681` / `0.1958` | **`-16.24%`** / `+10.12%` / **`-2.78%`** | **`0` / `0.000488`** |

3. **Metal 3 Browser Test:** `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/craft/pass.browser.test.ts` — **1/1 file, 3/3 tests PASS (`679ms` test / `3.00s` total; `[craft #1104] worst-case 60-instance frame encode best=0.0800 ms normalised=0.0800 ms`)**.

## Verification (Post-Final-Edit)

Run after the final edit below: `biome check`, `@arcward/render tsc --noEmit`, `src/craft/` Node Vitest (`4/4`, `23/23`), `node tools/check/src/cli.ts`, and `pnpm --filter @arcward/web build`.
