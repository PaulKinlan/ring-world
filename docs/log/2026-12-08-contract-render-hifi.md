# 2026-12-08: contract-render-hifi (#151, Antigravity, Fable 5.2 High)

Task: `contract-render-hifi` (#151, `docs/tasks/contract-render-hifi.md`), an additive
`contract` pull request for `@arcward/core`. Pull request #334.

Branch: `antigravity/contract-render-hifi-151`. It was started on top of the
`contract-plants` branch (PR #308) while that waited to be merged; `main` at `10a4dcb`,
which has both the plant contracts and the water contracts (PR #328), is now merged in,
so the diff against `main` is this task only.

## What changed

All in `packages/core/src/`, all additions.

- `render-pass.ts`
  - `PASS_ORDER` gains `prepare: 20`, `shadows: 50`, `prepass: 150`, `ambient: 160`,
    `sceneCopy: 270`, `reflections: 275`, `water: 280`, `clouds: 310`, `resolve: 800`,
    `post: 850`. The six existing values are unchanged.
  - `RenderPass.prepass?(ctx, pass)` and `RenderPass.prepassKind?` (`'opaque'` or
    `'waterSurface'`), with the new type `PrepassKind`.
  - `FrameContext.targets?: FrameTargets`.
- `render-targets.ts` (new): `RENDER_TARGETS` (format, which size it follows, scale per
  tier, how many textures, which pass writes it, lifetime) for `normalRoughness`,
  `motion`, `ambient`, `waterSurface`, `sceneCopy`, `reflection` and `history`;
  `RENDER_TARGET_NAMES`; `renderTargetExtent` (the rounding rule for scaled sizes); and
  `FrameTargets`, the views by name with the internal and output sizes.
- `frame-uniforms.ts`: eight fields after `time`: `prevViewProj`, `cloudShadow`,
  `jitter`, `internalSize`, `outputSize`, `exposure`, `wind`, `artDials`. The block goes
  from 76 floats (304 bytes) to 132 floats (528 bytes). The ten M1 fields keep their
  offsets. The new values are optional in `FrameUniformValues`; `writeFrameUniforms`
  writes a neutral value for each one left out. Also `ART_DIAL` and `ART_DIAL_DEFAULTS`.
- `quality.ts` (new): `QualityLevel` (`'laptop' | 'hero'`), `QUALITY_LEVELS`,
  `QUALITY_LEVEL_OF` (from M1's `Quality`), `QualityTierSettings` and `QUALITY_TIERS`,
  the table of design 34 as 19 fields per tier.
- `budgets.ts`: `FRAME_BUDGET_MS.gpuHero: 12` (marked provisional), `GpuPassBudgetsMs`
  and `GPU_PASS_BUDGETS_MS` with the twelve lines of design 34 for both tiers.
- `index.ts`: exports `quality.ts` and `render-targets.ts`.
- Tests: `render-targets.test.ts` (new, 11 tests), `quality.test.ts` (new, 9 tests),
  `frame-uniforms.test.ts` (3 more tests, 5 in all).

Outside `core`:

- `docs/decisions/2026-12-08-render-hifi-contract-choices.md` (proposed): the choices
  the task left open. See below.
- `docs/shaders/`: the frame uniform block is described there as 304 bytes;
  `00-conventions.md` now lists the new fields, and the four other files say 528.

## Choices made (proposed, for Paul or the core steward to accept)

The task file names things without fixing them. What I chose, and why, is in the
decision record. In short:

1. `QualityLevel` did not exist in `core`, though the task lists it under "Consumes".
   It is new: `'laptop' | 'hero'`, with M1's `Quality` mapped onto it.
2. `prepass` draws into a render pass the prepass pass has already opened, shared by
   all the variants, instead of each pass opening its own. This is for tile-based GPUs,
   where each render pass pays to load and store its attachments.
3. Motion vectors are uv now minus uv last frame, jitter removed.
4. Jitter is inside `viewProj`; `prevViewProj` has none and has the camera's movement
   folded in.
5. Art dials are multipliers, 1 for the designed look.
6. The hero tier's cloud history length (16 frames) is my assumption; design 34 gives
   it for laptops only.
7. The hero water budget is 1.2 ms from design 34, not the 1.5 ms of design 35 (#337).

## Checks

Run on this machine (macOS, Apple GPU, Chromium from Playwright), on the merge commit
`8ca4e14` plus the docs edits.

- `pnpm --filter @arcward/core test`: 9 files, 69 tests passed.
- `pnpm --filter @arcward/core typecheck`: no errors. The type assertions
  (`expectTypeOf`) in the new tests are checked here.
- `pnpm exec biome check packages/core/src`: no errors after formatting two files.
- `pnpm check:all` (repo checks, then typecheck, lint and test for the whole workspace):
  - First run: 74 of 75 tasks passed. `@arcward/ui#test` failed with "Failed to connect
    to the browser session ... within the timeout": Vitest could not start its Chromium
    page for the browser tests, and no ui test file failed (4 files, 16 tests ran, all
    passed; the other 12 files never started). Several other agents were running
    Chromium on the same machine at the time.
  - Second run, nothing changed in between except Markdown: 75 of 75 passed. 74 came
    from the cache and `@arcward/ui#test` ran again: 16 files, 66 tests passed.
  - In the first run `@arcward/render#test` (27 files, 123 tests, including the WebGPU
    tests on the real GPU) and `@arcward/web#test` (13 files, 69 tests, and 4 files, 23
    tests for the copy fallback) passed with the 528-byte block, with no change to
    either package.
- Nothing outside `packages/core` and `docs/` changed.

No budget applies: the task has no GPU or timed work.

## Found on the way

- #337: the hero water GPU budget is 1.2 ms in design 34 and 1.5 ms in design 35 and
  the water tasks.
- #338: `SKY_PASS_ORDER` in `packages/render/src/sky/pass.ts` is 240, the same as
  `PASS_ORDER.groundcover` since #80.
- #316 (filed earlier today): `job-pool.browser.test.ts` "skip a sent job" test races
  locally. It passed in both `check:all` runs here.

## Not done, on purpose

- Nothing writes the new uniforms or allocates the targets yet. That is
  `render-hifi-integration` (#152).
- No water fields beyond `sceneCopy`, `waterSurface` and order 280 (the task's "Out of
  scope").
- `packages/core` is merged by the planning agent, so auto-merge is left off.
