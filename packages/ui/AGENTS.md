# @arcward/ui

HTML overlay on the main thread: preset picker, time, share, performance HUD, errors, survey readout.

- **Layer:** 6. May depend only on packages of a lower layer: `@arcward/core`, `@arcward/address`, `@arcward/obs`.
- **Tasks:** `ui-overlay`, `survey-pointer` (see `docs/tasks/`, and the matching GitHub issue).
- **Plan:** `docs/plan/2026-12-08-implementation-plan.md`.

## Contract

The public API is whatever `src/index.ts` exports. Nothing else in this package may be
imported by another package. Shared types belong in `@arcward/core`; change them only in
a separate `contract` pull request.

## Test in under 30 seconds

```
pnpm test ui
```

or, from this folder, `pnpm vitest run`.

## Budgets

See `@arcward/core` `budgets.ts` and plan sections 7 to 13. Record measurements in your
log file.

## Do not touch

Files outside this folder, except through the task that owns them. Root files and the
lock file change only in dependency pull requests.

## How it fits together

```ts
const ui = mountUi(overlayElement, {
  presets: ringClasses.map((c) => ({ id: c.id, name: c.name })),
  initial: { ring, address, dayFraction, timeScale: 1, mode: 'walk', survey: null },
  dev: import.meta.env.DEV,
  setTimeScale: (x) => sim.send('setTimeScale', { x }),
  setTimeOfDay: (f) => sim.send('setTime', { timeS: timeForDayFraction(spec, pos, f) }),
  setMode: (mode) => sim.send('setMode', { mode }),
});
hub.addSink(ui.sink);
// on each sim `view` / `survey`: ui.update({ address, dayFraction, mode }) / ui.update({ survey })
```

- One folder per panel, `src/panels/<name>/panel.ts`, default-exporting a `Panel`. They
  are found by `import.meta.glob`; adding one edits no list.
- `render` runs at most 4 times a second and only after a change. Do the DOM work there,
  not in `records` (which runs as obs batches arrive).
- Never write a ring class name in this package: classes are an open set.
- HUD metric names: decision `docs/decisions/2026-12-08-hud-metric-names.md`.
- Workbench: `workbench/index.html` mounts the overlay over a painted backdrop with a fake
  game (`?dev=0` for the release build). `node workbench/screenshot.mjs` retakes the
  screenshots.
