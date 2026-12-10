# 2026-12-10 — fix(ui/ring-picker): preserve /w/ shared worlds & O'Neill overrides on tour/class nav, fix orrery width/overflow & tour guards

Tool/model: `antigravity gemini-4-neon` (`m2-world`)

## What was found

Auditing the bare-`/` Ring Picker panel (`packages/ui/src/panels/ring-picker/`):

1. **Shared-world `/w/` & O'Neill override loss in `panel.ts`:**
   - Guided Tour `Ground`/`Arch` view buttons built a fresh `WorldAddress` containing only `ring` and `{ ringClass }`, silently wiping `shared` (kicking shared-world explorers out of `/w/<ring>`), `gen`, and O'Neill / custom ring overrides (`ends=caps`, `bands=6`, etc.).
   - Guided Tour `Prev`/`Next` preset stepping and the Class `<select>` navigation fallback wiped `shared` and `gen`.
   - `fillOptions()` assumed `api.presets` contained only valid preset objects and `go`/`goTour` called `.location.assign()` without optional chaining.
2. **Angular carry-over, extreme-radius antipode overflow & formatter guards in `orrery.ts`:**
   - `formatArchAngularWidth(0.99999)` formatted `"60.0'"` instead of `"1.0°"` and `formatArchAngularWidth(59.96 / 3600)` formatted `"60.0\""` instead of `"1.0'"`.
   - `refDistM = chordDistanceM ?? 2 * R` overflowed `2 * R -> Infinity` at `R = 1.5e308`, falsely reporting `0°` antipode width instead of computing the finite ratio `(widthM / R) * 0.25`.
   - Custom `formatDist` returning a non-string or blank string leaked `"undefined"` or blank distance text into `summary`, and non-array `look` was indexed without `Array.isArray`.
3. **Tour helper edge cases in `tour.ts`:**
   - `formatTourPath` unconditionally appended `&tour=1` even if `tour=` was already present or a `#hash` fragment existed.
   - `adjacentTourPreset` could produce negative array indices for multi-step negative or `NaN` runtime deltas, and `detectTourView` / `tourStepLabel` did not guard non-array `look` or nullish `ringClass`.

## What was changed

- `packages/ui/src/panels/ring-picker/panel.ts`: preserved `shared`, `gen`, and `overrides` on Tour view switches; preserved `shared` and `gen` on Tour preset steps and Class dropdown navigation fallback; guarded `api.presets`, `state.address`, and `.location?.assign`.
- `packages/ui/src/panels/ring-picker/orrery.ts`: promoted `>= 59.95` arcmin/arcsec cleanly in `formatArchAngularWidth`, computed overflow-safe `(widthM / R) * 0.25` antipode angular width, guarded non-array `look` and blank/non-string `formatDist`.
- `packages/ui/src/panels/ring-picker/tour.ts`: normalized `tour=1` before any `#hash` fragment in `formatTourPath`, normalized negative/non-finite `delta` in `adjacentTourPreset`, and guarded `detectTourView` / `tourStepLabel`.
- `packages/ui/src/panels/ring-picker/{orrery,tour,panel}.test.ts`: added unit regression tests covering all fixes.

## Verification

- `./node_modules/.bin/biome check packages/ui/src/panels/ring-picker/`: 0 issues.
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: 0 errors.
- `node tools/check/src/cli.ts`: 17/17 PASS.
- `./node_modules/.bin/vitest run --root packages/ui --project node`: full `@arcward/ui` Node suite PASS.
- `./node_modules/.bin/vitest run --root packages/ui --project chromium-isolated src/panels/ring-picker/panel.browser.test.ts`: real Chromium PASS.
