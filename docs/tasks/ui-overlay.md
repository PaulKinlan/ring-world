---
id: ui-overlay
title: "HTML overlay: preset picker, time, share, performance HUD, errors"
milestone: M1
wave: 2
package: packages/ui
owns:
  - packages/ui/**
depends_on: [address, obs-client, core-contracts]
critical_path: false
size: M
design: [05-architecture.md, 07-world-addresses.md, 08-performance-and-observability.md]
---

## Goal

The M1 interface, as plain HTML and CSS over the canvas on the main thread (the
overlay path that must always work; HTML-in-canvas comes later).

## Consumes

`formatAddress` from `address`; an `obs` sink for the HUD; ring presets as a list of
`{ id, name }` given by `app-shell` (from `ringClasses` in `content`; the list is open,
so no class name is written in this package); messages to sim (`setTimeScale`, `setTime`,
`setMode`) through callbacks given by `app-shell`.

## Produces

`mountUi(root: HTMLElement, api: UiApi): UiHandle`, one folder per panel
(`panels/<name>/`, found by `import.meta.glob`):

- `ring-picker`: switch preset (loads `/r/<name>?class=...`), "New world" with a random
  name, ring facts (class, radius, width, day length, gravity).
- `time`: pause, speed (1× to 100,000×), time-of-day slider.
- `share`: copy link with current view and time (07), toast on copy.
- `perf-hud`: frame time graph, per-thread and per-pass bars from obs histograms,
  tile queue, memory; toggled with a key (backquote).
- `errors`: recent errors as a small list in dev builds.
- `survey-readout`: placeholder slot that `survey-pointer` fills.

Each panel costs under 0.2 ms per frame and updates the DOM at most 4 times a second.

## Steps

1. Browser tests per panel with a fake `UiApi`.
2. Keyboard reachable and readable (30 later sets the full bar).

## Definition of done

Tests pass; UI under 1 ms per frame total (08 budget); screenshots in the PR.

## Out of scope

Atlas, waypoints, photo mode (20, later), HTML-in-canvas.
