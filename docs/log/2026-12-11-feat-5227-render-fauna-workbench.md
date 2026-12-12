# 2026-12-11 — Close-up Fauna Inspection Workbench & Hybrid Fauna Spec Pack (#5227)

**Agent:** `[antigravity gemini-4-neon-high]` (`render-terrain`)  
**Issue:** `#5227` (`render-fauna-workbench`, Hybrid Fauna Visual Quality Overhaul)  
**Branch:** `antigravity/feat-5227-render-fauna-workbench`

## What changed

- **Accepted decision & 4 task specs:**
  - `docs/decisions/2026-12-11-fauna-quality-hybrid-and-glb-slot.md` (`Status: accepted`, `Decided by: Paul`, extending `2026-12-08-creatures-procedural-first.md`).
  - `docs/tasks/render-fauna-workbench.md` (`#5227`).
  - `docs/tasks/render-fauna-meshes-v2.md` (`#5228`, aligned with the locked `FAUNA_VERTEX_FLOATS = 12` / `FAUNA_LOD_COUNT = 3` / `FAUNA_MATERIAL_ID` `0..7` contract).
  - `docs/tasks/render-fauna-shader-v2.md` (`#5229`).
  - `docs/tasks/fauna-glb-override-pipeline.md` (`#5230`).
- **Close-up turntable workbench (`packages/render/workbench/fauna.html` + `packages/render/workbench/fauna.ts`):**
  - Upgrades `workbench/fauna.html` to a close-up turntable inspection stage (`TurntableStagePass` at `PASS_ORDER.terrain` with a flat `h = 0` metric 1 m / 5 m grid plinth so grounded terrestrial feet read unambiguously) coalescing cleanly with `FaunaPass` (`order = 250`, `lastCoalesced = true`) and `SkyPass` / `AtmospherePass`.
  - Controls: Species (`all` 5-plan lineup, isolated `grazer` / `glider` / `shoaler` / `burrower` / `construct`, plus legacy 128-creature `herd` mode), Angle preset (`front34`, `side`, `rear34`, `top`), Light preset (`morning`, `noon`, `golden`, `twilight`) + Sun time-of-day slider, Orbit slider, Zoom slider, Gait speed slider (`0..2.5x`, `0` freezes via `setReducedMotion(true)`), LOD selector (`auto`, `0`, `1`, `2` — hooks into `FaunaPass.setLodOverride` once `#5229` lands, and falls back to angular-size-matched distance probing in the meantime), and Turntable auto-spin toggle.
  - Zero `innerHTML`, zero `!important`, deterministic URL query params (`?plan=&angle=&light=&t=&orbit=&elev=&dist=&gait=&lod=&spin=&quality=&hud=0`), and `window.__faunaWorkbench` handle for headless Metal 3 before/after capture scripts.
- **Gallery registration:** Updated the `fauna.html` card in `packages/render/workbench/index.html` and added `'fauna.html'` to the required list in `packages/render/src/workbench-index.test.ts` (count remains `40`).

## Real-GPU Metal 3 Baseline Close-Ups (`apple · metal-3`, `960×540` high, `0` console/GPU errors)

Captured via headless Chrome for Testing (`--enable-unsafe-webgpu`, `?quality=high&hud=0&spin=0&gait=0&angle=front34&light=morning`) against current `origin/main` procedural meshes (`998` tris total across all 5 body plans) so `#5228` (`render-fauna-meshes-v2`) and `#5229` (`render-fauna-shader-v2`) have exact before/after visual comparisons:

![Baseline all 5 fauna body plans lineup on the grounded metric turntable](./2026-12-11-feat-5227-render-fauna-workbench/baseline-lineup-all.png)
![Baseline grazer close-up: flat 6-sided torso and detached 4-sided boxy legs](./2026-12-11-feat-5227-render-fauna-workbench/baseline-grazer.png)
![Baseline glider close-up: flat slab wings and prism torso](./2026-12-11-feat-5227-render-fauna-workbench/baseline-glider.png)
![Baseline shoaler close-up: hexagonal body with flat rectangular fins](./2026-12-11-feat-5227-render-fauna-workbench/baseline-shoaler.png)
![Baseline burrower close-up: flat faceted shell, detached legs, and slab digging paddles](./2026-12-11-feat-5227-render-fauna-workbench/baseline-burrower.png)
![Baseline construct close-up: flat hexagonal chassis with disconnected floating puck and sticks](./2026-12-11-feat-5227-render-fauna-workbench/baseline-construct.png)

## Verification

- `biome check`, `tsc --noEmit`: PASS.
- `packages/render/src/workbench-index.test.ts`: `3/3` PASS.
- Real Metal 3 Chrome capture (`workbench/fauna.html`, `960×540` high, all 5 plans + lineup): `6/6` PNGs captured and visually inspected, `0` console/GPU errors, `lastCoalesced: true`.
- Off-GPU `pnpm check --strict --browser=none` on `167c1c361` (rebased onto `origin/main` `a7de4ad60`, `0` cached): `pnpm check passed on 167c1c361 in 35 s` (`19/19` repo checks incl. `decisions`, `task files`, `no-innerhtml`, `ui-hygiene`, `pr-quality-guards`; `@arcward/render` lint, typecheck, `318/318` files / `2,291/2,291` Node tests; `@arcward/web` lint, typecheck, `348/348` files / `2,082/2,082` Node tests, build PASS).
- Full uncached `TURBO_FORCE=true pnpm check --strict` on `241b5c0dd` (merged `origin/main` `ca4885e80`, `0` cached): `pnpm check passed on 241b5c0dd in 69 s` (`19/19` repo checks in `4.2 s`; `@arcward/render` lint, typecheck, `317/317` files / `2,289/2,289` Node tests, `190 passed | 1 skipped (191)` files / `562 passed | 1 skipped (563)` `chromium-isolated` Metal 3 WebGPU browser tests in `32.22 s`; `@arcward/web` lint, typecheck, `347/347` files / `2,081/2,081` Node tests, build PASS).
