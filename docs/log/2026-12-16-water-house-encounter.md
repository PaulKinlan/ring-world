# Water-House Encounter in Explore (#6499, Refs #6487)

[antigravity worker] Implemented the opt-in solo water-house encounter (`?flags=hero-landmarks,ring-repairs`) in `apps/web/src/ring-repairs/`.

## Baseline (`origin/main@28c12b0a3`)

- Arrival route `/r/sill-weir/fon-bol/21.855,-29.768?t=0.35&look=180,-0.6&alt=1.7&class=small&terrainVersion=2&q=low&flags=hero-landmarks,ring-repairs` sits 900 m along `+s` (`lookYaw = 180°`) from Sill Weir primary solo fault `ls-8` (`Sky Segment #9 (Solo)`).
- Existing `boot.ts` bound `setWaterHouseSite` for the primary Sill Weir keys, emitted `setArtificialRepairs` / `repairArtificialSegment`, and called `nudgeCameraToArch(notice.fault.id)` unconditionally on completion.

## Changes

- [water-house.ts](../../apps/web/src/ring-repairs/water-house.ts): Added the pure encounter state machine matching Sill Weir `ls-8` (`?flags=hero-landmarks,ring-repairs`), blocking `/w/` shared worlds (`isSharedWorldPathname`, `shared: true`, `shared-worlds`) and blocking preview clocks (`viewPreviewing`, `ringRealTime + addressTimeT` while preserving free-clock `?t=0.35`). Models doorway apron proximity outside stone enclosure walls (`WATER_HOUSE_DOOR_OFFSET_S = 4.6 m`), relative approach guidance (`<= 1,600 m` horizon, `<= 320 m` approach), pause/return on leaving early, scan explanation connecting `Sky Segment #9 (Solo)` (`Isolate bus -> Replace emitter -> Rebalance rail -> Restore power`) to the jammed west (`-u`) inlet shutter and collecting race, completion/revisit state transitions, replay URL (`/r/sill-weir/fon-bol/22.745,-29.768?t=0.35&look=180,-0.6&alt=1.7&class=small&terrainVersion=2&flags=hero-landmarks,ring-repairs`), and safe prototype-guarded storage persistence.
- [water-house-ui.ts](../../apps/web/src/ring-repairs/water-house-ui.ts): Added an accessible HUD card hosted in `.aw-area.aw-bottom-left` (falling back to fixed bottom-left) clear of `.aw-p-telemetry-notice` at `768x432`, with `>= 44 px` touch targets, `aria-disabled` focus preservation across cooldowns, keyboard focus transfer to optional `Look at arch` / `Scan inlet` on completion, `role="status"` `aria-live="polite"` nonvisual feedback, `@media (forced-colors: active)`, reduced-motion rules, and Clean View hiding (`0` `innerHTML`, `0` `!important`, `0` `.aw-ui[hidden]`).
- [boot.ts](../../apps/web/src/ring-repairs/boot.ts): Wired the encounter cleanly alongside existing `createRingRepairsController` + `setWaterHouseSite` + `repairArtificialSegment`, kept `Look at arch` strictly optional for the Sill Weir water house (no forced camera nudge on completion), enforced preview-clock gating, and emitted a once-per-completion quiet audio cue via `arcward:world-experience` (`water-house:ls-8`).
- [water-house.test.ts](../../apps/web/src/ring-repairs/water-house.test.ts) & [water-house.browser.test.ts](../../apps/web/src/ring-repairs/water-house.browser.test.ts): Added Node unit and Playwright browser coverage (eligibility, `/w/` block, doorway proximity, early-leave/return, preview clock block, denied storage, duplicate completion events, keyboard & pointer navigation, reload revisit state, `768x432` privacy-card clearance, and Clean View).

## Verification

- Stage 1 (`--browser=none`, `0` Chromium, code commit `cbd3d2950`):
  - `pnpm exec biome check apps/web/src/ring-repairs/`: passed (`9` files clean).
  - `pnpm --filter @arcward/web exec vitest run --project node src/save-registry/stores.test.ts src/ring-repairs/model.test.ts src/ring-repairs/water-house.test.ts`: `3/3` files, `13/13` tests passed (`water-house.test.ts` `4/4`, `model.test.ts` `5/5`, `save-registry/stores.test.ts` `4/4`).
  - `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none`: `pnpm check passed on cbd3d2950 in 32 s` (`repo checks: 3.9 s`, `typecheck/lint/Node tests/build (affected): 27.5 s`, `@arcward/web:test:node`: `478/478` files / `2,916/2,916` tests, `bundle-budget: passed`).
  - `pnpm --filter @arcward/tool-check test`: `31/31` files, `233/233` tests passed.
- Stage 2 (browser/WebGPU checks + hardware verification): pending `[chromium-slot]` grant after Stage-1 verifier audit.
