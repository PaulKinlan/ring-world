# 2026-12-09 — Eliminate `O(N)` per-frame layout thrashing across 5 projected-marker UI overlays (`#1182`)

- **Tool / model:** `[antigravity gemini-4-neon]` (`markings-ui` swarm worker)
- **Branch:** `antigravity/perf-ui-overlay-layout-batch`
- **Issue:** `Closes #1182`

## What was done

Refactored all five 60 Hz projected-marker overlay panels in `@arcward/ui` so DOM text/visibility/attribute mutations, synchronous geometry reads (`offsetWidth`/`offsetHeight`), and CSS `transform` writes run in three strict, zero-allocation phases (**Write -> Batched Read -> Write**) instead of interleaving reads and writes inside the per-marker `for` loop:

1. `packages/ui/src/panels/waypoints/panel.ts` (`MAX_WAYPOINTS = 16`): split `projectAll` into Pass 1 (write), Pass 2 (single batched `offsetWidth`/`offsetHeight` read for dirty slots only), Pass 3 (transform write).
2. `packages/ui/src/panels/cairns/panel.ts` (`MAX_VISIBLE_CAIRN_MARKERS = 12`): split `projectMarkers` into Pass 1 / Pass 2 / Pass 3.
3. `packages/ui/src/panels/artifacts/panel.ts` (`MAX_ARTIFACT_MARKERS = 16`): split `projectMarkers` into Pass 1 / Pass 2 / Pass 3 and fixed the stale-width ordering bug where `offsetWidth`/`offsetHeight` was previously read *before* updating `slot.label` and read a second time after updating `slot.dist`.
4. `packages/ui/src/panels/echo-stones/panel.ts` (`MAX_VISIBLE_ECHO_MARKERS = 8`): split `projectMarkers` into Pass 1 / Pass 2 / Pass 3.
5. `packages/ui/src/panels/survey-callouts/panel.ts` (`MAX_SURVEY_CALLOUTS`): split Pass 1 into Pass 1 (write) + Pass 1b (batched read + `rectScratch` populate) ahead of `resolveCalloutOverlaps` and Pass 3 transforms.
6. `packages/ui/src/panels/waypoints/layout-batch.browser.test.ts`: red -> green Chromium browser regression test proving `0` interleaved `textContent` writes after `offsetWidth` reads across all 5 panels (previously failed with `10` interleaved writes in `cairns`, `12` in `artifacts`, etc.).

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/ui run typecheck`: PASS.
- `pnpm --filter @arcward/ui run lint`: PASS (`114` files, `0` warnings, `0` errors).
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated` across all 6 suites (`waypoints/{panel,layout-batch}`, `cairns`, `artifacts`, `echo-stones`, `survey-callouts`): **6/6 files, 32/32 tests PASS** (`1.69 s`; `artifacts` 12-marker update `0.0004 ms`, `cairns` `0.0073 ms`, `survey-callouts` `8.9 us`).
