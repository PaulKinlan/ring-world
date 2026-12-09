# 2026-12-09 — Perf #2080: Expose `hasReadOnlyDepth` on `SharedColorPass` / `ColorPassCoalescer`

- **Tool / Model:** `[antigravity gemini-flash-next]` (swarm worker `render-terrain`)
- **Closes:** `#2080` (discovered during `#1982` / `PR #1985`, `Refs #736`)
- **Branch:** `antigravity/perf-2080-readonly-depth-coalesce` (from `origin/main@feda7b80`)

## Motivation
- `AtmospherePass` (`order = 300`, `depthReadOnly: true`) and read-only-depth opaque passes leave `ctx.sharedColorPass` open with `hasDepth: true`.
- Because `SharedColorPass` did not distinguish `depthReadOnly: true` from writable depth (`WaterPass`), downstream passes checking `if (shared && !shared.hasDepth)` forced a full-res `rgba16float` TBDR store+load barrier (`~0.45–0.90 ms` on Apple Metal 3).

## Status
In progress — extending `SharedColorPass` / `ColorPassCoalescer` (`hifi-hooks.ts`, `coalesce.ts`, `coalesce.test.ts`) and wiring non-conflicting post-atmosphere pass opt-ins (`0` edits to `packages/core`, `renderer.browser.test.ts`, `atmosphere/`, `waterfalls/`, or `pnpm-lock.yaml`).
