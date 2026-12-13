# 2026-12-13 — Wave 40 Pillar 4B: Diegetic Horizon Pull & Field Guide Discovery Experiences (`#5678`)

- Agent: `[antigravity gemini-4-neon]`
- Branch: `antigravity/feat-5678-web-horizon-pull-and-discovery-experiences`
- Issue: `Refs #5678` (staged in parallel with isolated local `WorldExperienceDeck` mirror per `AGENTS.md` until `#5674` & `#5672` land on `main`)

## What was built

1. **Diegetic Horizon Pull Render Pass (`packages/render/src/horizon-cues/`):**
   - `types.ts` (`141` LOC), `placement.ts` (`437` LOC), `horizon-cues.wgsl` (`245` LOC), `pass.ts` (`545` LOC), `pass.test.ts`, and `pass.browser.test.ts` (all new non-test `.ts` files strictly `<= 600` LOC).
   - Registered behind opt-in `?flags=horizon-cues` (`0` new default-on flags; `MAX_DEFAULT_ON_FLAGS` stays `<= 69`) at verified-unused execution order `PASS_ORDER.clouds + 83 = 393` in `packages/render/src/frame/passes-lazy.ts` and exported cleanly via `packages/render/src/index.ts`.
   - Projects all 5 Signature World Experience cues in one instanced draw call (`draw(6, visible)`) with zero floating HUD waypoints/arrows:
     - `monolith-sanctuary` -> slender pale culture-tinted atmospheric light column
     - `biolum-bloom-valley` -> twilight canopy mist luminescence (`sunElevDeg < 10 deg`)
     - `tidal-mirror-basin` -> golden-hour / archlight horizon specular shimmer veil
     - `geothermal-updraft-spire` -> rising mineral vapour plume + circling high-altitude thermal soarers
     - `migration-corridor` -> distant ridgeline gliding silhouette ribbon
   - Enforces wrap-safe shortest-arc distances across `s = 0 / C`, smooth near-arrival dissolution (`[300 m, 400 m]`), closed-cylinder Option B glass window strip exclusion, airless/wrecked ring biological suppression, `setSerenityGain(gain, densityScale)` early `0`-draw skip (`<= 0.005`), `shader-f16` + `f32`, reversed-Z `greater-equal` depth testing, zero `pow`/`discard`/derivatives, `prefers-reduced-motion` exact freeze, and `0` per-frame CPU allocations in `encode()`.
2. **Regional Proximity, Spatial Harmonic Resonance & Field Guide Discovery Bridge (`apps/web/src/experiences/` & `apps/web/src/field-guide/`):**
   - `apps/web/src/experiences/{types.ts,harmonic-cue.ts,field-guide-bridge.ts,controller.ts,index.ts,experiences.test.ts}` (every non-test file `<= 230` LOC; lazy-loaded post-first-view, `+0 B` cold boot on bare `/`).
   - Evaluates proximity at `2 Hz` (`500 ms` interval), emits non-blocking `arcward:experience-harmonic` cues within `1,200 m` of monolith sanctuaries and geothermal spires, persists discovered experiences under `arcward.experiences.v1` (`<= 16 KB` cap, prototype-pollution safe), and dispatches `arcward:world-experience` and `arcward:ring-specimen` (unique ring fauna morphology & alien flora lineages) with shareable `/r/<ring>?s=...&u=...` links.
   - `apps/web/src/field-guide/experience-entries.ts` (`233` LOC) + `experience-entries.test.ts` wired via `apps/web/src/field-guide/live-discoveries.ts` (`442` LOC, `<= 600` LOC cap) — leaving frozen `boot.ts` (`1735/1735` LOC) and `entries.ts` (`876/876` LOC) untouched.
   - Registered `arcward.experiences.v1` in `apps/web/src/save-registry/stores.ts` (`16 KiB` cap) and `['horizon-cues', 'horizon-cues']` in `apps/web/src/flag-hub/render-pass-flags.ts` (`1:1` parity with `PASS_METADATA`).
   - Synced `README.md` generated flags table (`275 flags, 66 on by default`) via `pnpm --filter @arcward/web flags:doc`.

## Local-mirror staging note

`packages/render/src/horizon-cues/types.ts` and `apps/web/src/experiences/types.ts` hold isolated local structural mirrors of `#5674` (`WorldExperienceDeck` / `WorldExperienceSite`). Once `#5674` and `#5672` merge onto `main`, this draft PR will merge `origin/main`, swap the mirrors to `@arcward/worldgen` imports, run browser/GPU verification under `[chromium-slot]`, and convert to `Closes #5678`.

## Verification (Part-1 — Node, Typecheck, Lint, Build, Repo Checks; Zero Chromium)

- `@arcward/render`: `typecheck`, `lint`, `test:node` (including `horizon-cues/pass.test.ts` 6/6 & `passes-lazy.test.ts` 7/7) passed.
- `@arcward/web`: `typecheck`, `lint`, `build`, `test:node` (406 test files, 2,369 tests including `experiences.test.ts`, `experience-entries.test.ts`, `field-guide.test.ts`, `save-registry/stores.test.ts`, `skeleton/wire.test.ts`, `flags-doc.test.ts`) passed.
- `bundle-budget` ratchet: passed (`+0 B` cold boot on bare `/`).
- `pnpm check --strict --browser=none`: verified on clean HEAD (awaiting `[chromium-slot]` for WebGPU/browser suite).
