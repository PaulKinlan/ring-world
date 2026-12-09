---
id: web-fauna-flag
title: "Lazy ?flags=fauna web boot bridging worldgen-fauna, sim-fauna, render-fauna, and audio-fauna"
milestone: M3
wave: 17
package: apps/web
owns:
  - apps/web/src/fauna/**
  - apps/web/src/flags/fauna.ts
  - apps/web/src/flags/fauna.test.ts
depends_on:
  - app-shell
  - worldgen-fauna
critical_path: false
size: M
design:
  - 01-physics-and-scale.md
  - 08-performance-and-observability.md
  - 09-parallel-development.md
  - 12-living-world.md
  - 25-audio.md
  - 30-accessibility.md
---

## Goal

Enable the full Wave M3-B living fauna vertical slice behind `?flags=fauna` (`OFF` by default) in `@arcward/web`, keeping bare `/` pages strictly zero-bundle-overhead, zero-worker-overhead, and zero-allocation:

1. **Lazy flag entry (`apps/web/src/flags/fauna.ts`)**:
   - Auto-discovered by `apps/web/src/skeleton/flags.ts` (`name: 'fauna'`, `task: 'web-fauna-flag'`).
   - Only when `?flags=fauna` is present, `configure(boot)` creates a private `MessageChannel` (`__arcwardFaunaPort`) and transfers `port2` to the render worker cleanly without modifying `@arcward/core`.
   - `apply(app)` dynamically imports `../fauna/boot.ts` and tears everything down cleanly on `stop()`.
2. **Sim, Render & Audio bridge (`apps/web/src/fauna/boot.ts`, `render-bridge.ts`)**:
   - Evaluates active `< 400 m` local fauna around the player camera from `@arcward/worldgen` + `sim-fauna` with preallocated typed arrays (zero per-frame heap churn, `<= 0.50 ms/tick` real budget / `<= 5.0 ms` CI 10× cap).
   - Emits `FaunaRenderBatch` packets over the transferred `MessagePort` and provides composable `attachFaunaRenderBridge(scope, hooks)` for `FaunaPass.setFaunaBatch(...)`.
   - Drives gesture-gated spatial wildlife soundscapes via `audio-fauna` (`gliderPan`, `herdPan`, dawn/dusk `@arcward/light` weighting, air-density/submersion scaling), emits WCAG 2.2 AA `arcward:audio-fauna-cue` accessibility captions, dispatches `arcward:fauna` status updates, and resets cleanly on `app.onRingChange`.

## Note on Upstream Integrations

Until `sim-fauna` (`#1299`), `render-fauna` (`#1304`), and `audio-fauna` (`#1309`) finish merging onto `main`, this task stages compatible isolated contract mirrors inside `apps/web/src/fauna/mirror.ts` while calling live `@arcward/worldgen` and `@arcward/light` APIs directly; once upstream PRs land, `mirror.ts` is deleted and swapped to direct package imports before marking Ready.
