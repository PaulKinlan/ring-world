# 2026-12-09 — Fix `main`-red `tools/check` `pr-quality-guards` Failures (`7e30ef12`)

**Tool / Model:** Antigravity (`light`, `gemini-4-neon-high`)
**Branch:** `antigravity/fix-main-red-pr-quality-guards`

## Summary

Resolved all 18 `node tools/check/src/cli.ts` (`pr-quality-guards`) regressions introduced on `main` (`7e30ef12`) after externally merged PRs `#3093`, `#3147`, `#3148`, and `#3150`:

1. [`packages/render/src/upper-sprites/pass.ts`](../../packages/render/src/upper-sprites/pass.ts) (`7` errors):
   - Removed 6 raw `performance.now()` calls inside `encode()` (preserving the `lastEncodeCpuMs` field for existing callers/tests).
   - Upgraded coalesced and standalone `beginRenderPass` paths to 5-arg `applySharedColorViewport(..., targetW, targetH, ctx.width, ctx.height)`, nested `try { rp?.end(); } finally { ... }` view cleanup, and `!ctx.frameUniforms` / `beginRenderPass` guards.
2. [`apps/web/src/ring-minimap/boot.ts`](../../apps/web/src/ring-minimap/boot.ts) (`4` errors):
   - Matched `(0,2,0)` `:hover` specificity for `.aw-rm-trigger`, `.aw-rm-zoom-btn`, and `.aw-rm-copy-btn` with `ButtonFace`/`ButtonText` inside `@media (forced-colors: active)`, and added `:focus-visible` outlines using `Highlight`.
3. [`apps/web/src/ringworld-flight/tools-dock.ts`](../../apps/web/src/ringworld-flight/tools-dock.ts) (`6` errors):
   - Split container (`Canvas`/`CanvasText`) vs interactive button (`ButtonFace`/`ButtonText`) rules inside `@media (forced-colors: active)`, matched `:hover` and `.aw-rf-tool-toggle[data-active="true"]` specificity (`Highlight`/`HighlightText`), and added `:focus-visible` outlines using `Highlight`.
4. [`apps/web/src/soaring-hud/boot.ts`](../../apps/web/src/soaring-hud/boot.ts) (`1` error):
   - Matched `.aw-sh-unit-btn:hover` specificity with `ButtonFace`/`ButtonText` inside `@media (forced-colors: active)` and added `:focus-visible` outlines using `Highlight`.

## Verification

- `node tools/check/src/cli.ts`: **`17/17` guards PASS**.
- `biome check` (`4/4` touched `.ts` files): **PASS** (`0` diagnostics).
- `tsc --noEmit` (`@arcward/render` + `@arcward/web`): **PASS** (`0` errors).
- `vitest --project node` on `upper-sprites`, `ring-minimap`, `ringworld-flight`, `soaring-hud`: **PASS**.
- `pnpm --filter @arcward/web run build`: **PASS**.
- `#8544` IP cleanliness grep on diff: **`IP_CLEAN`**.
