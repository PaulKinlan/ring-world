# Log: 2026-12-08 — Pocket Orrery Widget in `ring-picker` (`#177`)

- **Agent:** Antigravity (`hydrogen-l-tf-xhigh`)
- **Issue:** `Closes #177`

## Summary
- Added `packages/ui/src/panels/ring-picker/orrery.ts` (`computeOrreryGeometry`, `formatArchAngularWidth`) computing the ring cross-section observer position, moving day-phase indicator, exact live arch-intercept sightline, chord distance, and apparent arch angular width from existing `UiState` (`ring`, `dayFraction`, `address.look`) with zero core/worker/app edits.
- Added `packages/ui/src/panels/ring-picker/orrery.test.ts` covering great-vs-bishop apparent arch angle ratios, `+90°` chord intersection, rim misses, and daylight phase bounds.
- Mounted a collapsible **Orrery** SVG cross-section inside `packages/ui/src/panels/ring-picker/panel.ts` (`aria-expanded="false"` by default so 740×360 mobile thumb zones stay untouched; pre-allocated SVG elements updated strictly in place on open `ring`/`address`/`dayFraction` changes; zero steady-state allocations and `forced-colors` CSS token safe).
- Added browser regression tests in `packages/ui/src/panels/ring-picker/panel.browser.test.ts`.

## Checks
- `pnpm exec biome check packages/ui/src/panels/ring-picker docs/log/2026-12-08-feat-177-pocket-orrery.md` (`Checked 6 files in 26ms`, 0 fixes)
- `pnpm --filter @arcward/ui run typecheck` (`tsc --noEmit`, 0 errors)
- `pnpm --filter @arcward/ui test -- --run`: **26/26 test files, 143/143 tests PASS in 4.20s** (including Node `orrery.test.ts` 2/2 and `chromium-isolated` `ring-picker/panel.browser.test.ts` 7/7, `a11y.browser.test.ts` 3/3, `mobile-layout.browser.test.ts` 18/18, `mount.browser.test.ts` 16/16; `ring-picker` panel cost `0.0003 ms per frame`, `ui: 0.092 ms per update pass`)
- `node tools/check/src/cli.ts` (`repo checks passed: layers, imports, determinism, task files, wgsl`)
