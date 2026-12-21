# Use @interpolate(flat, either) everywhere (render-compat-flat-either)

- Date: 2026-12-20
- Actor: Claude (render compat thread)
- Related: `#7356`, decision `2026-12-20-build-a-compatibility-level`, audit
  `docs/perf/2026-12-compat-audit.md`, task `docs/tasks/render-compat-flat-either.md`

## What changed

- Every `@interpolate(flat)` in `packages/render/src` (all WGSL files and inline WGSL in TS,
  97 files) is now `@interpolate(flat, either)`. There were no `flat, first` uses. The test
  files that assert those declarations were updated to the new text. The trees mesh VOut
  anchor in `trees/pass-shaders.ts` changed with `trees.wgsl`, so its hook still matches.
- New repo check `compat-wgsl` (`tools/check/src/compat-wgsl.ts`, wired into `cli.ts`):
  fails on `@interpolate(flat)` or `@interpolate(flat, first)`, any spacing, in any `.wgsl` or
  non-test `.ts` file under `packages/` and `apps/`, comments ignored. It scans plain TS
  strings, not only `/* wgsl */` templates, because some WGSL is built from string constants.
- No flag: `flat, either` is valid and gives the same picture on a full device, so there is
  nothing to switch. The `compat-level` flag belongs to the later tasks.

## Reading the varyings (step 2)

Each flat varying's vertex-stage assignment was listed by script (269 assignments over 448
declarations) and read. All are per-instance values (instance buffer fields, uniforms, or
values derived only from them), per-draw constants in fullscreen triangles, or the zero
values written on a whole-instance cull path. Vertex-attribute cases: `echo-stones`
albedo/emissive come from material masks that are uniform per triangle (asserted by its
pass test); `terrain` `layerInfo` is per instance. None depends on the provoking vertex,
so nothing was left out.

## Checks

- `compat-wgsl` tests: 5 tests (forbidden forms, allowed forms, comments vs plain strings,
  walker skips tests and node_modules, repository is clean) pass.
- Compatibility audit without `assumeFlatFixed` (Chromium, `--use-webgpu-adapter=opengles
  --use-angle=swiftshader`, compatibility mode, adapter limits, high, the 2026-12-11 flag
  set; 77 passes today against 88 then): **0 `@interpolate` errors** (was 23 passes on
  2026-12-11). 21 passes still have errors (15 fail to init): depth `textureLoad` or depth
  with a non-comparison sampler, and the reflections probe's two views in one dispatch.
  With adapter limits there are no vertex storage errors. Later tasks own all of these.
- Same audit on SwiftShader Vulkan, core mode, default limits: 0 of 77 passes with errors.
- No bench baseline moves: there is no GPU here. `flat, either` lets the driver pick any
  vertex, which is the same cost or cheaper than `first`.
- `pnpm check`: result recorded on the pull request.

## Follow-ups from the first `pnpm check`

- Two shader hash locks (`clouds/pass-split.test.ts`, `sky-delighters/pass-split.test.ts`)
  updated to the new WGSL text; `craft.test.ts` reformatted.
- Bundle budget: the Frame-1 `default-passes` chunk went from 187,984 to 188,011 B gz (+27 B)
  against a 188,000 ceiling. Ceiling raised to 188,100 with the reason in
  `tools/check/src/ratchets/bundle-budget.ts`. Writing `flat,either` without the space only
  saves 4 B gz, so it was not worth the odd spelling.
