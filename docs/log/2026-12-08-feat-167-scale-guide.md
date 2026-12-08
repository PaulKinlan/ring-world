# 2026-12-08 — Implement `#167`: Interactive Scale Comparator Vista Overlay (`?flags=scale-guide`)

- **Tool / model:** Antigravity (`auto`), swarm worker `render-sky`
- **Issue:** `#167` (`enhancement`)
- **Branch:** `antigravity/feat-167-scale-guide` (from `origin/main@34a57a3`)

## Summary

Adds the toggleable, non-intrusive **Scale Comparator** vista overlay behind `?flags=scale-guide` in strictly brand-new files (`apps/web/src/flags/scale-guide.ts` + `apps/web/src/scale-guide/**`, zero edits to existing files, zero `packages/core` edits, zero bundle cost when off). Projects Earth diameter at zenith arch distance, a true-angular `0.5 deg` Full Moon reference reticle, and along-arch scale calipers (`15 deg`, `30 deg`, `45 deg`, `60 deg`, `90 deg` Zenith) onto the live sky to aid D1 ring-class selection and first-time scale comprehension.

## What changed

- **`apps/web/src/flags/scale-guide.ts`:** auto-discovered `FeatureFlag` (`name: 'scale-guide'`) dynamically importing `../scale-guide/boot.ts`.
- **`apps/web/src/scale-guide/math.ts`:** pure physical & projection math derived directly from `docs/design/01-physics-and-scale.md` and IAU/SI constants (`EARTH_RADIUS_M = 6_371_000`, `AU_M = 149_597_870_700`, `MOON_ANGULAR_DIAMETER_RAD = 0.5 deg`):
  - `archDistanceM(radiusM, phiRad) = 2 * R * sin(phi / 2)`
  - `apparentBandWidthRad(widthM, distanceM) = 2 * atan((W / 2) / d)`
  - `earthAngularDiameterRad(distanceM) = 2 * atan(R_earth / d)`
  - `ringScaleSummary(spec)` (habitable Earths area, Earth widths around, zenith distance, apparent width, Moon multiple, Earth angular diameter at zenith, one-line D1 headline)
  - `buildScaleGuideTicks(spec)` (`±15 deg`, `±30 deg`, `±45 deg`, `±60 deg`, and `90 deg` Zenith)
  - `projectLocalDir(...)` & `archPointVector(...)` matching `packages/render/src/frame/camera.ts` left-handed local frame (`+x = +s`, `+y = +u`, `+z = +h`) and `angularRadiusToPx(...)` for true-angular Moon/Earth discs.
- **`apps/web/src/scale-guide/overlay.ts`:** pre-allocated SVG overlay (`pointer-events: none`, `z-index: 6`) + top-centre summary & toggle pill (`top: 52px` clearing the `#301` top compass bar and all 4 corner HUD stacks, `>= 24x24` WCAG 2.5.8 button with `aria-pressed`), bottom-right Moon/Earth reference card above `Privacy` with automatic tick-pill flip avoidance, zero steady-state allocations (scratch projection structs + quantized pose/viewport dirty key), automatic suppression under `.aw-ui.aw-clean` (`H`), and idempotent teardown.
- **`apps/web/src/scale-guide/boot.ts`:** attaches overlay, bypasses on `?benchShot=1`, tracks live pose via `app.readLiveView()` with `app.sim.on('view', ...)` fallback, supports `V` (`KeyV`) shortcut (avoiding `mount.ts` `KeyK` Share binding; guarded against editable inputs & modifier keys), emits `obs.event('scale_guide.toggle', ...)`, and cleans up all listeners/rAF/DOM nodes.
- **`apps/web/src/scale-guide/{math.test.ts,overlay.browser.test.ts}`:** Node formula verification across all 5 canonical presets (`great`, `orbital`, `tuned`, `small`, `bishop`) + browser overlay projection, WCAG target size, toggle, `.aw-ui.aw-clean` suppression, and idempotent destroy tests.

## Verification

- `pnpm exec biome check apps/web/src/flags/scale-guide.ts apps/web/src/scale-guide/` — 0 errors, 0 warnings.
- `pnpm --filter @arcward/web exec tsc --noEmit` — pass.
- `node tools/check/src/cli.ts` — pass (layers, imports, determinism, task files, wgsl).
- `pnpm --filter @arcward/web exec vitest run --project node src/scale-guide/math.test.ts` — **1/1 file, 3/3 PASS (`215 ms`)**.
- `pnpm --filter @arcward/web build` — pass (`262 ms`; lazy chunk `4.48 kB` gzip).
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/scale-guide/overlay.browser.test.ts` — **1/1 file, 1/1 PASS (`21 ms`, `2.63 s` total)**.
- Will spot-check the deployed Cloudflare preview (`?class=great&look=0,42&flags=scale-guide&telemetry=off` and `?class=bishop&look=0,42&flags=scale-guide&telemetry=off`) once `Workers Builds: arcward` completes.
