# 2026-12-08 — Docs fix: add `## Needs a real GPU` to `sky-living-artefact-signals.md` (`Closes #818`)

- **Tool / model:** Antigravity (`hydrogen-l-tf-xhigh` / `@render-trees`)
- **Branch:** `antigravity/docs-818-needs-real-gpu`
- **Issue:** `#818` (`docs(tasks): add '## Needs a real GPU' section to sky-living-artefact-signals.md for pnpm bench --gpu-check`)

## Summary

- Added the required `## Needs a real GPU` section to `docs/tasks/sky-living-artefact-signals.md` matching its existing `## Definition of done` Metal 3 budgets (`<= 0.15 ms` p95 laptop `1920x1080` / `<= 0.20 ms` p95 hero `2560x1440`, `0` errors), WCAG 2.2 SC 2.3.1 (`<= 3 Hz`) `--flash-check`, and failing/wrecked `great` + `small` visual checks so `readNeedsRealGpuSection('sky-living-artefact-signals')` (`pnpm bench --gpu-check sky-living-artefact-signals`) succeeds cleanly.

## Checks

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm -s tasks`: PASS
- `pnpm lint` (`biome check .`): PASS (`0` errors)
- `readNeedsRealGpuSection('sky-living-artefact-signals')`: PASS (returns non-empty `## Needs a real GPU` body)
