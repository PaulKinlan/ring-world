# 2026-12-10 — Walking, Running (Shift / Touch Sprint) & Jumping Game Feel (Paul Item #5, Refs #331)

- **Agent:** `m2-craft` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/feat-m2-walk-sprint-jump-feel`
- **Scope (`11` files):**
  - `packages/sim/src/player/capsule.ts`
  - `packages/sim/src/player/capsule.test.ts`
  - `packages/sim/src/player/traversal-feel.ts`
  - `packages/sim/src/player/traversal-feel.test.ts`
  - `packages/sim/src/player/system.ts`
  - `packages/ui/src/panels/touch-controls/panel.ts`
  - `packages/ui/src/panels/touch-controls/panel.browser.test.ts`
  - `apps/web/src/flags/input-touch-and-drag-look.ts`
  - `apps/web/src/flags/input-touch-and-drag-look.test.ts`
  - `apps/web/src/flags/traversal-feel.ts`
  - `docs/log/2026-12-10-feat-m2-walk-sprint-jump-feel.md`

## Summary of Changes

1. **Snappy Variable-Height Jump Arc & Weighty Descent Gravity (`packages/sim/src/player/traversal-feel.ts`, `system.ts`):**
   - Passed live `jumpHeld` into `stepTraversalFeelMove` (trailing optional param, default `true` for full backward compatibility).
   - Added `lowJumpGravityMult: 1.42` when releasing Space early while ascending (`short-hop`, ~30–40% height control while preserving `>= 1.19 m` sprint short-hop at `0.40 s` for seamless MV2 Glider deploy) and `fallGravityMult: 1.55` on downward fall (descent completes measurably faster than ascent — weighty, crisp landings with zero floatiness), scaling cleanly with both open-ring `gravityG` and closed O'Neill cylinder radial `g(h)`.
   - Preserved `120 ms` coyote time, `120 ms` pre-landing jump input buffering, `1.35 m` walk / `1.65 m` sprint held full-hop apex, and `0` dynamic FOV / eye offsets under `reducedMotion`.
2. **Crisp Ground Traction, Zero Ice-Skating & Bounded Curb Step-Up (`packages/sim/src/player/capsule.ts`, `traversal-feel.ts`, `system.ts`):**
   - Upgraded ground braking (`groundDecelPerS: 20.0`), added direction-reversal counter-steering traction (`groundReversePerS: 26.0` — flips sprinting velocity cleanly in `< 150 ms` with zero ice-skating), and raised mid-air steering responsiveness (`airAccelPerS: 6.0`) while preserving horizontal launch momentum on key release.
   - Added zero-allocation bounded curb/terrace step-up (`maxStepHeightM` optional parameter in `stepCapsule`, `TRAVERSAL_FEEL.stepHeightM = 0.32 m`) strictly requiring clear headroom and a walkable flat top (`nh >= cos 45°`), so small curbs (`0.25 m`) glide seamlessly while tall ledges (`0.50 m`) and steep slopes (`60°`) remain 100% blocked.
   - Added silky exponential eye-height step smoothing (`applyTraversalStepSmoothing`, `stepEyeSmoothPerS: 18.0`, `0` under `reducedMotion`) plus additive `eyeStepOffsetM` & `gravityMultiplier` fields on `TraversalFeelState`.
3. **Touch Sprint Toggle & Instant Tactile Feedback (`packages/ui/src/panels/touch-controls/panel.ts`):**
   - Added a crisp Walk-mode `Run` Sprint toggle button (`data-action="run"`, `aria-pressed`, `grid-area: down`, `64×64 px`, WCAG AA `>= 4.5:1`) visible while walking (when Fly's `Down` button is hidden) and automatically hidden & disengaged when switching to Fly, on window `blur`, on `RELEASE_GAME_INPUT_EVENT`, or on `destroy()`.
   - Set `transition: none` on `.aw-touch-btn` so pressing `Fly` or `Run` never produces a transient dark-text-on-dark-background transition frame.
4. **Enabled by Default on Bare `/` (`apps/web/src/flags/input-touch-and-drag-look.ts`, `traversal-feel.ts`):**
   - Composed `'traversal-feel'` onto `opts.workerFlags` by default inside `input-touch-and-drag-look` (which is in `SKELETON_DEFAULT_FLAGS`), honouring `?flags=no-traversal-feel` / `-traversal-feel` opt-outs with zero eager `@arcward/sim` imports (`bundle-diet.test.ts` green).

## Verification

- `./node_modules/.bin/biome check packages/sim/src/player/ packages/ui/src/panels/touch-controls/ apps/web/src/flags/input-touch-and-drag-look.ts apps/web/src/flags/input-touch-and-drag-look.test.ts apps/web/src/flags/traversal-feel.ts`: **19 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit`, `packages/ui/tsconfig.json --noEmit`, `apps/web/tsconfig.json --noEmit`, `apps/web/tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/sim` Node Vitest (`src/player/`, `src/thermals/traversal-feel-craft-glider.test.ts`, `src/fly/`, `src/water/water.test.ts`, `src/cylinder-physics/traversal-integration.test.ts`): **9/9 files, 104/104 PASS (`3.22 s`)**
  - Hilly sprint tick CPU (`measureBudget`): **`41.36 us/tick`** (factor `1.00`, budget `< 300 us/tick`)
  - Base player controller tick (`measureBudget`): **`20.95 us/tick`** (factor `1.00`)
  - Craft + thermals + traversal-feel (`measureBudget`): **`10.87 us/tick`** (factor `1.00`)
- `@arcward/ui` Node + Chromium `1440×900` (`touch-controls/panel.test.ts` `1/1`, `touch-controls/panel.browser.test.ts` `16/16`, `463 ms`): **PASS**
- `@arcward/web` Node Vitest (`bundle-diet.test.ts` `3/3`, `input-touch-and-drag-look.test.ts` `3/3`, `traversal-feel.test.ts` `1/1`, `wire.test.ts` `6/6`): **PASS**
- `@arcward/web` real Chromium `mobile/integration.browser.test.ts` (emulated phone + bare `/` laptop): **PASS**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,107` modules, `2.60 s`)**
