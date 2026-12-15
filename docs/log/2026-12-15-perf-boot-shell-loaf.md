# 2026-12-15 — Cold-Boot `boot-shell` LoAF & Forced-Style Elimination (#6695)

- **Issue:** #6695 (`Refs #5374`)
- **Branch:** `antigravity/perf-boot-shell-loaf`
- **Owner:** `antigravity m4-bundle`
- **Scope:** `apps/web/src/skeleton/**`, `apps/web/src/boot/**`, `apps/web/src/main.ts`, `apps/web/dev/rolldown-chunks.ts`, `docs/log/2026-12-15-perf-boot-shell-loaf.md`

## Live-Production Baseline (`2593323d3e72`, `https://arcward.app/admin/api`)

- `753 ms` LoAF (`blockingMs=140 ms`): `boot-shell` `import.then` **`189 ms`** + `Scheduler.yield.then` `42 ms`
- `423 ms` LoAF (`blockingMs=115 ms`): `boot-shell` `Scheduler.yield.then` **`153 ms`** + `35 ms` + `21 ms`
- `221 ms` LoAF (`blockingMs=58 ms`): `boot-shell` `Scheduler.yield.then` **`93 ms`**
- `204 ms` LoAF: `boot-shell` `import.then` `40 ms` (`forcedStyleDuration = 24 ms`) + `Scheduler.yield.then` `8 ms` (`forcedStyleDuration = 6 ms`) = **`30 ms` forced synchronous layout**
- `104 ms` LoAF (`blockingMs=54 ms`): `boot-shell` `Scheduler.yield.then` **`103 ms`**
- Non-essential bridges (`web.fauna.start`, `underground_caves.render_bridge`, `onboarding.first_light.start`) still fire on `render.fatal` (`no-adapter`) sessions.

## Investigation & Plan

1. Audit `boot-shell` entry (`main.ts`, `boot/**`, `skeleton/**`, `rolldown-chunks.ts`) to locate every synchronous DOM write + layout read (`getBoundingClientRect`, `clientWidth`, `offsetWidth`, `getComputedStyle`, etc.) causing `forcedStyleDuration`.
2. Trace the `93–189 ms` synchronous `import.then` and `Scheduler.yield.then` bursts in `boot-shell` and split them cleanly across `yieldToMain()` / frame boundaries.
3. Short-circuit non-essential render/gameplay bridges when WebGPU initialization fails (`no-adapter`) or before first paint.
4. Add deterministic unit tests and verify `boot-shell` / `boot-features` gzipped chunk budgets stay flat or smaller.
