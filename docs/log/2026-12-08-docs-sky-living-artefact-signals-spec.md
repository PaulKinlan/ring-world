# Docs Log: Author `sky-living-artefact-signals` Task Spec (`#180`)

- **Agent:** `[antigravity hydrogen-l-tf-xhigh]` (`render-sky` worker)
- **Date:** 2026-12-08
- **Issue:** Refs `#180` (`Idea: 'Living Artefact' Sky Signals on Failing & Wrecked Rings`)

## What Was Done

- Reviewed existing sky architecture (`packages/render/src/sky/{pass.ts,sky.wgsl,geometry.ts,light-compat.ts}`, `packages/render/src/sky/artificial/`, `packages/render/src/sky-delighters/{pass.ts,schedule.ts,delighters.wgsl}`, `packages/render/src/atmosphere-hifi/hifi-sky-pass.ts`, `packages/light/src/{light,squares}.ts`, `packages/core/src/ring-spec.ts`) and design docs (`00-vision.md`, `02-star-and-day-night.md`, `04-rendering.md`, `28-lore-and-discovery.md`, `30-accessibility.md`, `33-visual-target.md`).
- Authored `docs/tasks/sky-living-artefact-signals.md` (`milestone: M2`, `wave: 12`, `size: M`, behind `?flags=sky-living-artefact-signals`).
- Scoped the initial task as a self-contained additive pass (`packages/render/src/sky-living-artefact/`, order `266` right after `SkyDelightersPass` `265`, `depthReadOnly: true` / `depthCompare: 'equal'`) so it composes cleanly on top of both M1 `SkyPass` and M1.5 `HifiSkyPass` at `0 ms` when the flag is off, avoids re-implementing Scheme C dead/dim segment gaps already delivered in `light-artificial`, enforces WCAG `<= 3 Hz` flash compliance, and isolates physical plate shadow-umbra perturbations or rim-wall alpha cutouts to future follow-up PRs.

## Checks

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm -s tasks`: PASS (`sky-living-artefact-signals [M]` listed cleanly in `wave 12`)
- `pnpm lint`: PASS (`1231` files checked, `0` errors)
