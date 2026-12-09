---
id: sky-arch-beacons
title: "Ring-wide player presence overlays, sky-arch constellations, and opt-in privacy controls (#170)"
milestone: M2
wave: 13
package: packages/sim
owns:
  - packages/sim/src/presence/**
  - packages/sim/src/index.ts                 # additive re-exports only
  - packages/ui/src/panels/presence/**        # dormant unless ?flags=sky-arch-beacons is active
  - packages/ui/src/index.ts                  # additive re-exports only (presence event constant)
  - apps/web/src/presence/**                  # presence feed adapter, privacy pref store, boot
  - apps/web/src/flags/sky-arch-beacons.ts
  - apps/web/src/flags/sky-arch-beacons.test.ts
  - apps/web/src/flags/sky-arch-beacons.browser.test.ts
depends_on: [survey-pointer, ui-atlas-and-waypoints, app-atlas-store]
critical_path: false
size: M
design:
  - 01-physics-and-scale.md
  - 07-world-addresses.md
  - 21-player-movement-and-camera.md
  - 22-multiplayer.md
  - 30-accessibility.md
  - 32-telemetry-privacy.md
---

## Goal

Render subtle, opt-in **player presence beacons and sky-arch constellations** behind
`?flags=sky-arch-beacons` so explorers can sense where other people are on a ring — both
across nearby horizons and hundreds of millions of kilometres up on the overhead arch —
without breaking natural vistas or exposing real-time stalking coordinates.

In v1 (pre-multiplayer), the clustering, float64 ring-angle math, privacy state machine,
transport-agnostic `PresenceFeed` interface, deterministic preview feed, accessible overlay,
and Survey/Explore jump-to-sector integration land cleanly with **zero `@arcward/core`
changes, zero `mount.ts`/`types.ts` edits, and zero manual Cloudflare Durable Object
provisioning or secrets**. When shared worlds (`/w/<ring>/...`, `22-multiplayer.md`) ship,
the Ring Presence Coordinator Durable Object plugs directly into `PresenceFeed` with no
changes to clustering, projection, or UI.

## Consumes

- `@arcward/core` (read-only, no contract edits):
  - `RingPos`, `RingSpec`, `RingKey`, `deltaPosS`, `floorMod`, `normalisePos`,
    `TILE_BASE_M`.
- `@arcward/address`:
  - `encodeSector`, `formatAddress` (`packages/address/src/index.ts`) for human-readable
    sector names (`tavu-mirel`) and Explore-mode jump addresses.
- `@arcward/ringspec`:
  - `sectorSizeM` (`packages/ringspec/src/key.ts`) for sector-quantised coordinates.
- `@arcward/sim`:
  - `sectorCoordsAt` (`packages/sim/src/survey/arch.ts`) for ring-to-sector coordinate
    mapping.
  - `ringKeyForSpec` (`packages/sim/src/atlas/state.ts`) for per-ring privacy and feed
    scoping.
- `@arcward/obs`:
  - `obs.event`, `obs.count` for `presence.visibility`, `presence.filter`,
    `presence.toggle`, and `presence.jump` (privacy-safe aggregates only; never logs
    coordinates or player tags per `32-telemetry-privacy.md`).
- `@arcward/ui`:
  - `Panel`, `PanelContext`, `PanelInstance`, `discoverPanels` (`packages/ui/src/mount.ts`).
  - `projectRingPosInto`, `ringCircumferenceM`, `ProjectedMarker`, `ViewPose`
    (`packages/ui/src/panels/waypoints/project.ts`) — exact float64 cylindrical projection
    using `deltaPosS` and `2 * sin(theta / 2)^2` so markers work accurately from 10 m to
    300M km on the overhead arch.
  - Adaptive scrim tokens (`packages/ui/src/scrim.ts`).
- `apps/web`:
  - `App` (`app.spec`, `app.readLiveView()`, `app.sim`), `FeatureFlag`
    (`apps/web/src/skeleton/flags.ts`).

## Produces

Recommended 2-PR split so pure float64 clustering/protocol code and accessible browser UI
land cleanly and independently:

### PR 1/2 — Presence protocol, float64 arch math, clustering, and feed interface (`packages/sim`)

Additive exports from `packages/sim/src/index.ts` backed by `packages/sim/src/presence/**`:

- `SKY_ARCH_BEACONS_FLAG = 'sky-arch-beacons'`.
- Types & privacy/rate constants (`packages/sim/src/presence/types.ts`):
  - `PresenceVisibility = 'public' | 'friends' | 'stealth'` (default `'stealth'` until the
    player opts in, per `32-telemetry-privacy.md`).
  - `PresenceActivity = 'walking' | 'gliding' | 'camped' | 'rally'` (closed enum; zero
    free-text status strings per `22-multiplayer.md` MP2).
  - `PresenceDistanceFilter = 'all' | 'arch' | 'regional'`.
  - `PRESENCE_HEARTBEAT_MIN_S = 30`, `PRESENCE_HEARTBEAT_MAX_S = 60`,
    `PRESENCE_STALE_TTL_S = 180`, `MAX_PRESENCE_CLUSTERS = 24`,
    `REGIONAL_FILTER_MAX_M = 500_000`, `ARCH_MIN_PHI_RAD = 0.04` (matching
    `MIN_ARCH_GAZE_PHI_RAD` in `apps/web/src/arch-sightlines/math.ts`),
    `ARCH_CLUSTER_MERGE_PHI_RAD = 0.004`.
  - `PresenceHeartbeat`: coarse sector-level presence record `{ sector: string; sNorm: number; uNorm: number; activity: PresenceActivity; updatedSimS: number; count?: number }` — intentionally omits exact meter-level coordinates unless `activity === 'rally'` (explicit public rally beacon) so global presence never enables real-time stalking.
  - `PresenceCluster`: aggregated renderable beacon `{ id: string; sector: string; count: number; repPos: RingPos; sNorm: number; uNorm: number; phiRad: number; chordDistanceM: number; isOverheadArch: boolean; primaryActivity: PresenceActivity; hasRally: boolean }`.
  - `PresenceFeed`: transport-agnostic subscription interface (`subscribe(onUpdate)`,
    `setVisibility(v)`, `publishHeartbeat(hb)`, `dispose()`), shaped to wrap the future
    Cloudflare Durable Object `RingPresenceCoordinator` (WebSocket hibernation + delta
    broadcasts, one DO per active ring, zero cost when idle).
- Float64 ring-angle & clustering engine (`packages/sim/src/presence/cluster.ts`):
  - `ringPosFromNorm(spec, sNorm, uNorm, hM?) -> RingPos`: exact `floorMod`-safe conversion
    from normalised ring coordinates `(sNorm in [0, 1), uNorm in [-1, 1])` to canonical
    `(ts0, s, u, h)` via `TILE_BASE_M`.
  - `angularOffsetAndChordM(spec, viewerPos, targetPos) -> { phiRad, chordDistanceM }`:
    exact float64 `deltaPosS` wrap across `s = 0` seam (`phiRad in (-pi, pi]`,
    `chordDistanceM = hypot(2 * R * sin(|phi|/2), du)` matching `01-physics-and-scale.md`
    and `21-player-movement-and-camera.md`, immune to float32 jitter even at `R = 1.53e11 m`).
  - `clusterPresenceBeacons(spec, viewerPos, heartbeats, options) -> readonly PresenceCluster[]`:
    - Filters stale heartbeats (`simTimeS - updatedSimS > PRESENCE_STALE_TTL_S`) and
      non-finite inputs.
    - Applies `PresenceDistanceFilter` (`'all'`, `'arch'` where `|phiRad| >= ARCH_MIN_PHI_RAD`,
      `'regional'` where `chordDistanceM <= REGIONAL_FILTER_MAX_M`).
    - Merges heartbeats sharing a `sector` (and merges distant overhead-arch clusters within
      `ARCH_CLUSTER_MERGE_PHI_RAD` so crowded landmarks collapse into a single readable
      constellation node like `12 explorers · tavu-mirel`).
    - Deterministic sort (explicit rally beacons first, then highest `count`, then nearest
      `chordDistanceM`, then ASCII `sector`), capped at `MAX_PRESENCE_CLUSTERS = 24`.
- Deterministic offline preview feed (`packages/sim/src/presence/demo-feed.ts`):
  - `createDemoPresenceFeed(spec, ringKey)`: produces a deterministic, sparse constellation
    of `8–16` explorers (including 1 multi-explorer sector cluster and 1 far-arch cluster
    `~90°–180°` overhead) using a small self-contained deterministic PRNG (FNV-1a +
    splitmix32 seeded from `spec.seed` and `ringKey`, keeping `@arcward/sim` free of extra
    package dependencies) so `?flags=sky-arch-beacons` can be inspected and tested
    deterministically without a live server.

### PR 2/2 — Accessible sky-arch overlay, privacy toggle, Survey jump, and `?flags=sky-arch-beacons` (`packages/ui`, `apps/web`)

- `packages/ui/src/panels/presence/` (`panel.ts`, `presence.test.ts`, `presence.browser.test.ts`) +
  additive `SKY_ARCH_BEACONS_EVENT` constant in `packages/ui/src/index.ts` (zero edits to
  `mount.ts` or `types.ts`, and zero `@arcward/sim` imports inside `packages/ui` — clustered
  beacons and controls are delivered structurally via `SKY_ARCH_BEACONS_EVENT` bridged by
  `apps/web/src/presence/boot.ts`):
  - Auto-discovered via `discoverPanels()`, staying completely dormant (`hidden`, zero DOM
    or rAF work) unless `?flags=sky-arch-beacons` activates it via `SKY_ARCH_BEACONS_EVENT`.
  - Renders:
    1. **Subtle screen-space constellation layer:** delicate colour-blind-safe vertical light
       threads (nearby horizon beacons) and warm pulsing star-glints (overhead arch beacons)
       positioned via zero-allocation `projectRingPosInto` (`waypoints/project.ts`), capped
       at `MAX_PRESENCE_CLUSTERS = 24`, honoring `prefers-reduced-motion` (static glow, no
       pulse), and automatically hiding in clean view (`.aw-clean`).
    2. **Compact hover/focus beacon card (Survey-compatible):** displays sector name,
       explorer count (`e.g. 12 explorers · tavu-mirel`), angular offset / chord distance
       (`e.g. +112° · 2.54 × 10⁸ km`), primary activity icon, and in Explore mode a
       one-click **Jump to Sector** button (when the cluster is public/rally and mode allows
       teleporting).
    3. **Accessible presence & privacy bar/popover:** WCAG 2.2 AA (`>= 4.5:1`) controls using
       adaptive scrim tokens (`scrim.ts`) for toggling overlay visibility, switching privacy
       mode (**Visible on ring** / **Friends only** / **Stealth (hidden)**), and filtering
       distance (**All ring** / **Overhead arch** / **Regional**).
- `apps/web/src/presence/` (`store.ts`, `store.test.ts`, `boot.ts`):
  - Safe non-throwing local preference store (`localStorage`, isolated per privacy setting
    and distance filter; defaults to `'stealth'` if storage throws or is unavailable in
    incognito/private mode).
  - Bridges `PresenceFeed` (v1: `createDemoPresenceFeed` on `/r/` or injected transport; MP1:
    WebSocket hibernation adapter to `RingPresenceCoordinator` DO on `/w/`), live view
    projection, and Explore-mode jump-to-sector navigation (`teleport` / address hop).
- `apps/web/src/flags/sky-arch-beacons.ts` (+ `.test.ts` + `.browser.test.ts`):
  - Activated strictly behind `?flags=sky-arch-beacons`; dynamically imports
    `apps/web/src/presence/boot.ts` so default page startup pays `0` bundle/CPU cost.
  - Wires collision-free toggle hotkey **`KeyU`** (verified unused across `mount.ts`,
    `share`, `craft`, `arch-sightlines`, `postcard`, `sim-signal-cairns`, and
    `world-markings`), strictly guarded against `dialog[open]`, typing targets
    (`INPUT`/`TEXTAREA`/`SELECT`/`isContentEditable`), `repeat`,
    `ctrlKey`/`metaKey`/`altKey`/`shiftKey`, and `.aw-clean`.

## Steps

1. **PR 1/2 — Unit tests first (`packages/sim/src/presence/presence.test.ts`):**
   - Test `angularOffsetAndChordM` across the `s = 0` seam and at great-ring scale
     (`R = 1.53e11 m`, `phi = pi` -> `chordDistanceM === 2 * R` within `1e-6` relative error,
     zero NaN/cancellation).
   - Test `clusterPresenceBeacons`: same-sector aggregation, overhead-arch angular merge,
     stale TTL expiry, non-finite input guards, distance filters (`all` / `arch` / `regional`),
     `MAX_PRESENCE_CLUSTERS = 24` cap, and deterministic ordering.
   - Test `createDemoPresenceFeed`: determinism for identical `(spec, ringKey)` and clean
     `dispose()`.
   - Verify budget test (`< 0.05 ms` for clustering `256` heartbeats, failing CI only at
     `10×` budget per `AGENTS.md` Rule 9).
2. **PR 1/2 — Implement `packages/sim/src/presence/**` + additive `packages/sim/src/index.ts`:**
   - Ensure zero `Date.now()` / `Math.random()` / DOM globals so `@arcward/sim` remains
     100% pure standard JS runnable inside a Cloudflare Durable Object (`22-multiplayer.md`).
3. **PR 2/2 — Implement UI panel, local privacy store, and `?flags=sky-arch-beacons`:**
   - Write unit tests for `apps/web/src/presence/store.ts` (corrupt JSON, quota/SecurityError
     fallback to `'stealth'`, round-trip persistence).
   - Write browser tests for `packages/ui/src/panels/presence/presence.browser.test.ts` and
     `apps/web/src/flags/sky-arch-beacons.browser.test.ts` verifying:
     - Zero DOM / hidden state when flag is off.
     - `KeyU` toggle honors `dialog[open]`, typing targets, modifiers, `repeat`, and `.aw-clean`.
     - Privacy mode toggle switches cleanly between `Visible on ring`, `Friends only`, and
       `Stealth (hidden)`, and hides local outbound heartbeats in `'stealth'`.
     - Overhead arch cluster card shows sector name, explorer count, distance, and triggers
       Explore-mode jump callback cleanly; `prefers-reduced-motion` disables pulse animation.
4. **Verify:**
   - `node tools/check/src/cli.ts`, `pnpm --filter @arcward/sim check`,
     `pnpm --filter @arcward/ui check`, `pnpm --filter @arcward/web check`.
   - Record measurements and visual check on `ref-first-light` / `ref-from-the-ridge` with
     `?flags=sky-arch-beacons` in `docs/log/YYYY-MM-DD-sky-arch-beacons.md`.

## Budgets

- **Sim clustering (`clusterPresenceBeacons`, 256 heartbeats):** `< 0.05 ms` median (CI
  assertion at `10×` = `0.5 ms` per `AGENTS.md` Rule 9).
- **UI overlay update (24 projected clusters):** `< 0.20 ms` per frame (zero per-frame heap
  allocations via preallocated `ProjectedMarker` pool); `0.000 ms` when flag is off or
  toggled hidden via `KeyU`.
- **Accessibility:** `>= 4.5:1` WCAG 2.2 AA text/icon contrast against adaptive scrims, full
  keyboard focus order, and `prefers-reduced-motion` support.
- **Zero default-path cost:** dynamically imported only when `?flags=sky-arch-beacons` is set.

## Needs a real GPU

- Visual check in headless Chrome (Apple Metal 3) at `1920x1080` (`quality=high`) on
  `ref-first-light` and `ref-from-the-ridge` with `?flags=sky-arch-beacons` enabled:
  - Confirm overhead arch star-glints align accurately onto the rendered sky-arch ribbon
    (zero float32 drift) and remain subtle without obscuring natural horizon vistas.
  - Confirm clean view (`KeyH`) and `KeyU` hide every beacon element completely.

## Done when

- Both PR 1/2 (`packages/sim/src/presence/**`) and PR 2/2 (`packages/ui/src/panels/presence/**`,
  `apps/web/src/presence/**`, `apps/web/src/flags/sky-arch-beacons*`) pass `pnpm check`,
  unit + browser tests, and the visual check above, with zero edits to `@arcward/core`,
  `mount.ts`, or `types.ts`, and `#170` closed.
