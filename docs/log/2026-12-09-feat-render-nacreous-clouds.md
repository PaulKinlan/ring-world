# 2026-12-09 — Iridescent Stratospheric Mother-of-Pearl Wave Clouds (`?flags=nacreous-clouds`, `feat-render-nacreous-clouds`)

**Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
**Branch:** `antigravity/feat-render-nacreous-clouds`

## Summary

Implemented the auto-discovered `NacreousCloudsPass` (`packages/render/src/nacreous-clouds/**`, gated behind `?flags=nacreous-clouds`) rendering iridescent stratospheric mother-of-pearl (Type II PSC) lenticular wave clouds on open atmospheric Ringworld twilight skies:

- **Solar-Flank Lenticular Geometry (`nacreous-clouds.wgsl`):** Three overlapping lenticular wave decks situated cleanly inside `|dAz| ∈ [12°, 38°]` around the solar azimuth and `elev ∈ [6°, 28°]` above the horizon, computed via seam-free horizontal solar basis projection (`fwdDot`, `sideDot`) with subtle left/right flank asymmetry and gentle stratospheric shear waves (`0`-byte frozen under `reducedMotion`).
- **Concentric Mie-Diffraction Pastel Iridescence:** Smooth radial optical-depth palette transitioning from luminous **pearl-gold core** -> **rose-magenta mid-ring** -> **mint-cyan outer rim**, softly backlit by low/twilight solar elevation and capped at WCAG-calm `0.22` additive HDR radiance.
- **Pass Ordering & Coalescing (`pass.ts`):** Auto-discovered at unused `NACREOUS_CLOUDS_PASS_ORDER = PASS_ORDER.clouds + 44` (`354`, strictly between `WingtipTrailsPass` `353` and `StarwellBeamsPass` `356`). Coalesces cleanly into both depthless and `hasReadOnlyDepth` `ctx.sharedColorPass` via `createSharedColorPipelines`/`resolveSharedColorPipeline`, respects dynres `internalWidth`/`internalHeight`, and falls back cleanly to a standalone color-only pass when `sharedColorPass` holds writable depth.
- **Shader & GPU Safety:** Automatic `shader-f16` (`nc_f`/`nc_vec3`) + `f32` fallback, fast elevation (`dir.z <= 0.085 || dir.z >= 0.495`) & azimuth (`fwdDot <= 0.68`, `absAzDeg` outside `[11.5°, 38.5°]`) early-out BEFORE reading `depthTex`, strictly open-sky reversed-Z depth gate (`sceneDepth > 1e-6` -> `0` bleed onto terrain silhouettes), zero `pow()`, zero derivatives (`dpdx`/`dpdy`/`fwidth`), strictly monotonic `smoothstep(lo < hi)`, left-handed Arcward camera basis matching `frame/camera.ts` verbatim.
- **Zero-Cost Fast-Skips (`0` GPU draws, `model.ts`):** Closed O'Neill cylinders (`ends === 'caps'`), airless/vacuum (`density <= 0.02`), `wrecked`, deep night (`sunElev < -0.10 rad`), high sun (`sunElev > 0.24 rad`), conservative frustum `away-from-sun` culling, and disabled overrides (`strength <= 0`).

## Verification & Measurements

- **Biome:** `pnpm exec biome check --write packages/render/src/nacreous-clouds/` — 5 files checked, 0 issues.
- **Typecheck:** `pnpm --filter @arcward/render exec tsc --noEmit` — 0 errors.
- **Repo checks:** `node tools/check/src/cli.ts` — all 15/15 checks passed (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest`).
- **Node unit & contract tests (`vitest --project node src/nacreous-clouds/pass.test.ts src/frame/passes.test.ts`):** 2/2 files, 8/8 tests PASS:
  - `packNacreousCloudsInto` normalised CPU cost: **`1,202.5 ns/frame` (`0.00120 ms`)** (budget `< 0.05 ms/frame`).
- **Real Apple Metal 3 WebGPU (`vitest --project chromium-isolated src/nacreous-clouds/pass.browser.test.ts`):** 1/1 file, 2/2 tests PASS in `201 ms`:
  - Verified all three concentric iridescent pastel bands (`pearlGoldPx > 200`, `roseMagentaPx > 200`, `mintCyanPx > 200`), exact `0`-byte `reducedMotion` freeze across `+60 s`, `0`-draw/`0`-px fast-skips (`deep-night`, `high-sun`, `away-from-sun`, `cylinder`, `vacuum`), and exact `0`-px bleed onto opaque terrain silhouette (`depth = 0.25`).
  - `1080p high` warm CPU encode: **`p50 = 0.0100 ms`**, `p95 = 0.0250 ms`, `f16 = true`, `software = false` (budget `< 0.05 ms`, `0` GPU validation errors).
