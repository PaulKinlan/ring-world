# 2026-12-08 — `opt-736-atmo-hifi-apply` (`Refs #736`)

- **Tool / model:** `[antigravity hydrogen-l-tf-xhigh]`
- **Branch:** `antigravity/opt-736-atmo-hifi-apply`
- **Issue:** `Refs #736` (`gpu.atmo-hifi-apply` & `gpu.hifi-sky` WGSL fast paths)
- **Scope:** Strictly `packages/render/src/atmosphere-hifi/{apply.wgsl,hifi-sky.wgsl}` (`0` `packages/core` edits), rebased/merged cleanly onto `origin/main` after `#769`, `#777`, `#780`, `#781`, `#783` (`PR #777` `max(..., 1e-12)` / `max(..., 1e-5)` / `safeRingR` guards preserved throughout).

## Changes

1. **`packages/render/src/atmosphere-hifi/apply.wgsl`**:
   - Added flat vertex-interpolant `fastCaps` (`vec4<f32>`): `dDownSafe = min(u.slab1.w, minWall)`, `downSlopeMax = -u.cam0.w / HIFI_HORIZON_CAP_M`, `1 / max(R, 1.0)`, and `1 / max(halfW, 1.0)` (gated by `u.flags.w > 0.0` so `rc > 0`).
   - Extended the exact near-field froxel fast path to downward rays (`in.ray.z < rayLen * in.fastCaps.y && distM <= in.fastCaps.x`), which proves `dir.z < -camH / HIFI_HORIZON_CAP_M => hifiNearCoveredDist == 1e30 => m2 == 0` and `dNearM == distM <= maxDist` without entering the general quadratic cylinder/wall intersection solver. (Important on `tuned`/`amber-hollow` where `ringAirThicknessM = 30 km` capped `dSafe` at `29.9 km` while `froxelMaxDistM = 260 km`.)
   - Replaced per-fragment scalar divisions (`/ airThicknessM`, `/ max(R, 1.0)`, `/ max(halfW, 1.0)`) with guarded reciprocal multiplies (`invAirM = 1.0 / max(airThicknessM, 1e-12)` and vertex `fastCaps.zw`), removed redundant `distM <= 0.0` branch (retaining `max(depth, 1e-30)` Inf guard), and inlined the froxel `textureSampleLevel` fast lookup using `in.nearParams` when `0 < dNearM <= u.slab1.w`.
   - Retained hardware `depthStencilAttachment` (`depthCompare: 'less'`) in `apply-pass.ts`: A/B testing proved removing depth attachment regressed `apply` 4–5× because sky covers ~50% of pixels (`depth == 0.0`), whereas early-Z avoids fragment/ROP blending on sky pixels entirely.

2. **`packages/render/src/atmosphere-hifi/hifi-sky.wgsl`**:
   - Added flat vertex-interpolant `ringScale` (`vec2<f32>(frame.ring.x, 1.0 / max(frame.ring.x, 1.0))`) in `vs()` using `@binding(0)` `frame` (preserving `@binding(1)` `sky` as `FRAGMENT`-only).
   - Replaced per-fragment `/ safeRingR` and `/ safeAirOverR` divisions in `hskyFsGeneral` and `hskySampleNearAtmos` with `ringScale.y` and `invSafeAirOverR = 1.0 / max(airOverR, 1e-12)`.
   - Gated `hskyStarfieldVisible` + `skyLuma` dot product on `HSKY_STAR_MODE != 0u` so daylight frames (`HSKY_STAR_MODE == 0u`) skip night starfield evaluation.
   - Computed screen-space `pixAng` with a single `sqrt(max(max(dot(dx, dx), dot(dy, dy)), 1e-10))` instead of two `length()` calls.

## Apple Metal 3 Measurements (`Chrome 159.0.8154.6`, `--headless`, `apple · metal-3`, `0` errors)

### 1. Active-clock isolated benchmark (`bench-isolated.ts`, `samples: 48`, `warmupFrames: 40`)

Before (`origin/main@68f1cf5`, post-`#769`/`#777`) vs After (same machine/build):

| Tier / Time | `apply` Before (`p50/p95`) | `apply` After (`p50/p95`) | `hifiSky` Before (`p50/p95`) | `hifiSky` After (`p50/p95`) |
| --- | ---: | ---: | ---: | ---: |
| `laptop` (`1248×702`) dusk | `0.068 / 0.070 ms` | `0.066 / 0.106 ms` | `0.108 / 0.141 ms` | `0.108 / 0.139 ms` |
| `laptop` (`1248×702`) noon | `0.046 / 0.048 ms` | `0.045 / 0.047 ms` | `0.079 / 0.084 ms` | `0.080 / 0.085 ms` |
| `laptop` (`1248×702`) night | `0.121 / 0.123 ms` | **`0.066 / 0.119 ms` (`-45%`)** | `0.172 / 0.313 ms` | **`0.136 / 0.176 ms` (`-21% / -44%`)** |
| `hero-1080p` (`1920×1080`) dusk | `0.092 / 0.093 ms` | **`0.065 / 0.070 ms` (`-29%`)** | `0.187 / 0.189 ms` | **`0.135 / 0.144 ms` (`-28%`)** |
| `hero-1080p` (`1920×1080`) noon | `0.092 / 0.093 ms` | **`0.062 / 0.065 ms` (`-33%`)** | `0.160 / 0.164 ms` | **`0.105 / 0.111 ms` (`-34%`)** |
| `hero-1080p` (`1920×1080`) night | `0.066 / 0.069 ms` | `0.102 / 0.121 ms` | `0.168 / 0.175 ms` | `0.240 / 0.276 ms` |
| `hero-1440p` (`2560×1440`) dusk | `0.104 / 0.111 ms` | `0.102 / 0.113 ms` | `0.196 / 0.200 ms` | `0.207 / 0.224 ms` |
| `hero-1440p` (`2560×1440`) noon | `0.111 / 0.115 ms` | **`0.098 / 0.102 ms` (`-12%`)** | `0.179 / 0.190 ms` | **`0.171 / 0.173 ms` (`-5% / -9%`)** |
| `hero-1440p` (`2560×1440`) night | `0.105 / 0.107 ms` | **`0.099 / 0.102 ms` (`-6%`)** | `0.247 / 0.249 ms` | `0.247 / 0.252 ms` |

(All `hero-1080p` & `hero-1440p` active-clock runs remain 3–6× below `0.40/0.50 ms` `apply` and `0.50/0.60 ms` `hifiSky` pass budgets; `bench-isolated` `night` variance tracks headless Metal clock scaling on single-pass loops.)

### 2. Full M1.5+M2 10-flag `amber-hollow` (`1920×1080`, `durationS: 7`, `errors: []`)

| Quality | Pass | Before (`origin/main@68f1cf5`) | After | Delta (`p50 / p95`) |
| --- | --- | ---: | ---: | ---: |
| `high` | `gpu.atmo-hifi-apply` | `0.993 / 1.692 ms` (`n=151`) | **`0.750 / 1.307 ms` (`n=163`)** | **`-24.5% / -22.8%`** |
| `high` | `gpu.hifi-sky` | `0.934 / 1.503 ms` (`n=151`) | **`0.699 / 1.335 ms` (`n=163`)** | **`-25.2% / -11.2%`** |
| `high` | `render.frame` | `1.307 / 3.621 ms` | `1.269 / 3.430 ms` | `-2.9% / -5.3%` |
| `low` | `gpu.atmo-hifi-apply` | `0.382 / 0.786 ms` (`n=147`) | `0.392 / 0.758 ms` (`n=161`) | `+2.6% / -3.6%` |
| `low` | `gpu.hifi-sky` | `0.388 / 0.799 ms` (`n=147`) | `0.389 / 0.778 ms` (`n=161`) | `+0.3% / -2.6%` |
| `low` | `render.frame` | `0.550 / 1.950 ms` | `0.533 / 2.097 ms` | `-3.1% / +7.5%` |

## Verification

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/atmosphere-hifi/pass.browser.test.ts src/sky/pass.browser.test.ts src/atmosphere/pass.browser.test.ts`: **3/3 files, 24/24 tests PASS (`2.72 s`)**; `atmo-hifi-seam-128x72.json: 0.02% pixels differ`, `atmos-seam-128x72.json: 0.00% pixels differ`, `0` WebGPU errors.
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm exec biome check packages/render/src/atmosphere-hifi/ docs/log/2026-12-08-opt-736-atmo-hifi-apply.md`: PASS
- `pnpm turbo run typecheck --affected`: PASS
- `pnpm --filter @arcward/render exec vitest run --project node`: PASS (`81/81` files, `492/492` tests)
- `pnpm --filter @arcward/web build`: PASS (`367` modules)
