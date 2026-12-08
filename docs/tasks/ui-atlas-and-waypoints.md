---
id: ui-atlas-and-waypoints
title: "See what you found: named survey readout, waypoints, and the atlas panel"
milestone: M1.6
wave: 8
package: packages/ui
owns:
  - packages/ui/src/panels/atlas/**
  - packages/ui/src/panels/waypoints/**
  - packages/ui/src/panels/discovery-toast/**
  - packages/ui/src/panels/survey-readout/**   # the feature name and the Mark action only
depends_on: [contract-explore, sim-atlas, address-feature-names, ui-overlay, ui-polish]
critical_path: true
size: M
design: [20-core-loop.md, 30-accessibility.md, 31-onboarding.md, 33-visual-target.md]
---

## Goal

The loop becomes visible: the survey tool names the thing you aim at, one key marks it,
a marker shows where it is as you walk, arriving says so, and the atlas shows how much of
this ring you have seen and how little that is.

## Consumes

`SurveyResult.feature`, the `discovery` and `atlas` messages, `setWaypoint` and
`clearWaypoint` from `contract-explore`; `featureName` from `address-feature-names`; the
panel API and design tokens from `ui-overlay` and `ui-polish`; the view snapshot for
projecting markers.

## Produces

- Survey readout: the feature's name and kind above the distance when the aim snaps to
  one, with "new" until it is in the atlas; a **Mark** action (M, pad X) that sets a
  waypoint on it, or on the bare position.
- Waypoint markers: projected from ring coordinates each frame, so a marker on the arch
  stays on its place as the ring turns; clamped to the screen edge with an arrow when off
  screen; distance in the units the survey readout uses; up to 16.
- Discovery toast: the name and kind, 4 seconds, never stealing focus or pointer lock;
  announced through a polite live region.
- Atlas panel (Tab, pad View): this ring's entries, newest first, with kind filters; the
  counters of 20 (sectors visited out of the ring's total, features found); selecting an
  entry sets a waypoint on it.
- All of it keyboard and gamepad reachable, readable at 200% text size, and honest under
  `prefers-reduced-motion`.

## Steps

1. Tests first (browser): readout shows a name for a result with a feature and none
   without; Mark sends `setWaypoint`; a marker's screen position for known view and ring
   positions, including behind the camera and across s = 0; the toast is announced once;
   the panel lists a snapshot and filters it; axe checks pass.
2. The panels, in the order above.
3. Flag `ui-atlas-and-waypoints`.

## Definition of done

Tests pass; `ui.update` stays within its 1 ms budget with 16 markers and a 10,000-entry
atlas (the list is virtualised); screenshots of each panel on a small and a great ring in
the log; checked on the preview with `?flags=sim-atlas,app-atlas-store,ui-atlas-and-waypoints`.

## Out of scope

Photo mode (CL3), naming discoveries (CL2), a map view of the ring (the atlas is a list
and counters for now), the transit map (13).
