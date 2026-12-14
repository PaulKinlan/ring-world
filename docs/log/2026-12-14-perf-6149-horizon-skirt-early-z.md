# 2026-12-14 — restore Metal 3 Early-Z in equal-depth OverviewSkirtPass (#6149)

- **Issue:** `#6149` (`Closes #6149`)
- **Contributor:** `[antigravity (light)]`
- **Branch:** `antigravity/perf-6149-horizon-skirt-early-z`

## Root Cause

`packages/render/src/horizon-skirt/pass.ts` compiled both `pipeline` (`depthCompare: 'greater'`) and `pipeline.equal` (`depthCompare: 'equal'`) — as well as `pipeline.equal.spec` — from `entryPoint: 'fs'` without disabling the Option B O'Neill window `discard` in `skirt.wgsl`. Because `fsPrepass` already executed that `discard` when populating depth, keeping `discard` active in `equal`-depth color passes prevented Metal 3 hardware Early-Z/HSR from culling occluded fragments before `textureSampleLevel`, `lightSampleAtVec4x4`, and `exp2`. Likewise, `fsPrepass` kept `discard` active on open rings and Option A cylinders (`bands === 0`).

## Fix

- **`packages/render/src/horizon-skirt/skirt.wgsl`:** Added `override SKIRT_ALLOW_DISCARD: bool = true;` and gated both `fsPrepass` and `fs` `discard` branches on `if (SKIRT_ALLOW_DISCARD && skirt.band.x > 0.0)`.
- **`packages/render/src/horizon-skirt/pipelines.ts` & `pass.ts`:**
  - Extracted shared `createBaseSkirtPipelines`, `buildSpecializedSkirtPrepassDesc`, and `buildSpecializedSkirtColorDescs` into `pipelines.ts` (`170 <= 600` LOC), shrinking `pass.ts` to `1,127 <= 1,261` LOC.
  - Specialized `pipeline.equal` and `pipeline.equal.spec(idx)` with `SKIRT_ALLOW_DISCARD: 0` (restoring hardware Early-Z/HSR across all rings while keeping `pipeline` / `pipeline.spec` discard-enabled when prepass did not run).
  - Expanded `#specPrepass` to 4 slots indexed by `(hasBands ? 2 : 0) | (hasWater ? 1 : 0)` (`hasBands` from `this.#uniformData[20] > 0`), compiling `SKIRT_ALLOW_DISCARD: 0` for `bands === 0` rings and keeping discard enabled for `bands > 0` O'Neill cylinder prepasses with zero cross-ring pipeline pollution.
- **`packages/render/src/horizon-skirt/pass.test.ts`:** Updated specialized constant expectations and added unit coverage for `SKIRT_ALLOW_DISCARD` wiring on `pipeline.equal`, `equal.spec`, and `bands === 0` vs `bands > 0` prepass slot isolation.

## Verification

- Pending Stage 1 off-GPU `pnpm check --strict --browser=none`, Draft PR, Part-1 audit, and `[chromium-slot]` Stage 2 live Metal 3 ABBA `cylinder-sources-banded-hero` & `laptop` measurements + full `pnpm check --strict`.
