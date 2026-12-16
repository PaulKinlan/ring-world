# Session Log — 2026-12-16 — `web(system-space): modularize 1,693-LOC system-space/boot.ts`

- **Task:** `#6986` (`Refs #5374`)
- **Branch:** `antigravity/web-system-space-boot-split-6986` (`origin/main` @ `8a633b249`)
- **Author:** `[antigravity worker]`

## What changed

Modularized `apps/web/src/system-space/boot.ts` (`1,693` LOC) into cohesive, strictly acyclic submodules under `apps/web/src/system-space/boot/`:

- `apps/web/src/system-space/boot/types.ts` (`220` LOC): public constants (`SYSTEM_SPACE_TOGGLE_KEY`, `SYSTEM_SPACE_RENDER_EVENT`, `SYSTEM_SPACE_POLL_MS`, `SYSTEM_SPACE_STEP_S`, `SYSTEM_SPACE_V3_STYLE_ID`), interfaces (`AttachSystemSpaceOptions`, `SystemSpaceOrbitalInput`, `SystemSpaceOrbitalTelemetry`, `SystemSpaceController`), internal state/handle types (`SystemSpaceAppHandle`, `SystemSpaceBootState`), and safe utility helpers (`safeCall`, `safeRingKey`, `safeRimPorts`, `safeDispatchEvent`, `defaultStorage`, `isReducedMotion`).
- `apps/web/src/system-space/boot/ui.ts` (`244` LOC): `SYSTEM_SPACE_V3_CSS` (preserving `.aw-clean` / `html.aw-clean` / `body.aw-clean` `display: none` rules, responsive layout, and `forced-colors` guards), refcounted style mount/release (`acquireV3Styles`, `releaseV3Styles`), and in-dialog strip DOM builder/sync (`syncV3DialogStrip`).
- `apps/web/src/system-space/boot/kinematics.ts` (`336` LOC): star-centered orbital math (`starOrbitDistanceForRing`, `computeStarPosInto`, `computeRingCenterAndAxisInto`, `computeStarVelInto`, `computeOrbitalBasisInto`, `smootherstep01`, `computeSafeInterRingSpawn`), hotkey guard (`shouldIgnoreSystemSpaceHotkey`), pose reader (`readPose`), and keyboard orbital control sync/reset helpers (`clearOrbitalControls`, `syncKeyboardOrbitalControls`).
- `apps/web/src/system-space/boot/telemetry.ts` (`240` LOC): `createSystemSpaceTelemetry` handling `computeJumpSequence`, `emitUi` (render snapshot + chart panel dispatch + strip sync), and `getOrbitalTelemetry`.
- `apps/web/src/system-space/boot/flight.ts` (`506` LOC): `createSystemSpaceFlight` handling rim-launch/reveal/return phase integration (`stepFlight`, `startLoop`, `stopLoop`, `restorePreLaunchMode`), rim port targeting (`selectPort`, `launchFromRimPort`, `returnToRimPort`), `setOrbitalControls`, and `jumpToSystem`.
- `apps/web/src/system-space/boot/events.ts` (`299` LOC): `attachSystemSpaceListeners` registering `keydown`/`keyup`/`blur`, chart ready/action events, `SYSTEM_SPACE_CRAFT_ENVELOPE_EVENT`, `app.onRingChange`, interval polling (`pollMs`), and complete `stop()` teardown.
- `apps/web/src/system-space/boot.ts` (`187` LOC): `11` total runtime exports (`10` re-exported constants/helpers + `attachSystemSpace`) and `4` TypeScript interfaces preserved identically.
- `apps/web/src/system-space/boot/barrel.test.ts` (`71` LOC): locks exact runtime export keys (`11` symbols), `<= 600` LOC ceiling across `boot.ts` and all `boot/*.ts` modules, and acyclic import DAG.
- `tools/check/src/ratchets/god-files-allowlist.json`: removed `"apps/web/src/system-space/boot.ts": 1693` (`-1,693` cap LOC).

## Line counts (`wc -l`)

| File | LOC |
| --- | --- |
| `apps/web/src/system-space/boot.ts` | `187` |
| `apps/web/src/system-space/boot/flight.ts` | `506` |
| `apps/web/src/system-space/boot/kinematics.ts` | `336` |
| `apps/web/src/system-space/boot/events.ts` | `299` |
| `apps/web/src/system-space/boot/ui.ts` | `244` |
| `apps/web/src/system-space/boot/telemetry.ts` | `240` |
| `apps/web/src/system-space/boot/types.ts` | `220` |
| `apps/web/src/system-space/boot/barrel.test.ts` | `71` |

## Checks

- `pnpm exec biome check --write apps/web/src/system-space/boot.ts apps/web/src/system-space/boot`: passed (`Checked 8 files`).
- `pnpm --filter @arcward/web exec tsc --noEmit`: passed.
- `pnpm --filter @arcward/web exec vitest run --project node src/system-space/ src/flags/clean-view-coverage.test.ts`: passed (`4` test files, `16` tests).
- Stage-1 (`env -u CI pnpm check --strict --browser=none`): `pnpm check passed on 30e3cf7f2 in 38 s` (`24/24` repo checks in `4.1 s`, `@arcward/tool-check` + `@arcward/web` build/typecheck/lint/`489/489` test files / `2,953/2,953` tests in `33.6 s`, `bundle-budget: passed`).
- Stage-2 (`origin/main @ 8a633b249` merged): full browser `env -u CI pnpm check` executed on the final PR head (`pnpm check passed on <short sha>` recorded on PR #6992).
