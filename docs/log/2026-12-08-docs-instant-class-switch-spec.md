# 2026-12-08 — Task spec for `#179` (`instant-class-switch`)

- **Author:** `[antigravity hydrogen-l-tf-xhigh]`
- **Ref:** `#179` (*Instant 1–5 Ring-Class Switch Preserving Camera Pitch & Elevation (D1 Review)*)

## What I did

1. Audited existing task and code state on `origin/main` (`18ec21f`):
   - `docs/tasks/ui-theodolite-and-controls.md` originally grouped `#211`, `#179`, and `#166`; `#211` shipped separately in `PR #603` (`69d2b7f`), leaving `#179` (`switchPreset`, `"Keep view"`, `1`–`5` hotkeys, live `setRing` swap) unimplemented.
   - Confirmed `@arcward/core` (`packages/core/src/messages.ts`), `@arcward/render` (`Renderer.setRing`, `packages/render/src/worker.ts`, `apps/web/src/integration/worldgen-link.ts`), and `@arcward/sim` (`packages/sim/src/worker.ts`, `packages/sim/src/core/world.ts`) already support subsequent live `setRing` and `setTime` messages without restarting workers.
   - Identified two subtle integration constraints in `apps/web`:
     1. `apps/web/src/integration/shader-debug-overlay.ts` already binds keys `1`–`4` when `?flags=shader-debug` is active, requiring precedence/focus/modal guards on the `1`–`9` preset hotkeys.
     2. `apps/web/src/app.ts` (`sim.on('view')`) and `apps/web/src/flags/ui-onboarding-and-privacy.ts` (`setTimeOfDay`) capture the initial `spec` closure, so live `setRing` must update the active `App` spec/address state and notify subscribers (parallel to `onQualityChange`).
2. Authored [`docs/tasks/instant-class-switch.md`](../tasks/instant-class-switch.md) cleanly scoped as a 2-PR handoff (`packages/ui` PR 1/2 -> `apps/web` PR 2/2) behind `?flags=instant-class-switch`.

## Checks

- `node tools/check/src/cli.ts`
- `pnpm -s tasks`
- `pnpm exec biome check .`
