# 2026-12-09 — `ui-script-decoder` (Wave M4-D, #1297)

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Branch / PR:** `antigravity/feat-ui-script-decoder`
- **Issue:** Closes #1297 (Refs #1266 `worldgen-lore`)
- **Task spec:** `docs/tasks/ui-script-decoder.md`

## What changed

- Added `docs/tasks/ui-script-decoder.md` defining Wave M4-D `packages/ui/src/panels/script-decoder/**` ownership, budgets, and definition of done.
- Implemented `packages/ui/src/panels/script-decoder/types.ts` (376 lines):
  - Layer-6-compliant plain-data contracts mirroring `worldgen-lore`'s 24 closed concepts (`UI_LORE_CONCEPT_IDS`), 4 builder style families (`monolith`, `lattice`, `terraced`, `radial`), deterministic stroke descriptors (`line`, `arc`, `dot`), decoded token lists, inscriptions, and ring history events (`UiHistoryEvent`), with zero `@arcward/worldgen` or `@arcward/sim` imports.
  - Event contract constants (`SCRIPT_DECODER_EVENT`, `SCRIPT_DECODER_READY_EVENT`, `SCRIPT_DECODER_ACTION_EVENT`) and defensive normalization/clamping (`sanitizeBuilderGlyph`, `normalizeScriptDecoderDetail`, `formatScriptHistoryAge`, `formatScriptBearing`).
- Implemented `packages/ui/src/panels/script-decoder/svg.ts` (128 lines):
  - Deterministic zero-`innerHTML` `<svg>` glyph renderer using `document.createElementNS('http://www.w3.org/2000/svg', ...)` with clamped coordinates in `[0, 1]^2`, filtered non-finite/zero-radius strokes, `arc` to SVG path conversion (`buildGlyphArcPath`), and `undecoded` vs. `decoded` styling.
- Implemented `packages/ui/src/panels/script-decoder/panel.ts` (729 lines):
  - Strictly dormant panel (`id: 'script-decoder'`, `area: 'bottom-left'`, `order: 70`): starts `host.hidden = true` with zero DOM children, zero `<style>` injection, and zero per-frame work until activated by `SCRIPT_DECODER_EVENT`.
  - Accessible `<dialog>` modal with launcher pill (`Decoder · decoded/24`), filter tabs (`All`, `Decoded`, `Locked`), 24-glyph lexicon grid with SVG previews, detail inspector, site inscriptions (`[?]` masked vs. decoded tokens + `Inspect Site` action), and ring history timeline.
  - Full `.aw-ui button.aw-decoder-*` CSS specificity above `.aw-ui button`, `.aw-clean` suppression, `forced-colors: active`, `prefers-reduced-motion`, `aria-live="polite"` notifications, zero free-text inputs, and Escape focus restoration.
- Added additive alphabetical re-exports in `packages/ui/src/index.ts`.
- Added Node (`packages/ui/src/panels/script-decoder/script-decoder.test.ts`) and Chromium (`packages/ui/src/panels/script-decoder/script-decoder.browser.test.ts`) test suites using `@arcward/perfkit` `measureBudget`.

## Measurements & Verification (`antigravity/feat-ui-script-decoder` on `origin/main@91baade5`)

- `pnpm --filter @arcward/ui lint` (`biome check .`, 131 files): **PASS** (`0` issues)
- `pnpm --filter @arcward/ui typecheck`: **PASS**
- `pnpm --filter @arcward/ui exec vitest run --project node`: **26/26 files (114/114 tests) PASS** (`510 ms`)
- `node tools/check/src/cli.ts`: **PASS** (layers, imports, determinism, task files, wgsl, lockfile, decisions)
- `pnpm --filter @arcward/web build`: **PASS** (`522` modules transformed, `434 ms`)
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/panels/script-decoder/script-decoder.browser.test.ts src/mount.browser.test.ts src/layout-overlap.browser.test.ts`: **3/3 files (27/27 tests) PASS (`5.83 s`)**:
  - `layout-overlap.browser.test.ts`: **3/3 PASS** (`36 ms`)
  - `script-decoder.browser.test.ts`: **2/2 PASS** (`473 ms`) — `measureBudget`: `dormant = 0.00002 ms` (budget `0.010 ms`), `active = 0.00034 ms` (budget `0.150 ms`)
  - `mount.browser.test.ts`: **22/22 PASS** (`4020 ms`) — `ui panel script-decoder: raw=0.0001 ms, norm=0.0001 ms/frame`
