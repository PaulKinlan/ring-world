# 2026-12-13: Finishing O'Neill cylinder worlds: audit, budget lines, capped-link defaults

- **Tool / model:** Claude Code (Opus 5.5), project thread "Finish O'Neill cylinder worlds"
- **Branch:** `claude/project-thread-3wmxei`
- **Tasks:** `contract-cylinder-gpu-budgets` (#5943) in this PR; `ringspec-capped-link-defaults` (#5944) moved to its own follow-up PR at review (2026-12-14); filed, not built: `cylinder-gpu-measure` (#5945)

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
2. **Two ways to build a cylinder that disagree** (fixed in the #5944 follow-up PR, not here). A plain `/r/<name>?ends=caps&bands=6` link (the
   example in design 36) got the open-ring generator, no light sources, and on orbital light a day
   of one spin (about 2 minutes on a 3 km cylinder). Ringspec now gives a capped spec the generator
   its strips need, the class's built light, and `lightSources`, from one shared rule
   (`packages/ringspec/src/cylinder.ts`) that the render preset switcher now delegates to.
   Explicit overrides still win; open rings are unchanged.
3. Design 36: neutral example link, switcher links, and the budget table.

## #5945 hardware status

Not measured. Cloud containers have no GPU; it needs a real laptop-tier and hero-tier GPU (Paul's
machine or a remote run on one). The budget numbers stay provisional and both cylinder flags stay
off by default until it is done.

## Decisions (Paul's cards, 2026-12-14 00:18 UTC)

- The four cylinder light-source records: accepted (marked in this PR).
- Spin gravity as the exact rotating frame everywhere: accepted (marked in this PR); build is #6004.

## Verification

See the pull request's `pnpm check` comment.
