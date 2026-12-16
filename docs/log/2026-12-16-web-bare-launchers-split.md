# 2026-12-16 — Modularize `apps/web/src/skeleton/bare-launchers.ts` (#7108, Refs #5374)

- **Owner:** `[antigravity worker]`
- **Task:** #7108 (`Refs #5374`)

## Changes

Split `apps/web/src/skeleton/bare-launchers.ts` (`1,427` LOC) into acyclic, cohesive `<= 600` LOC submodules under `apps/web/src/skeleton/bare-launchers/`, preserving byte-identical `BARE_LAUNCHER_CSS` (Clean View & CSS strip targets), zero static eager imports of heavy packages or feature boots, and 100% export parity:

- `apps/web/src/skeleton/bare-launchers/types.ts` — shared constants (`BARE_TOOL_HINTS`, `CRAFT_TIER_LIST`, `AUTOPILOT_QUICK_MODES`, `DOCK_TOOLS`), public types/interfaces, and internal `BareLauncherRuntimeState`.
- `apps/web/src/skeleton/bare-launchers/loaders.ts` — dynamic on-demand feature module loaders (`flight-autopilot`, `craft`, `digging`, `world-markings`, `building`) and telemetry/port helpers.
- `apps/web/src/skeleton/bare-launchers/dom.ts` — DOM launcher strip mounting, lazy `wireRadioGroup` attachment, UI sync, and DOM teardown.
- `apps/web/src/skeleton/bare-launchers/launch-actions.ts` — per-tool lazy load and activation flows (`launchFlightAutopilot`, `launchCraft`, `launchDigging`, `launchWorldMarkings`, `launchBuilding`).
- `apps/web/src/skeleton/bare-launchers/controller.ts` — lifecycle controller, Escape/dig keyboard guards, `onRingChange`, `MutationObserver`, and full teardown.
- `apps/web/src/skeleton/bare-launchers.ts` — `<= 600` LOC entry keeping byte-identical `BARE_LAUNCHER_CSS`, `BARE_LAUNCHER_STYLE_ID`, style ref-counting, `attachBareRootLaunchers`, and barrel re-exports.
- `apps/web/src/skeleton/bare-launchers-barrel.test.ts` — structural parity, `<= 600` LOC bound, acyclic import DAG, and zero `performance.now()` regression test.
- `tools/check/src/ratchets/god-files-allowlist.json` — removed `"apps/web/src/skeleton/bare-launchers.ts": 1427` (`-1,427` cap LOC).

## Checks

- Byte-identical `BARE_LAUNCHER_CSS` verified against `origin/main` via `diff`.
- Targeted `@arcward/web` Node tests (`bare-launchers`, `clean-view-coverage`, `initial-preload`, `bundle-diet`, `declarative-boot-ports`, `default-flags`, `css-strip`, `vite.config`): verified 100% pass.
- Full Stage-1 `pnpm check --strict --browser=none` (`0` Chromium): recorded on the PR.
