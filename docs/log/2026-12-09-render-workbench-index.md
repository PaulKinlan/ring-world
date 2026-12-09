# 2026-12-09 — Render Workbench Gallery (`packages/render/workbench/index.html`)

- **Tool / model:** `[antigravity gemini-flash-next]` (`@render-post`)
- **Branch:** `antigravity/feat-render-workbench-index`
- **Scope:** Strictly additive `packages/render/workbench/index.html` + `docs/log/2026-12-09-render-workbench-index.md` (`0` edits to `packages/render/src/**`, `packages/core`, `pnpm-lock.yaml`, or `PR #1503` files).

## Summary

Added a standalone dark-mode gallery landing page at `packages/render/workbench/index.html` indexing all 22 `@arcward/render` WebGPU workbenches across 4 milestone groups:

- **M1 · Core (4):** `core.html`, `sky.html`, `terrain.html`, `atmosphere.html`
- **M1.5 · Hi-Fi Look (12):** `hifi.html`, `atmosphere-hifi.html`, `shadows.html`, `ambient.html`, `groundcover.html`, `trees.html`, `water.html`, `waterfalls.html`, `clouds.html`, `reflections.html`, `resolve.html`, `post.html`
- **M2 · Craft & Models (2):** `digging.html`, `models.html`
- **M3–M4 · Living Ring & Caves (4, `PR #1503`):** `fauna.html`, `weather.html`, `building.html`, `caves-lighting.html`

Includes client-side milestone group filters, search filter (`textContent`), `?quality=high` and `?hud=0` launch-param toggles, WCAG keyboard focus rings, and `prefers-reduced-motion` support.

## Verification

- `pnpm exec biome check packages/render/workbench/index.html` & `node tools/check/src/cli.ts`: PASS.
- Headless Chromium via Vite (`1280×800`, `0` console/page errors): verified `22` cards rendered, all `18` workbench targets currently on `origin/main` resolve cleanly (`HTTP 200`), the `4` M3–M4 cards match `PR #1503` targets (`./fauna.html`, `./weather.html`, `./building.html`, `./caves-lighting.html`), search/filter buttons update visible card counts (`All=22`, `M3–M4=4`, search `"fauna"=1`), `?quality=high` + `?hud=0` toggles append query params to links, and inspected rendered screenshot visually.
