# 2026-12-14 — Measure closed O'Neill cylinder frames on real GPU vs `CYLINDER_GPU_BUDGETS_MS` (`#5945`)

- **Issue:** `#5945` (`Closes #5945`)
- **Contributor:** `[antigravity (light)]`
- **Branch:** `antigravity/perf-5945-cylinder-gpu-measure`
- **Task spec:** `docs/tasks/cylinder-gpu-measure.md`
- **Design refs:** `docs/design/36-oneill-cylinders.md`, `docs/design/34-rendering-pipeline.md`, `packages/core/src/budgets.ts` (`CYLINDER_GPU_BUDGETS_MS`, `cylinderFrameGpuBudgetsMs`)
- **Upstream dependency:** `#5944` (`PR #6255` merged onto `main` at `3e4fcc520`)

## Scope

- Owned files only: `docs/log/2026-12-14-perf-5945-cylinder-gpu-measure.md` and `docs/design/36-oneill-cylinders.md` (`"Frame budgets"` section).

## Methodology (Apple Metal 3 Hardware Run)

Captured via `tools/bench` prebundled `@arcward/web` runner (`/src/bench/runner.html`, freshly built) in headless Chromium (`159.0.8154.6`) on `apple metal-3` (`timestamps: true`, `gpuMode: hardware`, `--enable-dawn-features=disable_timestamp_query_quantization`, `0` console/page errors across all `18` scenarios):

- **Tiers:**
  - `laptop`: `1920x1080` output, `q=low`, dynamic resolution enabled (settled internal `1440x810`). Budget: `FRAME_BUDGET_MS.gpu = 8.0 ms`; `CYLINDER_GPU_BUDGETS_MS.laptop`: `endCapSky 0.15`, `windowStrips 0.10`, `effects 0.20` (from `headroom`).
  - `hero`: `2560x1440` output, `q=high`, dynamic resolution enabled (settled native `2560x1440`). Budget: `FRAME_BUDGET_MS.gpuHero = 12.0 ms`; `CYLINDER_GPU_BUDGETS_MS.hero`: `endCapSky 0.20`, `windowStrips 0.15`, `effects 0.40` (from `clouds`: `1.4 -> 1.0 ms`).
- **Worlds (`?t=0.5`, flags `oneill-cylinder,cylinder-light-sources`):**
  - `banded-cylinder`: `/r/glasshouse?cylinder=banded-cylinder&t=0.5` (`s = 1707 m`, Land Strip 1/3)
  - `deep-cylinder`: `/r/glasshouse?cylinder=deep-cylinder&t=0.5` (`s = 0 m`)
  - Open baseline: `/r/glasshouse?t=0.5` (for differential `sky`, `terrain`, and `resolve+post` comparison)
  - `effects` variant: adds `endcap-veil,oneill-mirror-glint,cylinder-cityglow,axial-beams,habitat-lights` across `axis -> endcap` transition.
- **Three views per world/tier:**
  1. `axis`: on land looking along `+u` axis (`u = -2000, h = 120, look = [pi/2, 0.06]`)
  2. `farland`: on land looking up across the barrel (`u = 0, h = 120, look = [pi/2, 1.15]`)
  3. `endcap`: facing `+W/2` end cap (`u = 10000, h = 1200` on `banded`; `u = 18000, h = 2800` on `deep`; `look = [pi/2, 0.08]`)
- **Coalesced pass note (`coalescedGpuPasses`):** On closed cylinders, `habitat-lights` (`order 292`, active on `banded` axial/farland views at `t=0.5`) or `atmo-hifi-apply` (`order 300`) opens the `sharedColorPass` host that coalesces `atmo-hifi-apply + waterfalls + clouds + cylinder-cityglow`. Similarly `terrain` coalesces `horizon-skirt + trees + hero-landmarks + hifi-sky` (with `hifi-sky` running on `n=1..2` bake frames).

## Measurements (`gpu.*` p50 / p95 ms)

### 1. Laptop Tier (`1920x1080` output, settled `1440x810`, `q=low`, `8.0 ms` frame budget)

| Scene | `frame` (`p50/p95`) | `prepass` (`0.40`) | `terrain` (`1.80`) | `trees` | `hifi-sky` (`0.50`, `n`) | `atmo-apply` / `habitat-lights` | `atmo-hifi` + `clouds` | `resolve` + `post` (`0.70`) | Verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `open-laptop` | `5.58 / 6.46` | `0.71` | `3.33` | `0.09` | `0.95` (`n=1`) | `0.15` (`n=1`) / `—` | `0.06 + 0.16` | `0.49 + 0.23 = 0.72` | Baseline |
| `banded-laptop-axis` | `5.01 / 6.03` | **`0.53`** | **`2.31`** | `0.07` | `0.62` (`n=1`) | `0.07` (`n=2`) / `0.49` | `0.03 + 0.18` | **`0.91 + 0.42 = 1.33`** | Misses `prepass`, `terrain`, `sky`, `resolve+post` |
| `banded-laptop-farland` | `3.41 / 4.05` | `0.18` | `0.91` | `0.07` | `—` | `0.13` (`n=1`) / `0.72` | `0.06 + 0.24` | **`0.91 + 0.41 = 1.32`** | Misses `resolve+post` |
| `banded-laptop-endcap` | `3.69 / 4.03` | `0.18` | `1.15` | `0.07` | `0.64` (`n=2`) | `0.72` / `—` | `0.03 + 0.29` | **`0.91 + 0.42 = 1.33`** | Misses `sky`, `resolve+post` |
| `banded-laptop-effects` | `3.82 / 4.40` | `0.18` | `1.17` | `0.07` | `1.21` (`n=1`) | `0.71` / `0.53` (`n=11`) | `0.04 + 0.28` | **`0.90 + 0.42 = 1.32`** | Misses `sky`, `resolve+post` |
| `deep-laptop-axis` | `4.21 / 4.69` | **`0.44`** | `1.80` | `—` | `—` | `0.56` / `0.20` (`n=1`) | `0.06 + 0.22` | **`0.90 + 0.41 = 1.31`** | Misses `prepass`, `resolve+post` |
| `deep-laptop-farland` | `3.34 / 3.59` | `0.16` | `0.62` | `—` | `1.15` (`n=1`) | `0.82` / `0.11` (`n=1`) | `0.06 + 0.33` | **`0.91 + 0.42 = 1.33`** | Misses `sky`, `resolve+post` |
| `deep-laptop-endcap` | `3.94 / 4.10` | `0.15` | `1.15` | `—` | `—` | `0.79` / `—` | `0.03 + 0.38` | **`0.91 + 0.42 = 1.33`** | Misses `resolve+post` |
| `deep-laptop-effects` | `3.93 / 4.85` | `0.16` | `1.13` | `0.23` | `1.15` (`n=1`) | `0.79` / `0.67` (`n=15`) | `0.04 + 0.38` | **`0.88 + 0.43 = 1.31`** | Misses `sky`, `resolve+post` |

*(Laptop notes: `shadows = 0.02–0.03 ms` [budget `0.60`], `tonemap = 0.18 ms`, `reflections = 0.10–0.28 ms` [sparse `n=1..10`]. Combined `atmo + clouds + effects` host `0.70–1.21 ms` fits within the combined `0.40 + 0.90 + 0.20 = 1.50 ms` ceiling, though `atmo-hifi-apply` coalesces `clouds + cylinder-cityglow`.)*

### 2. Hero Tier (`2560x1440` native, `q=high`, `12.0 ms` frame budget)

| Scene | `frame` (`p50/p95`) | `prepass` (`0.40`) | `ambient` (`0.60`) | `terrain` (`2.20`) | `hifi-sky` (`0.60`, `n`) | `atmo-apply` / `habitat-lights` | `atmo-hifi` + `clouds` (`0.50 + 1.00`) | `resolve` + `post` (`0.60`) | Verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `open-hero` | `6.28 / 7.46` | `0.72` | `0.21` | `3.51` | `—` | `0.18` (`n=1`) / `—` | `0.03 + 0.22` | `0.64 + 0.23 = 0.87` | Baseline |
| `banded-hero-axis` | `7.11 / 10.28` | **`0.68`** | `0.10` | **`3.38`** | `2.13` (`n=1`) | `1.55` (`n=1`) / `0.72` | `0.05 + 0.26` | **`1.26 + 0.65 = 1.91`** | Misses `prepass`, `terrain`, `sky`, `resolve+post` |
| `banded-hero-farland` | `4.79 / 6.30` | `0.37` | `0.11` | `1.28` | `2.30` (`n=1`) | `0.31` (`n=1`) / `1.14` | `0.07 + 0.33` | **`1.06 + 0.36 = 1.42`** | Misses `sky`, `resolve+post` |
| `banded-hero-endcap` | `5.30 / 5.60` | `0.30` | `0.08` | `1.96` | `3.33` (`n=1`) | `1.13` / `0.28` (`n=1`) | `0.03 + 0.39` | **`1.05 + 0.35 = 1.40`** | Misses `sky`, `resolve+post` |
| `banded-hero-effects` | `5.04 / 6.30` | `0.31` | `0.08` | `1.95` | `0.91` (`n=1`) | `1.00` / `0.54` (`n=9`) | `0.04 + 0.38` | **`0.85 + 0.35 = 1.20`** | Misses `sky`, `resolve+post` |
| `deep-hero-axis` | `5.19 / 6.18` | **`0.49`** | `0.10` | **`2.39`** | `—` | `0.67` / `—` | `0.03 + 0.28` | **`0.84 + 0.28 = 1.12`** | Misses `prepass`, `terrain`, `resolve+post` |
| `deep-hero-farland` | `5.98 / 8.81` | `0.35` | `0.14` | `1.91` | `2.11` (`n=1`) | **`1.38`** / `—` | `0.09 + 0.64` | **`1.24 + 0.64 = 1.88`** | Misses `sky`, `atmo+clouds+effects` (`2.11 > 1.90`), `resolve+post` |
| `deep-hero-endcap` | `4.99 / 9.96` | `0.20` | `0.09` | `1.70` | `—` | `1.20` / `—` | `0.05 + 0.60` | **`0.91 + 0.38 = 1.29`** | Misses `resolve+post` |
| `deep-hero-effects` | `5.46 / 9.09` | `0.20` | `0.09` | `1.70` | `1.15` (`n=1`) | `1.27` / `0.49` (`n=15`) | `0.06 + 0.60` | **`0.92 + 0.44 = 1.36`** | Misses `sky`, `atmo+clouds+effects` (`1.93 > 1.90`), `resolve+post` |

*(Hero notes: `shadows = 0.02–0.03 ms` [budget `1.20`], `trees = 0.04–0.07 ms` [budget `2.20`], `reflections = 0.12–0.26 ms` [budget `0.50`], `tonemap = 0.30–0.31 ms`.)*

## Budget Verdict & Filed Follow-Ups

Total `gpu.frame` meets `FRAME_BUDGET_MS` on both tiers (`3.34–5.01 ms` <= `8.0 ms` laptop; `4.79–7.11 ms` <= `12.0 ms` hero), but individual passes miss `cylinderFrameGpuBudgetsMs(tier)` in three areas (both cylinder flags remain **off by default** until fixed):

1. **`#6261` (`resolve` + `post`):** Closed cylinders nearly double `gpu.resolve + gpu.post` vs the open baseline (`0.72 -> 1.31–1.33 ms` laptop vs `0.70 ms` budget; `0.87 -> 1.12–1.91 ms` hero vs `0.60 ms` budget).
2. **`#6262` (`hifi-sky`, `atmo-hifi-apply`, `cylinder-effects`):** `gpu.hifi-sky` (`n=1..2` bake) runs `0.62–1.21 ms` laptop (vs `0.50 ms`) and `0.91–3.33 ms` hero (vs `0.60 ms`), and `deep-hero-farland` / `deep-hero-effects` reach `2.11 / 1.93 ms` across `atmo-hifi-apply + atmosphere-hifi + clouds` (vs `1.90 ms` combined `hero` budget). Additionally, `habitat-lights` and `cylinder-cityglow` run by default at midday (`t=0.5`) on closed cylinders.
3. **`#6263` (axial `terrain` + `prepass`):** Axial views exceed `terrain` (`2.31 ms` laptop vs `1.80 ms`; `3.38 / 2.39 ms` hero vs `2.20 ms`) and `prepass` (`0.44–0.53 ms` laptop, `0.49–0.68 ms` hero vs `0.40 ms`), though `farland` and `endcap` views pass cleanly.

## Final Strict Check

- Recorded via `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict` on the final PR head commit (`0` Chromium needed for docs-only PR).
