# 2026-12-14 — Measure closed O'Neill cylinder frames on real GPU vs `CYLINDER_GPU_BUDGETS_MS` (`#5945`)

- **Issue:** `#5945` (`Closes #5945`)
- **Contributor:** `[antigravity (light)]`
- **Branch:** `antigravity/perf-5945-cylinder-gpu-measure`
- **Task spec:** `docs/tasks/cylinder-gpu-measure.md`
- **Design refs:** `docs/design/36-oneill-cylinders.md`, `docs/design/34-rendering-pipeline.md`, `packages/core/src/budgets.ts` (`CYLINDER_GPU_BUDGETS_MS`, `cylinderFrameGpuBudgetsMs`)
- **Upstream dependency:** `#5944` (`PR #6255` in `[chromium-slot]` queue; provides shared capped-link defaults and `lightSources` wiring)

## Scope

- Owned files only (`docs/log/2026-12-14-perf-5945-cylinder-gpu-measure.md` and `docs/design/36-oneill-cylinders.md` "Frame budgets" section).

## Measurement Plan

Capture per-pass GPU timings on Apple Metal 3 (`headless` Chromium with hardware Metal 3 adapter + `--enable-dawn-features=disable_timestamp_query_quantization` comparison where applicable) across:

- **Tiers:**
  - `laptop`: `1920x1080`, `q=low` (budget target `<= 8.0 ms` total GPU, `CYLINDER_GPU_BUDGETS_MS.laptop`: `endCapSky 0.15`, `windowStrips 0.10`, `effects 0.20` from `headroom`)
  - `hero`: `2560x1440`, `q=high` (budget target `<= 12.0 ms` total GPU, `CYLINDER_GPU_BUDGETS_MS.hero`: `endCapSky 0.20`, `windowStrips 0.15`, `effects 0.40` from `clouds` `1.4 -> 1.0 ms`)
- **Worlds:**
  - `/r/glasshouse?cylinder=banded-cylinder&flags=oneill-cylinder,cylinder-light-sources`
  - `/r/glasshouse?cylinder=deep-cylinder&flags=oneill-cylinder,cylinder-light-sources`
  - Open baseline ring for differential `endCapSky` (`sky`/`hifi-sky`) and `windowStrips` (`terrain` + `water`) cost estimation.
- **Three views per world/tier:**
  1. On the land looking along the axis
  2. Looking up at the far land across the interior
  3. Looking directly at an end cap
- **Follow-ups:** Any pass or cylinder group exceeding `cylinderFrameGpuBudgetsMs(tier)` / `CYLINDER_GPU_BUDGETS_MS[tier]` will be filed as a dedicated `found` issue and linked here.

## Status

- Branch & Draft PR opened; waiting on `#5944` (`PR #6255`) merge onto `main` + `[chromium-slot]` turn to execute live Apple Metal 3 measurements.
