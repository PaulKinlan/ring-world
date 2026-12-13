# 2026-12-13: Finishing O'Neill cylinder worlds: audit, budget lines, capped-link defaults

- **Tool / model:** Claude Code (Opus 5.5), project thread "Finish O'Neill cylinder worlds"
- **Branch:** `claude/project-thread-3wmxei`
- **Tasks:** `contract-cylinder-gpu-budgets` (#5943), `ringspec-capped-link-defaults` (#5944); filed, not built: `cylinder-gpu-measure` (#5945)

## Audit: what was already on main

Paul asked (project chat, 2026-12-13 22:22 UTC) to start on the large remaining items; this is the
cylinder one. Decision `2026-12-09-oneill-cylinder-first-version` (closed ends and window bands in
the first version, behind a flag) was already almost fully built:

- `RingSpec.ends` / `bands` / `generator` / `lightSources`, ringspec cylinder presets with neutral
  names (#4855 closed; old keys kept as hidden aliases), address `?ends=` / `?bands=`.
- Generators `oneill-habitat-v1`, `oneill-banded-v1`, `topopolis-v1`; cylinder physics.
- Analytic end caps and window strips in both sky passes, window-strip cutouts in terrain, water,
  trees and ground cover; cylinder light sources (`?flags=cylinder-light-sources`); end-cap veil,
  mirror glint, city glow, axial beams, habitat lights; the preset switcher
  (`?flags=oneill-cylinder&cylinder=banded-cylinder`).
- Both flags off by default.

Seen locally (software WebGPU, `q=low`, project files `oneill-cylinders/`): the banded cylinder
draws its three window strips, three land strips and the end cap; the land overhead looks washed
out by haze in daylight and blurry at night. Real-GPU look owed by Paul.

## Gaps found and what this change does

1. **No budget lines.** The decision asks for cylinder lines in `@arcward/core` before the render
   work merges. Added `CYLINDER_GPU_BUDGETS_MS` and `cylinderFrameGpuBudgetsMs` (additive), with
   tests that every cylinder frame fits its tier's GPU budget. Provisional until #5945 measures.
2. **Two ways to build a cylinder that disagree.** A plain `/r/<name>?ends=caps&bands=6` link (the
   example in design 36) got the open-ring generator, no light sources, and on orbital light a day
   of one spin (about 2 minutes on a 3 km cylinder). Ringspec now gives a capped spec the generator
   its strips need, the class's built light, and `lightSources`, from one shared rule
   (`packages/ringspec/src/cylinder.ts`) that the render preset switcher now delegates to.
   Explicit overrides still win; open rings are unchanged.
3. Design 36: neutral example link, switcher links, and the budget table.

## Not done here (cards to Paul, 2026-12-13)

- Accepting the four proposed cylinder light-source records.
- Spin gravity as the exact rotating frame (`2026-12-10-spin-gravity-exact-rotating-frame`): not
  built; tasks `contract-spin-gravity` / `spin-gravity` wait on Paul's answer.

## Verification

See the pull request's `pnpm check` comment.
