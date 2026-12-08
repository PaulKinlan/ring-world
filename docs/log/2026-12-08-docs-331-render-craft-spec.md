# 2026-12-08 — Task spec: First-person craft framing, plumes & trails (`Refs #331`)

- **Tool / model:** Antigravity (`hydrogen-l-tf-xhigh` / `@render-trees`)
- **Branch:** `antigravity/docs-331-render-craft-spec`
- **Issue:** `#331` (`Idea: Tiered Craft & Boost Progression`, `docs/decisions/2026-12-08-flying-craft-in-m2.md` accepted)

## Summary

- Audited `docs/decisions/2026-12-08-flying-craft-in-m2.md`, `docs/tasks/{contract-craft,sim-craft-bridge,ui-craft}.md`, `packages/core/src/render-pass.ts`, `packages/core/src/messages.ts`, `packages/render/src/frame/{passes,coalesce}.ts`, `packages/render/src/micro-life/pass.ts`, and `packages/render/src/worker.ts`.
- Authored `docs/tasks/render-craft.md` (`wave: 13`, `size: M`, behind `?flags=craft`) specifying `CraftPass` (`CRAFT_PASS_ORDER = PASS_ORDER.clouds + 20 = 330`), additive `contract-render-craft` (`MainToRender` `setCraftState`), `sharedColorPass` TBDR coalescing, `<= 14%` lower-viewport silhouette/cowl framing, vacuum `airDensity` Mach fade, terrain vs `overWater` skim particles, `reducedMotion` & `<= 3 Hz` flash compliance, and Metal 3 `Needs a real GPU` budgets (`<= 0.15 ms` laptop / `<= 0.20 ms` hero).

## Checks

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm -s tasks`: PASS (`wave 13: render-craft [M]`)
- `pnpm lint` (`biome check .`): PASS (`0` errors)
