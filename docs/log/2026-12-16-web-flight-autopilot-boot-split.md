# Flight-Autopilot Boot Modularization (`#6921`)

- **Date:** 2026-12-16
- **Issue:** `#6921` (`Refs #5374`)
- **Branch:** `antigravity/web-flight-autopilot-boot-split-6921`

## Summary

Split `apps/web/src/flight-autopilot/boot.ts` (previously `1,955` LOC on `tools/check/src/ratchets/god-files-allowlist.json`) into `6` cohesive, acyclic submodules inside `apps/web/src/flight-autopilot/boot/`, keeping `apps/web/src/flight-autopilot/boot.ts` (`185` LOC) preserving every original named export identically (`isFlightAutopilotCleanViewActive`, `FlightAutopilotController`, `AttachFlightAutopilotOptions`, `FLIGHT_AUTOPILOT_CSS`, `attachFlightAutopilot`).

Graduated `"apps/web/src/flight-autopilot/boot.ts": 1955` out of `tools/check/src/ratchets/god-files-allowlist.json` (`-1,955` cap LOC) with zero CSS/forced-colors/a11y regressions and zero `ip-hygiene` hits.

## Module Layout

| File | LOC | Responsibility |
| --- | ---: | --- |
| `apps/web/src/flight-autopilot/boot.ts` | 185 | Public exports & thin controller composition (`attachFlightAutopilot`, `stop()`) |
| `apps/web/src/flight-autopilot/boot/types.ts` | 238 | Public interfaces, state/DOM ref contracts, clean-view/dialog/sampler/yield helpers |
| `apps/web/src/flight-autopilot/boot/styles.ts` | 568 | Verbatim `FLIGHT_AUTOPILOT_CSS` and ref-counted `<style>` mount/teardown |
| `apps/web/src/flight-autopilot/boot/sync-ui.ts` | 187 | DOM telemetry, corridor/envelope/circuit/button ARIA state synchronization |
| `apps/web/src/flight-autopilot/boot/dom.ts` | 378 | Pill launcher & `<dialog>` control panel DOM construction |
| `apps/web/src/flight-autopilot/boot/actions.ts` | 454 | Simulation rAF loop, teleport step, height-sampler preload, preset/circuit/clipboard actions |
| `apps/web/src/flight-autopilot/boot/events.ts` | 260 | Dialog, Escape/hotkey/manual-key, pointer/touch yield, envelope event, and ring-change listeners |
| `apps/web/src/flight-autopilot/boot/barrel.test.ts` | 54 | Export surface lock, `<= 600` LOC guard, and acyclic module DAG check |

## Checks & Measurements

- `pnpm exec biome check --write`: passed
- `pnpm --filter @arcward/web exec tsc --noEmit`: passed (`0` errors)
- `env -u CI pnpm check --strict --browser=none` (Stage 1): passed on `bc13c763a` in `36 s` (`24/24` repo checks in `3.0 s`, `7/7` turbo tasks, `@arcward/web:test:node` `481/481` files / `2,936/2,936` tests incl. `flight-autopilot.test.ts` `15/15` & `boot/barrel.test.ts` `2/2`, `bundle-budget: passed`)
- Full `env -u CI pnpm check` (Stage 2, with `origin/main@2b3a69bd5` merged): verified on PR head commit and recorded in PR check comment
