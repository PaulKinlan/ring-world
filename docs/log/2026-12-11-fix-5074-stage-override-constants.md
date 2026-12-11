# 2026-12-11: Audit and fix WebGPU stage override constants (`#5074`)

Tool: Antigravity (`@render-trees`), branch `antigravity/fix-5074-stage-override-constants`.

## Root cause

WebGPU pipeline validation requires every identifier in `vertex.constants`, `fragment.constants`,
or `compute.constants` to be a pipeline-overridable `override` statically and transitively
referenced by that exact stage's entry point. Several render passes shared one `constants`
dictionary across vertex and fragment descriptors (or across multiple entry points), causing
unreferenced overrides to be rejected on GPU pipeline creation in production.

## Audit scope and fixes

Audited all `75` non-test `.ts` files containing `constants:` under `packages/render/src/` using
both a recording `GPUDevice` harness (with `shader-f16` disabled and enabled) and a static
stage-descriptor scanner against transitive WGSL override reachability per entry point:

1. **`packages/render/src/horizon-skirt/pass.ts`** (+ `pass.test.ts`):
   - Split base pipeline `baseConstants` into `vertBaseConstants` (`ANGULAR_SEGS`, `RADIAL_RINGS`,
     `SKIRT_USE_SPEC: 0`) for `vs` / `vsPrepass` and `fragBaseConstants` (`SKIRT_USE_SPEC: 0`)
     for `fs` / `fsPrepass` (`skirt.wgsl` only references `ANGULAR_SEGS` and `RADIAL_RINGS`
     inside `computeSkirtVert`).
   - Split `#prepassPipelineFor` constants into `vertConstants` (`ANGULAR_SEGS`, `RADIAL_RINGS`,
     `SKIRT_USE_SPEC: 1`, `SKIRT_HAS_WATER`) and `fragConstants` (`SKIRT_USE_SPEC: 1`,
     `SKIRT_HAS_WATER`).
   - Split `#colorPipelineFor` constants into `vertConstants` (`ANGULAR_SEGS`, `RADIAL_RINGS`,
     `SKIRT_USE_SPEC: 1`, `SKIRT_HAS_WATER`) and `fragConstants` (`SKIRT_USE_SPEC: 1`,
     `SKIRT_HAS_AIR`, `SKIRT_HAS_WATER`), removing `SKIRT_HAS_AIR` from `vs` and
     `ANGULAR_SEGS`/`RADIAL_RINGS` from `fs`.
2. **`packages/render/src/fog-bow/pass.ts`**:
   - Removed unused `constants: { FB_HW_DEPTH }` from `fragment` (`fs`) in `depthlessDesc` and
     `roDepthDesc` (`fog-bow.wgsl` references `FB_HW_DEPTH` only in `vs`).
3. **`packages/render/src/orbital-relays/pass.ts`** (+ `pass.test.ts`):
   - Removed unused `vertex: { ..., constants: { OR_EARLY_Z: 1 } }` override on `roDesc`
     (`orbital-relays.wgsl` references `OR_EARLY_Z` only in `fs_main`), inheriting
     `baseDesc.vertex`. Updated `orbital-relays/pass.test.ts` accordingly.
4. **`packages/render/src/subsun-glint/pass.ts`**:
   - Removed unused `constants: { SG_HW_DEPTH }` from `fragment` (`fs`) in `depthlessPipe` and
     `roDepthPipe` (`subsun-glint.wgsl` references `SG_HW_DEPTH` only in `vs`).
5. **`packages/render/src/waterfalls/pass.ts`** (+ `pass.test.ts`):
   - In `#buildRoDepthPipelines`, gave `waterfalls.volume.ro-depth` (`fsVolume`) its own
     `fragVolumeConsts` (`{ WF_HAS_DEPTH: 1, WF_SUN_LIT }`) without `WF_HW_DEPTH` (`waterfalls.wgsl`
     only references `WF_HW_DEPTH` in `fsRibbon` and `fsBillboard`, not `fsVolume`). Updated the
     loop assertion in `waterfalls/pass.test.ts`.
6. **Permanent regression guard — `packages/render/src/device/pipeline-constants.test.ts`**:
   - Validates runtime-captured `GPUDevice` pipeline descriptors across `discoverPasses()`,
     `ToneMap`, `PostToneMapStage`, `BloomPyramid`, and `AtmosphereHifiApplyPass` (`f16` on/off),
     and statically scans pipeline stage descriptors across `packages/render/src/` against
     transitive WGSL `override` reachability from each stage entry point.
   - Keeps an explicit, narrowly scoped `IN_FLIGHT_PR_EXCEPTIONS` table only for the two
     disjoint in-flight peer PRs already fixing their own mismatch (`src/terrain/pass.ts::fsSurfacesFar`
     `TER_HAS_AO` in PR `#5051`, and `src/reflections/ssr.ts::csWetOpaqueSsr` `SSR_TEMPORAL` /
     `SSR_USE_WATER_DEPTH` in PR `#5066`), so neither peer files nor `main` are blocked.

## Checked

- `pnpm exec biome check` on all 9 source/test files: `Checked 9 files in 80ms`, 0 errors.
- `pnpm --filter @arcward/render run typecheck`: PASS.
- `pnpm --filter @arcward/render exec vitest run --project node --repeats 4` on `device/pipeline-constants.test.ts`, `horizon-skirt/pass.test.ts`, `fog-bow/pass.test.ts`, `orbital-relays/pass.test.ts`, `subsun-glint/pass.test.ts`, and `waterfalls/pass.test.ts`: `6` test files / `51` tests × `5` runs (`19.13s`), 0 failures.
- Off-GPU `pnpm check --browser=none` (`e59b3e661`, `0` cached): `pnpm check passed on e59b3e661 in 87 s` (`19/19` repo checks `11.0 s`, `7/7` tasks `73.9 s`: `@arcward/render:test:node` `302/302` / `2,145/2,145`, `@arcward/web:test:node` `322/322` / `1,895/1,895`).
- Real Apple Metal 3 Chromium/WebGPU `@arcward/render:test:browser` (`c3b0ffee3`, `0` cached): **`184 passed | 1 skipped (185) / 547 passed | 1 skipped (548)`** in `42.82s` (`45.6 s` task; only `src/models/material/screenshots.browser.test.ts` skipped as standard).
- Note on `#5060`: initial parallel `pnpm check` run on `c3b0ffee3` hit pre-existing Node flake `src/digging/pass.test.ts:1105` (`expected 1 to be 2` due to `DIG_UPLOAD_SLICE_MS` wall-clock cap under parallel `@arcward/web:build` load; root cause documented on issue `#5060`); subsequent `pnpm check` on `c3b0ffee3` ran uncached `@arcward/render:test:node` cleanly (`306/306` / `2,167/2,167`, `pnpm check passed on c3b0ffee3 in 24 s`).
- Re-running `pnpm check --strict` after merging latest `origin/main` and recording this log.
