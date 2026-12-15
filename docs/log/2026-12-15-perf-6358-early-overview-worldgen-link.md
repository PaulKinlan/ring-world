# 2026-12-15 — Early overview dispatch in `worldgen-link.ts` on `setRing` (`#6358`)

- **Role:** `[antigravity m4-mcp-key]`
- **Issue:** `#6358`
- **Branch:** `antigravity/perf-6358-early-overview-worldgen-link`
- **Base:** `origin/main@84916c09b`

## Problem (`#5374` Cold-Boot Critical Path Audit)

On bare `/` cold boots, `app.ts` sends `setRing` to the render worker right after `init` (`~853 ms`), while `Renderer.#runSetup()` compiles WebGPU device + pass shaders (`~830 ms` until `first-frame: 1683 ms`). Because `apps/web/src/integration/worldgen-link.ts` suppresses `requestOverview()` whenever `overviewTakers.length === 0` (`onPasses` has not fired yet), all `gen0..3` worldgen workers sit idle for `~830 ms`, then `genOverview` (`OVERVIEW_PRIORITY = -1e9`) runs after first frame right ahead of L12 spawn terrain tiles.

## Plan

- Track sky overview opt-in flags on `onInit` (`atmo-hifi`, `render-hifi`, `render-sky`, `horizon-skirt`, `hifi-sky`) and dispatch `requestOverview(spec, key)` immediately in `setRing` / `onInit` when both `pool` and `spec` exist.
- Cache completed/in-flight overview bands cleanly so `onPasses` immediately uploads arrived bands on Frame 1 with zero duplicate `genOverview` jobs, and cancel cleanly on ring switches or when `onPasses` confirms zero overview takers.
- Add unit tests in `apps/web/src/integration/worldgen-link.test.ts` and keep `worldgen-link.ts` within its LOC budget.
