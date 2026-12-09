# 2026-12-09: M2–M6 HUD panels batch 3 guards (final batch)

Tool: `[antigravity opus-5.5-high]`, swarm worker `player-controller`, with two helpers in
their own worktrees (`ui-batch3-1`: cairns and transit-ride; `ui-batch3-2`: echo-stones and
artifacts). I reviewed each helper commit and cherry-picked it onto this branch.
Branch: `antigravity/fix-ui-m2-m6-panels-batch3-guards`, from `origin/main@0ddce121`.

This is the last of the three batches of `@arcward/ui` panel hardening (batch 1:
`fix-ui-m2-m6-panels-batch1-guards`, batch 2: `fix-ui-m2-m6-panels-batch2-guards`).

## Scope

`packages/ui/src/panels/{chord-arc,thermals,universe-chart,cairns,transit-ride,echo-stones,artifacts}/`.
Not touched: any `public.ts` (`#2101` adds those), `packages/ui/src/index.ts`,
`packages/core`, `pnpm-lock.yaml`, `.github/`.

## What every panel now does

- **Normalizers.** They reject arrays and non-objects and read only own keys
  (`Object.hasOwn`), so keys inherited from a polluted prototype never reach the HUD.
  NaN/Infinity get safe fallbacks, and `-0` becomes `0`, so no HUD shows `NaN` or `-0`.
  Valid finite input comes out unchanged, and each panel's tests check that. Normalizing
  an already-normalized detail gives the same result, so `applySnapshot` can safely
  re-normalize.
- **Direct `applySnapshot`.** It goes through the same normalizer as the document event,
  so null, arrays and NaN from direct callers are handled too.
- **Formatters and SVG builders** accept null, non-number and non-finite input. Paths
  never contain `NaN`, and the first drawn point is always an `M` command.
- **Handlers** check `destroyed`. `destroy()` can be called twice, puts the host back in
  its dormant state (hidden, no child nodes) and resets cached keys.
- **Dialogs.**
  - `showModal()`/`close()` are wrapped in try/catch, with the `open` attribute as the
    fallback.
  - `aria-modal="true"` is set only when `showModal()` succeeds, and it is removed on
    close and on the fallback path.
  - No panel queries the DOM with `[aria-modal]` or runs a `pointermove` query (`#5106`).
  - The close functions keep main's focus behaviour: focus is only restored if the panel
    opened the dialog, so the `#5142` focus theft cannot happen.
- **Events.** Host-dispatched READY and action events are wrapped in try/catch, so a
  listener that throws cannot break mount or a click.
- **CSS.** `:focus-visible` on all controls, plus `@media (forced-colors: active)` rules
  for focus outlines, buttons, bars and badges. Animations already respect
  `prefers-reduced-motion`.
- **Not used anywhere:** `innerHTML`, `outerHTML`, `insertAdjacentHTML`, and raw
  `performance.now()` in tests.

## Per panel

- **chord-arc:** prototype-safe normalizer and `-0` folding. `buildChordArcSvgPath` skips
  NaN points and needs at least 2 drawn points. `formatChordReadinessLine(null)` returns
  `'Chord drive offline'`. Forced-colors rules for buttons and focus.
- **thermals:** prototype-safe normalizer. Optional magnitudes are capped at `1e9`, so
  `toFixed()` never switches to exponent notation. `aria-valuenow` reads `0.0` (never
  `-0.0`) inside the calm deadband. `destroy()` now also empties and hides the host;
  before, the DOM stayed visible.
- **universe-chart:**
  - Systems are deduplicated by id (the first entry wins) and capped at
    `MAX_UNIVERSE_SYSTEMS = 512`. `statusMessage` is capped at 500 characters.
    Magnitudes are capped at `1e9`.
  - `renderUniverseChartSvg` survives non-array input and NaN coordinates.
  - New `:focus-visible` and forced-colors focus and disabled rules (it had none).
- **cairns** (from `ui-batch3-1`):
  - New `normalizeSignalCairnsPanelDetail`/`normalizeUiCairnItem`/`formatPatinaPercent`.
  - Items without an id or a finite `pos` are dropped.
  - `select` changes are checked against the allowed lists.
  - A non-finite `arrowDeg` is treated as 0.
- **transit-ride** (from `ui-batch3-1`): own-key normalizer; `finiteNonNeg`/`finiteCount`
  helpers. `formatTransitDistanceKm(-0)` now prints `0 km` (it printed `-0 km`).
  `svg.ts` filters out invalid segment states.
- **echo-stones and artifacts** (from `ui-batch3-2`):
  - Prototype-safe normalizers and null-safe formatters.
  - Artifacts gets an `isComposing` guard on its keydown handler; echo-stones has no
    keydown handler.
  - Both restore focus by looking inside shadow roots (`deepActiveElement`).
  - Projected markers with a non-finite position are hidden.

## Verification

- `pnpm --filter @arcward/ui exec vitest run` (Node + `chromium-isolated`): `92/92` files,
  `417/417` tests PASS.
- `npx biome check packages/ui` (191 files, 0 fixes), `pnpm --filter @arcward/ui typecheck`
  and `node tools/check/src/cli.ts`: PASS.
- `@arcward/web`: `tsc --noEmit` PASS, Node Vitest `122/122` files (`582/582`) PASS,
  `build` PASS.
- A merge with the latest `origin/main` has no conflicts.

## Behaviour changes to note

All of these affect invalid input only:

- Duplicate universe system ids collapse to the first entry.
- Charts are capped at 512 systems and status text at 500 characters.
- Cairn items without a finite position are dropped.
- Thermals `destroy()` now leaves the host empty and hidden, as the other panels already
  did.
