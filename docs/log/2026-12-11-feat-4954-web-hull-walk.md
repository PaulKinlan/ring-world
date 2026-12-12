# 2026-12-11 — `web-hull-walk`: Through the hatch and back, with the comfort settings (#4954)

- **Tool / model:** `[antigravity render-taa]` (Claude Opus 5.5 High)
- **Issue:** Closes `#4954` (`docs/tasks/web-hull-walk.md`, `docs/design/60-the-hull-walk.md`)
- **Branch:** `antigravity/feat-4954-web-hull-walk`
- **Flag:** `?flags=hull-walk` (off by default; `README.md` flags table regenerated with `pnpm --filter @arcward/web flags:doc`, 270 -> 271 flags)
- **Depends on:** `#4952` `sim-hull-walk` (`PR #5157`) and `#4953` `render-hull` (`@render-terrain`); this PR stays Draft until both merge.

## What was built (`apps/web/src/hull-walk/**`, `apps/web/src/flags/web-hull-walk.ts`)

1. **Comfort (`comfort.ts`)** — `resolveHullWalkComfort` (explicit stored choice, else the page's `data-aw-reduced-motion` a11y attribute, else `prefers-reduced-motion`; reduced motion also turns the floor grid and fixed horizon on), `hullFallLimits` (tether `120 m / 8 s / 2.8 s` standard, `32 m / 2.5 s / 1.2 s` reduced — numerically identical to `@arcward/sim` hull-walk's tether configs), and `hullCameraRollRad` (walking: 0; drifting: slow `0.35 rad/s` tumble capped at `π`; tether return unwinds to 0 on arrival; **always 0 with reduced motion or a fixed horizon**).
2. **Hatch cycle (`hatch-cycle.ts`)** — pure state machine `idle -> cycling-out (seal, depressurise, open) -> outside -> cycling-in (seal, repressurise, open) -> idle`; `3.0 s` standard, `0.9 s` with reduced motion.
3. **Tether indicator (`indicator.ts`, `style.ts`)** — pure DOM (`createElement` / `textContent`, zero `innerHTML`), `role="status"` + `aria-live="polite"` that only re-writes text on transitions, tether bar (fraction of the comfort-dependent fall limit while drifting; remaining reel while returning), plain-language release reasons, a "Cycle in through the hatch" button at the hatch and "Reel in the tether" while drifting (`>= 36 px` targets, `:focus-visible`, `forced-colors`, `prefers-reduced-motion`, hidden in `.aw-clean`, `var(--aw-z-hud-pill, 15)` rung, zero `!important`).
4. **Comfort overlay (`comfort-overlay.ts`)** — pointer-transparent Canvas 2D layer (world rung `z-index: 6`) drawing the receding hull floor grid and a fixed artificial horizon; only redraws when size, settings or roll change.
5. **Boot (`boot.ts`)** — `attachHullWalk(app, { source, doc, now, schedule })` ties it together against a `HullWalkSource` (`read / subscribe / enter / exit / recall / setComfort`), re-reads the reduced-motion preference every frame and pushes changes to the source, and tears down every node, listener and the shared stylesheet on `stop()`.
6. **Flag (`flags/web-hull-walk.ts`)** — registers `hull-walk` for task `web-hull-walk`; `apply` lazily `import()`s `hull-walk/boot.ts` (0 bytes of the module in the main bundle beyond the tiny flag file) and is a no-op without a ring spec or DOM.
7. **`scripted-source.ts`** — a deterministic source that follows the sim's tether rules, used by the tests and the walk-through below.

## Walk-through: hatch -> hull -> fall -> tether -> return -> inside

From `hull-walk.test.ts` ("walks hatch -> hull -> fall -> tether -> return -> inside"), page with `data-aw-reduced-motion="true"` (so reduced motion, grid and horizon are on), jumping off the hull at `t = 2 s`:

```text
1.2s cycling-out inside roll=0.000              <- seal / depressurise (0.9 s reduced-motion cycle)
1.9s outside walking roll=0.000                 <- outer door open, boots on the hull
2.0s outside drifting roll=0.000                <- jumped: "Let go: drifting away from the ring"
...  outside drifting roll=0.000                <- no camera roll with reduced motion
4.4s outside tether-returning roll=0.000        <- tether caught at the 2.5 s reduced-motion limit
5.6s outside walking roll=0.000                 <- reeled back to the hatch (1.2 s)
6.6s idle inside roll=0.000                     <- cycled back in to the undercroft
```

The standard-motion counterpart is covered by "reduced motion shortens the fall and removes camera roll": the same drift tumbles at `0.35 rad/s` (`2 s -> 0.700 rad`), unwinds during the return, and the fall limit is `120 m / 8 s` instead of `32 m / 2.5 s`.

## Verification

- `pnpm --filter @arcward/web exec vitest run --project node --repeats 4 src/hull-walk/hull-walk.test.ts`: **5/5 PASS ×5** (tests first: reduced motion shortens the fall and removes camera roll; hatch cycle stages; indicator over a fake DOM; full walk-through; lazy flag registration).
- `tsc --noEmit -p tsconfig.json`, `biome check`: PASS. `flags-doc.test.ts` snapshot updated (`README.md`).
- Off-GPU `pnpm check --browser=none --no-shared-browser`: recorded on the PR.

## Live worker wiring update (after `#4952`, `#4953`, and `contract` `PR #5192` merged)

1. **`packages/sim/src/worker.ts` + `packages/sim/src/hull-walk/worker-bridge.test.ts`:**
   - Lazily loads `./hull-walk/index.ts` ONLY when `?flags=hull-walk` is active (`+0 B` cold-boot Sim Worker impact, `systems-lazy.test.ts` untouched and passing).
   - Mounts `hullWalkSystem` in the worker, handles `MainToSim` `'hullWalk'` (`enter` via nearest worldgen hatch, `exit`, `recall`, `setComfort`), and emits `SimToMain` `'hullWalkState'` (`10 Hz` while active + immediately on phase/active transitions or `released`/`tetherReturn` events).
2. **`packages/render/src/worker.ts`:**
   - Captures the lazy `HullPass` structurally in `onPasses` (`p.name === 'hull'`, zero eager import of `hull/pass.ts`, zero edits to `renderer.ts`) and forwards `MainToRender` `'setHullView'` (`HullWalkRenderView | null`), clearing on `setRing`.
3. **`apps/web/src/hull-walk/{types,live-source,boot,hull-walk.test}.ts` + `docs/design/60-the-hull-walk.md`:**
   - Replaced local mirror types in `types.ts` with canonical `@arcward/core` types (`PR #5192`).
   - Added `createWorkerHullWalkSource(app)` + `hullCameraBasisWithRoll(yaw, pitch, rollRad)` (matching `@arcward/render`'s `hullBasis(yaw, pitch)` 1:1 and keeping roll strictly `0` when `reducedMotion` or `fixedHorizon` is enabled), wired by default in `attachHullWalk(app)` whenever `app.sim` is present.
   - Regenerated `README.md` (`flags:doc`, `274 flags, 134 on by default`, `hull-walk` row: `page + render`).
