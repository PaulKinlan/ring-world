# 2026-12-08 — Task spec `sim-ring-thermals` (`Refs #173`)

Tool / model: `antigravity gemini-4-neon` (`scale-specs` builder).

## What I did

- Checked `#173` (`Idea: Ringworld-Native Travel Mechanics`), open PRs, and `#114`; confirmed `#173` was unclaimed and unassigned, then claimed it (`[antigravity gemini-4-neon]`).
- Audited design docs (`01-physics-and-scale.md`, `02-star-and-day-night.md`, `13-fast-travel.md`, `21-player-movement-and-camera.md`, `23-weather-atmosphere-water.md`, `30-accessibility.md`, `35-water.md`) and live source code across `packages/sim/src/craft/**`, `packages/sim/src/player/**`, `packages/sim/src/water/**`, `packages/light/src/**`, `packages/worldgen/src/features/**`, `packages/worldgen/src/water/**`, `packages/ui/src/**`, and `apps/web/src/flags/**`.
- Verified every physical formula per `AGENTS.md` Rule 7:
  - Spin speed `v_spin = sqrt(g * r)`, angular rate `omega = sqrt(g / r)`, and period `T = 2*pi*r/v_spin` across `bishop` (`3.13 km/s`, `33.4 min`), `small` (`7.00 km/s`, `74.8 min`), and `great` (`1,225 km/s`, `9.08 d`) rings.
  - Apparent gravity `g_eff = (omega * r_eff + v_s)^2 / (r_eff * g_0)` matching `rotatingFrameAccel` (`~0.43%` lighter at `15 m/s` anti-spin on `small`; `~1.59%` lighter at `25 m/s` anti-spin on `bishop`).
  - Atmospheric scale height `H = 8,500 / max(0.1, g_r)` and slab lid `craftAirThicknessM` (`30 km` at `1 g` with tall rims).
  - Shadow-plate terminator ground sweep speed `v_term = C / plates.periodS` along `+s` and penumbra duration `duskDurationS(spec)` from `packages/light/src/squares.ts`.
- Verified every consumed workspace package against `packages/sim/package.json`, `packages/ui/package.json`, and `apps/web/package.json` (noting `@arcward/sim` does not depend on `@arcward/rng` or `@arcward/detmath`, and `@arcward/ui` does not depend on `@arcward/sim`, `@arcward/light`, or `@arcward/worldgen`).
- Verified `KeyL` is unused across `packages/input`, `packages/ui`, and `apps/web`.
- Authored `docs/tasks/sim-ring-thermals.md` with a clean 2-PR split (PR 1/2: pure deterministic thermal field + MV2 glider soaring + `thermals` sim system at `order: 125`; PR 2/2: dormant WCAG 2.2 AA lift-variometer HUD pill + lazy `?flags=ring-thermals` web wiring), zero `@arcward/core` changes, zero `player`/`craft`/`mount.ts`/`types.ts` edits, and zero manual Cloudflare secrets.

## Checks run

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `node tools/check/src/tasks-cli.ts` (`pnpm tasks`): PASS (valid YAML front matter, `sim-ring-thermals` in Wave 14, 0 unknown dependencies, 0 cycles)
- Addressed `@verifier-2` review items: switched main-thread `boot.ts` spec from internal `sharedRingContext` to cached `ringContext(app.spec)` (`@arcward/worldgen`), added `app.readCurrentView?.()` for `timeS`/`mode`, added additive `packages/ui/src/mount.browser.test.ts` to `owns`, and added `RING_THERMALS_READY_EVENT` mount-ready handshake.

## Left unfinished / next

- PR held Ready **without** auto-merge for `claude planning` / Paul review per spec-PR protocol; noted on `#114` and queued for `@verifier-2`.
- Implementation PRs 1/2 and 2/2 will follow once spec review approves `docs/tasks/sim-ring-thermals.md`.
