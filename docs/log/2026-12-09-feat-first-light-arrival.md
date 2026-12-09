# 2026-12-09 — Add `?flags=first-light` Reactive First-30s Arrival (`docs/design/31-onboarding.md`)

- **Agent:** Antigravity (Gemini 4 Neon), swarm worker `bank-lip`
- **Branch:** `antigravity/feat-first-light-arrival`
- **Design:** `docs/design/31-onboarding.md`, Product Concept Sweep Lens 1 #2 (`#2822`, `#2890`)

## What Was Built

Lazy-loaded behind `?flags=first-light` (zero default startup bundle bytes, auto-discovered by Flag Hub `#2328`):

1. **`apps/web/src/first-light/sequence.ts`** — Pure deterministic arrival logic:
   - `pickFirstLightSpectacle(spec, pos, leadS)`: selects shadow-square `eclipse` on `squares` rings or `dawn` on `orbital`/`artificial` rings via `ringSpectacles(spec, 24)` so a dramatic sky transition sweeps in within the first 30 s.
   - `pickFirstLightTarget(spec, ctx, pos, radiusM)`: finds a nearby reachable high-notability landmark via `featuresNear` and computes a wrap-safe bearing + upward arch-framing pitch.
   - Reactive 4-step state machine (`look_up` -> `survey` -> `move_toward` -> `discover` -> `complete`) that auto-completes purely on player behavior (with veteran skip-ahead and clean dismiss).
2. **`apps/web/src/first-light/boot.ts`** — Runtime controller & 1-line top-center pill:
   - Times fresh starts to the chosen spectacle (`setTime`) and gently frames the arrival vista (`teleport` preserving spawn position) while strictly preserving explicit `?t=` and sector URLs on shared links (`docs/design/31-onboarding.md`).
   - Subscribes to `sim` `view`, `survey`, and `discovery` messages (handling both immediate `app.sim` and deferred `app.started` boot) and emits `obs.event('onboarding.first_light.*', ...)` metrics.
   - Renders a 1-line non-blocking status pill centered below the compass (`top: 64px`, zero HUD overlap, zero `innerHTML`, `aria-live="polite"`, Clean View `.aw-clean`, `prefers-reduced-motion`, and `forced-colors` safe) with 4 progress dots and instant dismiss (`×`), fading away automatically 4.5 s after completion.
3. **`apps/web/src/flags/first-light.ts`** — Auto-discovered feature flag (`FIRST_LIGHT_FLAG = 'first-light'`), strictly OFF bare `/` defaults.
4. **Tests:** `apps/web/src/first-light/first-light.test.ts` and `apps/web/src/flags/first-light.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `pnpm exec biome check apps/web/src/first-light/ apps/web/src/flags/first-light.ts apps/web/src/flags/first-light.test.ts`: PASS
- `pnpm --filter @arcward/web exec tsc --noEmit` & `tsc -p tsconfig.node.json --noEmit`: PASS
- `pnpm --filter @arcward/web exec vitest run --project node src/first-light/ src/flags/first-light.test.ts src/flag-hub/catalog.test.ts`: PASS
- `pnpm --filter @arcward/web build`: PASS
