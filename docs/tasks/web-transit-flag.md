---
id: web-transit-flag
title: "Lazy ?flags=transit end-to-end ring transit web boot & HUD bridge"
milestone: M4
wave: 18
package: apps/web
owns:
  - docs/tasks/web-transit-flag.md
  - apps/web/src/flags/transit.ts
  - apps/web/src/flags/transit.test.ts
  - apps/web/src/flags/transit.browser.test.ts
  - apps/web/src/transit/**
  - apps/web/src/workers/render.ts          # minimal attachTransitRideRenderBridge MessagePort hook
  - docs/log/2026-12-09-web-transit-flag.md
depends_on:
  - app-shell
  - worldgen-transit
  - sim-transit
  - ui-transit-overlay
  - render-transit-ride
critical_path: false
size: M
design:
  - 05-architecture.md
  - 13-fast-travel.md
  - 24-streaming-and-lod.md
  - 30-accessibility.md
---

## Goal

Wire the Wave M4-A **Under-Floor Tube & Rim-Wall Transit** experience end-to-end in `@arcward/web` behind `?flags=transit` (`OFF` by default, zero default-page bundle bytes, zero DOM mutations, and zero CPU cost when the flag is absent), bridging:

- `@arcward/worldgen` deterministic station/route topology (`worldgen-transit`, `#1262`).
- `sim-transit` discovery, compressed `8–22 s` ring transit kinematics, rim-wall anti-spinward weightlessness (`0.00 g`), and WCAG 2.2 AA safe shadow-square flicker gating (`#1303`).
- `ui-transit-overlay` dormant station selector `<dialog>`, repair/board/abort controls, and live ride HUD via `document` `CustomEvent` bridge (`#1322`).
- Collision-free guarded `KeyZ` shortcut (respecting open `<dialog>`, editable text controls, modifiers, repeat, and `.aw-clean`), live ring-class switch cleanup (`app.onRingChange`), and `app.sim` `teleport` trajectory execution during compressed rides.

## Consumes

- `TRANSIT_FLAG`, `getTransitLayout`, `stationById`, `stationsNear`, `findTransitRoute`, `TransitStation`, `TransitRoute`, `TransitSegmentState` from `@arcward/worldgen`.
- `App`, `AppRingUpdate`, `LiveViewPose` from `apps/web/src/app.ts` and shared guards from `apps/web/src/keyboard-guards.ts`.
- Plane-data `arcward:transit-ride`, `arcward:transit-ride-ready`, and `arcward:transit-ride-action` event protocol matching `ui-transit-overlay` (`#1322`).

## Produces

- `apps/web/src/flags/transit.ts`: thin lazy-import `FeatureFlag` (`name: 'transit'`, `task: 'web-transit-flag'`) dynamically loading `apps/web/src/transit/boot.ts` only when `?flags=transit` is active.
- `apps/web/src/transit/contract.ts`: temporary local mirror of `sim-transit` / `ui-transit-overlay` event & telemetry helpers until `#1327` and `#1328` merge onto `main`.
- `apps/web/src/transit/boot.ts`: `attachTransitBoot(app, opts)` managing proximity discovery, nearest/selected route previews, `KeyZ` toggle, repair/board/abort actions, compressed ride trajectory stepping (`app.sim.send({ type: 'teleport', ... })`), WCAG `<= 2.5 Hz` (`<= 1.5 Hz` reduced motion) flicker clamping, `onRingChange` reset, and clean teardown.
- `apps/web/src/transit/transit.test.ts` and `apps/web/src/flags/transit.test.ts`: deterministic unit & integration tests (zero raw `performance.now()`, using `@arcward/perfkit` `measureBudget`).

## Steps

1. Stage lazy `flags/transit.ts` and `transit/boot.ts` against live `@arcward/worldgen` (`stationsNear`, `findTransitRoute`) with isolated local mirrors for `#1327`/`#1328` while those upstream PRs finish CI/review.
2. Verify discovery proximity unlocks, segment repair, compressed ride progress & arrival `teleport`, WCAG flicker clamping, `KeyZ` keyboard guards, `prefers-reduced-motion`, ring switch isolation, and `measureBudget` CPU cost (`<= 0.15 ms` per poll/step).
3. Once `sim-transit` (`PR #1327`), `ui-transit-overlay` (`PR #1328`), and `render-transit-ride` (`PR #1341`) land on `main`, swap temporary mirrors for direct workspace imports (`@arcward/sim`, `@arcward/ui`, `@arcward/render`), run headless Chromium verification, and mark Ready.

## Definition of done

- Default `/` boot pays zero extra static imports, zero DOM nodes, and zero timers from `transit/**`.
- `?flags=transit` discovers nearby stations, repairs degraded/broken hops, previews & rides routes in `8–22 s` compressed time, clamps shadow flicker strictly `< 3 Hz`, handles `KeyZ` cleanly with full guards, and resets on `updateRing` / `stop()`.
- `biome check`, `@arcward/web` Node & Chromium tests, `node tools/check/src/cli.ts`, `turbo typecheck lint --affected`, and `@arcward/web build` pass.

## Out of scope

- Route topology generation (`worldgen-transit`, `#1262`).
- Low-level sim ECS system internals (`sim-transit`, `#1303`), UI panel DOM implementation (`ui-transit-overlay`, `#1322`), or GPU pass implementation (`render-transit-ride`, `#1334`).
