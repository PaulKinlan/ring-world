# 2026-12-09 — Atmosphere-HiFi Phase 4 Metal 3 Optimization (`HifiSkyPass` Star-Glare Fast Path)

- **Agent:** `[antigravity gemini-flash-next]`
- **Refs:** `#736`, `#2280`
- **Branch:** `antigravity/perf-736-render-atmosphere-hifi-phase4-metal3`

## Scope & Change Summary

Profiled `packages/render/src/atmosphere-hifi/` (`HifiSkyPass`, `AtmosphereHifiApplyPass`) on Apple Metal 3 via serialized clock-locked interleaved ABBA micro-benchmarks (`warmup = 24`, `reps = 4`, `batch = 6`, `rounds = 6..8`, `0 ms` sleep between draws) and `rgba16float` compute-shader pixel parity across `great` (`1440p`/`1080p`) and `orbital` (`noon`/`dusk`/`night` `1440p`) sky presets.

### Landed Improvement (`HifiSkyPass`)

1. **`packages/render/src/atmosphere-hifi/hifi-sky.wgsl` (`hskyEvalStar`):**
   - **Conservative far-star angular cutoff (`kind == 0u`):** The original check `if (cosStar <= 0.98 && effAlpha <= 0.004)` missed the default `great` preset's stellar angular radius (`0.0047 rad > 0.004`), forcing every sky pixel down the `else` branch with corona/disc `exp()` checks and eager `select(hskyFastAcos(cosStar), acos(cosStar), cosStar > 0.99)`. Replaced with a conservative quadratic cosine bound `farTheta = min(effAlpha * 48.0, HSKY_PI); farCos = 1.0 - 0.5 * farTheta * farTheta;` (using $1 - \theta^2 / 2 \le \cos\theta$ on $[0, \pi]$) and `cosStar <= min(0.985, farCos)`, plus an early `return HskyStarEval(col, vec3<f32>(0.0));` when `localSunVisible <= 0.0 && eclipseAmt <= 0.0 && cosStar <= farCos`.
   - **Lazy `acos()` branching (`kind == 0u` and `kind == 1u`):** Replaced unconditional `select(hskyFastAcos(cosStar), acos(cosStar), cosStar > 0.99)` with `if (cosStar > 0.99) { ang = acos(cosStar); } else { ang = hskyFastAcos(cosStar); }` so `acos()` does not evaluate on wide-sky fragments (`cosStar <= 0.99`), keeping `f32` accuracy and zero `f16`-only syntax (`f32` fallback path preserves full parity and speedup).
2. **`packages/render/src/atmosphere-hifi/guards.test.ts`:**
   - Added unit regression assertions locking in `farTheta = min(effAlpha * 48.0, HSKY_PI)`, `if (cosStar <= min(0.985, farCos))`, and absence of `select(hskyFastAcos(`.

### Pareto-Optimal / Reverted Ablations (Kept Untouched in Repo)

Measured candidates below the `5%` threshold or showing TBDR/precision regressions were discarded with zero repo edits:
- **`AtmosphereHifiApplyPass` (`apply.wgsl`):**
  - `A_discard_sky` (`discard;` when `depth <= 0.0` or `dNearM <= 0 && m2 <= 0`): regressed `+80.74%` (`0.2512 -> 0.4540 ms`, `4x` `great_noon_1440p`) and `+72.34%` (`0.2827 -> 0.4873 ms`, `4x` `great_far_1440p`) on Apple Metal 3 TBDR.
  - `A_raymath` (`inverseSqrt` direction + `(2.0 / HIFI_PI)` LUT UV): `-0.25%` p10 / `-0.18%` paired (`0.2825 -> 0.2818 ms` `4x` `great_far_1440p`), `-0.58%` p10 (`great_noon_1440p`) -> Pareto-optimal (`0` edits).
- **`HifiSkyPass` sub-5% candidates:**
  - `H1_misc` (`2.0 / HIFI_PI`, `inverseSqrt` normal & view ray): `-0.54%` (`orbital_night_1440p`) and `-0.06%` (`orbital_dusk_1440p`) -> omitted.
  - `H_gal_f16` / `H_gal_f16_atan2` (`f16` galactic dust noise & `exp2`): `-0.65%..-1.44%` p10 on `orbital_dusk_1440p` / `orbital_night_1440p` with `maxAbs = 0.001953` (`3 / 3,686,400` pixels `> 1e-3` rel) -> omitted.
  - `H4_hoist_geom` (`f16` `sv.rgb` / composite): `+0.49%` p10 regression at `1080p` (`0.1361 -> 0.1367 ms`) due to `f32<->f16` conversion overhead -> omitted.

## Final Metal 3 Measurements (`HEAD` vs `origin/main` `87e03604`)

Command: `verify-atmo-final.mjs` (`4x` draws per command buffer, interleaved `A/B/B/A` & `B/A/A/B`, `8` rounds x `6` batches, `gpuErrors: []`, `hasF16: true`, `hasTs: true`):

| Preset & Resolution | Precision | `origin/main` p10 (4x ms) | `HEAD` p10 (4x ms) | Delta p10 | Paired Median | `<= 1e-3` Parity (`maxAbs`, `nans`) |
| --- | --- | --- | --- | --- | --- | --- |
| `great_noon_1440p` (`2560x1440`) | `live_f16` | `0.1855` | `0.1722` | **`-7.19%`** | **`-9.09%`** | `100.00000%` (`maxAbs=0`, `0` NaNs) |
| `great_noon_1440p` (`2560x1440`) | `fallback_f32` | `0.1779` | `0.1604` | **`-9.84%`** | **`-9.77%`** | `100.00000%` (`maxAbs=0`, `0` NaNs) |
| `great_noon_1080p` (`1920x1080`) | `live_f16` | `0.1020` | `0.0929` | **`-8.98%`** | **`-8.92%`** | `100.00000%` (`maxAbs=0`, `0` NaNs) |
| `great_noon_1080p` (`1920x1080`) | `fallback_f32` | `0.1031` | `0.0934` | **`-9.42%`** | **`-11.33%`** | `100.00000%` (`maxAbs=0`, `0` NaNs) |
| `orbital_noon_1440p` | `live_f16` | `0.1729` | `0.1723` | `-0.34%` | `-0.07%` | `100.00000%` (`maxAbs=0`, `0` NaNs) |
| `orbital_noon_1440p` | `fallback_f32` | `0.1738` | `0.1833` | `+5.44%` | `-0.54%` | `100.00000%` (`maxAbs=0`, `0` NaNs) |
| `orbital_dusk_1440p` | `live_f16` | `0.1916` | `0.1915` | `-0.04%` | `+0.02%` | `100.00000%` (`maxAbs=0`, `0` NaNs) |
| `orbital_dusk_1440p` | `fallback_f32` | `0.1906` | `0.1913` | `+0.39%` | `-0.15%` | `100.00000%` (`maxAbs=0`, `0` NaNs) |
| `orbital_night_1440p` | `live_f16` | `0.2283` | `0.2281` | `-0.09%` | `+0.45%` | `100.00000%` (`maxAbs=0`, `0` NaNs) |
| `orbital_night_1440p` | `fallback_f32` | `0.2309` | `0.2285` | `-1.05%` | `-0.41%` | `100.00000%` (`maxAbs=0`, `0` NaNs) |

*(Prior R3–R6 runs on `great_noon_1440p` / `1080p` measured `-8.56%..-10.59%` p10 at `2560x1440` and `-8.27%..-9.77%` p10 at `1920x1080` with `maxAbs=0`.)*

## Verification

- `pnpm exec biome check packages/render/src/atmosphere-hifi/hifi-sky.wgsl packages/render/src/atmosphere-hifi/guards.test.ts` — passed (`1` TS file checked, `0` issues)
- `pnpm --filter @arcward/render exec tsc --noEmit` — passed (`0` errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/atmosphere-hifi/` — `6/6` files, `32/32` tests passed
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated --no-file-parallelism src/atmosphere-hifi/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts` — `2/2` files, `10/10` tests passed in `2.94s` on Apple Metal 3 (`atmo-hifi-seam-128x72.json`: `0.02%` pixels differ)
- `node tools/check/src/cli.ts` — `16/16` checks passed
- `pnpm --filter @arcward/web run build` — passed
