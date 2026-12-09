# 2026-12-09 — `ui-fauna-guide` (`?flags=fauna`, Wave M3-B `#1624`)

Tool / model: `antigravity gemini-flash-next` (`ui-craft`)

## What I did

1. Created task spec [ui-fauna-guide.md](../tasks/ui-fauna-guide.md) and opened issue `#1624`.
2. Implemented dormant Creature Field Guide / Bestiary HUD in [types.ts](../../packages/ui/src/panels/fauna-guide/types.ts) and [panel.ts](../../packages/ui/src/panels/fauna-guide/panel.ts) (`bottom-left`, `order: 60`, auto-discovered via `mount.ts` `import.meta.glob`):
   - **Strict dormancy:** Starts `hidden = true` with `0` DOM nodes, `0` `<style>` injection, and `0` per-frame work until `FAUNA_GUIDE_EVENT` (`arcward:fauna-guide`, `active: true`).
   - **Telemetry & interactions:** Displays ring strangeness %, Sun/Circadian phase, Lineages Discovered, Active Herds & individuals (`< 400 m`), scatter alerts (`! N scatter` trigger badge + high-contrast warning card), lineage cards (clade, diet role, circadian cycle `diurnal`/`crepuscular`/`nocturnal`/`continuous`, herd state `graze`..`flee`), and species dossier with `Track Closest Herd` and `Quiet Observe` toggles (`FAUNA_GUIDE_ACTION_EVENT`).
   - **Accessibility:** Solid WCAG 2.2 AA (`>= 4.5:1`) contrast across trigger pill, species cards, scatter alert badges, and action buttons; `--aw-scale` `0.75-2.0x` viewport containment; `@media (forced-colors: active)`; `0` `<input>`/`<select>` elements; `0` `innerHTML`.
3. Added unit and Chromium verification suites in [fauna-guide.test.ts](../../packages/ui/src/panels/fauna-guide/fauna-guide.test.ts) and [fauna-guide.browser.test.ts](../../packages/ui/src/panels/fauna-guide/fauna-guide.browser.test.ts).
4. Staged `packages/ui/src/index.ts` export cleanly to land after `PR #1605` (`ui-flag-hub`) merges on `main` (avoiding barrel conflicts).

## Verification & Measurements

- `pnpm --filter @arcward/ui lint` (`biome check .`, `172` files): **0 warnings / 0 errors**.
- `pnpm --filter @arcward/ui typecheck` (`tsc --noEmit`): **PASS**.
- `pnpm --filter @arcward/ui exec vitest run --project node`: **`35/35` files (`136/136` tests) PASS (`467 ms`)**.
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/panels/fauna-guide/fauna-guide.browser.test.ts src/a11y.browser.test.ts src/layout-overlap.browser.test.ts src/mount.browser.test.ts`: **`4/4` files (`34/34` tests) PASS (`6.66 s`)**:
  - `layout-overlap`: `4/4` (`61 ms`)
  - `a11y`: `6/6` (`370 ms`)
  - `fauna-guide`: `2/2` (`508 ms`), WCAG `>= 4.5:1` contrast & `200%` `--aw-scale` containment
  - `mount`: `22/22` (`4.53 s`), `fauna-guide` panel `0.0001 ms/frame`
  - **Budget (`measureBudget`, Chromium `runnerFactor=1.00`):**
    - `dormant = 0.00087 ms/call` (budget `<= 0.020 ms`, Rule-9 CI ceiling `0.200 ms`)
    - `active = 0.01523 ms/call` (budget `<= 0.200 ms`, Rule-9 CI ceiling `2.000 ms`)
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm --filter @arcward/web build` (`688` modules): **PASS**.
