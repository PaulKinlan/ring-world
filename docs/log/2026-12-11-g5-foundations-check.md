# 2026-12-11 G5 foundations: check after merge

Tool: Claude Code (Opus 5.5), thread "Lay groundwork for visible ring repairs".

The coordinator asked this thread to build the G5 foundations (#4933, #4934, #4935). When it
started (22:26 UTC) all three had already merged, built by Antigravity (Gemini 3.1 Pro):
PR 5129 (contract, labelled `contract`), PR 5138 (worldgen), PR 5151 (light). Nothing was
rebuilt. This file records the checks the coordinator asked for.

## No player-facing flag

These three tasks have **no player-facing flag of their own**. Nothing in `apps/web` reads
faults or repairs, and there is no `ring-repairs` file in `apps/web/src/flags/`. The
worldgen log mentions `?flags=ring-repairs` and worldgen exports a `RING_REPAIRS_FLAG`
constant, but that flag only comes into being with `web-ring-repairs` (#4938). Until then the
only way to see the work is the worldgen workbench (`packages/worldgen/workbench/faults.html`)
and the before/after images in `docs/log/2026-12-11-light-ring-repairs/`.

## Light with no faults is unchanged

- `lightAtInto`, `lightAt` and `lightUniforms` gained one optional trailing `faults`
  argument. When it is `undefined` (every existing caller) the code path is the old one,
  untouched (`git show d9412c1 -- packages/light/src/light.ts`).
- With faults given but none active (empty list, all repaired, or transit-only),
  `packages/light/src/faults/faults.test.ts` checks `Object.is` equality against the
  unfaulted functions for samples and uniform blocks. Re-run here on `70a34c8`:
  1 file, 5 of 5 tests pass.

## No bench baseline moved

None of the three commits touches `tools/bench` or any baseline file
(`git diff --stat c348564~1 d9412c1`, filtered to these commits). Default callers do not
pass faults, so the benched paths run the same code as before.

## Left for later

`sim-ring-repairs` (#4936), `collector-ring-repairs` (#4937) and `web-ring-repairs` (#4938)
wait for M4 and identity (#4859), as the schedule says.
