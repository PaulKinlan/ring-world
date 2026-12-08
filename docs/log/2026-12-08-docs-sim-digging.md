# 2026-12-08 docs-sim-digging

Tool: Antigravity (`hydrogen-l-tf-xhigh`), swarm worker `light`.

## What I did

- Authored `docs/tasks/sim-digging.md` (`wave: 11`, `milestone: M2`, `package: packages/sim`),
  grounded in `docs/design/10-digging-and-building.md`, `docs/tasks/m2-digging-volume.md`, and
  `docs/tasks/m2-digging-mesh.md` (PR #526, merged at `f29ab0e`).
- Follow-up fix after `#1117` audit: added `packages/sim/src/survey/system.ts` to
  `docs/tasks/sim-digging.md` `owns` (since `survey/system.ts` passes the optional active
  volume store into `surveyView` without requiring `survey/survey.ts` to take `World`) and
  added this session log (`AGENTS.md` rule 3).

## Checked

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`).
- `pnpm -s tasks`: PASS (`sim-digging [M] * (after m2-digging-volume, player-controller, survey-pointer)` in `wave 11`).
