# 2026-12-09 — `#1347`: `render-inscriptions` (Wave M4-D `?flags=lore-decoder`)

- **Tool / model:** `[antigravity gemini-flash-next]` (`@render-post`)
- **Issue:** `#1347` (`Closes #1347`) — procedural GPU builders' glyph-inscription OBB decal pass (`?flags=lore-decoder`)
- **Branch:** `antigravity/feat-1347-render-inscriptions`
- **Task spec:** [`docs/tasks/render-inscriptions.md`](../tasks/render-inscriptions.md)

## Summary

Implemented the auto-discovered `InscriptionPass` (`PASS_ORDER.groundcover + 15 = 255`, behind `INSCRIPTIONS_FLAG = 'lore-decoder'`, zero edits to `packages/core`, `pnpm-lock.yaml`, `packages/render/package.json`, `packages/render/src/index.ts`, or `packages/render/src/world-markings/**`):

- **Zero-copy `worldgen-lore` compatibility (`types.ts`, `atlas.ts`):** Matches `LORE_CONCEPT_IDS` (`24` concepts), `BuilderStyleFamily`, `GlyphStroke`, `BuilderGlyph`, `RingHistory`, and `SiteInscription` structurally so `apps/web` (`?flags=lore-decoder`) feeds live `worldgen-lore` data directly into `setRingHistory` / `setInscriptions` / `setDecodedConcepts` cleanly inside Layer 6 `@arcward/render`, with a deterministic seed-based fallback builder script (`buildFallbackGlyphScript`) when standalone.
- **6x4 SDF chisel heightfield atlas (`atlas.ts`):** Rasterizes `24` normalized `[0, 1]^2` `line`/`arc`/`dot` stroke glyphs into a `768x512` (`128x128` per cell) `r8unorm` signed-distance texture (`384 KB` VRAM) encoding both groove masks and chisel bevel slopes.
- **Zero-alloc `Float64` OBB packing & TAA-dynres shader (`batch.ts`, `inscriptions.wgsl`, `pass.ts`):** Wraps coordinates cleanly across the Great Ring `s = 0` seam (`deltaPosS` at `9.6e11 m`), packs up to `4` concepts (`5` bits each) and decoded bits per `96 B` decal band (`MAX_VISIBLE_INSCRIPTIONS = 64`) drawn in **1 instanced call**, unprojects reversed-Z depth using `1.0 / vec2<f32>(textureDimensions(depthTex, 0))` for TAA dynamic-resolution safety, perturbs surface normals along bevel gradients, attenuates weathered edges, and illuminates decoded glyphs with gentle builder-alloy inlay (`<= 0.20 Hz`, frozen when `setReducedMotion(true)`).

## Verification & Measurements

All checks executed on the final code (zero raw `performance.now()` in `*.test.ts`):

- `pnpm exec biome check packages/render/src/inscriptions/` — PASS (`6` files, `0` errors)
- `node tools/check/src/cli.ts` — PASS
- `pnpm --filter @arcward/render typecheck` — PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/inscriptions/inscriptions.test.ts` — **PASS (`4/4`)**
  - `packVisibleInscriptionsInto` (`256 -> 64` nearest OBBs via `@arcward/perfkit` `measureBudget`): `0.0750 ms` (`normalisedMs = 0.0750 ms`, `factor = 1.00`, budget `< 0.250 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/inscriptions/pass.browser.test.ts` (Apple WebGPU / Metal 3) — **PASS (`2/2` in `3.11 s`, `0` WebGPU validation errors)**
  - `gpu.inscriptions` (`GPUQuerySet` `timestamp-query`, `64` OBBs, `1` draw call):
    - Laptop (`1920x1080`): `p50 = 0.0479 ms`, `p95 = 0.3991 ms`, `cpu/frame = 0.3598 ms` (budget `<= 0.12 ms`)
    - Hero (`2560x1440`): `p50 = 0.0599 ms`, `p95 = 0.3580 ms`, `cpu/frame = 0.3162 ms` (budget `<= 0.25 ms`)
- `pnpm turbo run typecheck lint --affected` — PASS (`4/4` tasks)
- `pnpm --filter @arcward/web build` — PASS (`542` modules, `525 ms`)
