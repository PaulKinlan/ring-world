# 2026-12-09 — Fix `#3176`: `parhelic-circle` 5-arg viewports, `shared-directory` forced-colors/dialog/copy, and `agent-explorer` 20-gen personas

- **Tool / Model:** `[antigravity gemini-4-neon-high]` (`ui-craft`)
- **Branch:** `antigravity/fix-3176-parhelic-shared-directory-agent-personas`
- **Issue:** Refs `#3176` (`#3029` `parhelic-circle`, `#3108` `shared-directory`, `#3115` `agent-explorer/personas.ts`; `agent-explorer/boot.ts` intentionally untouched while open PR `#3070` owns it)

## What Changed

1. **`packages/render/src/parhelic-circle/{pass,pass.test}.ts` (`#3029`):**
   - Upgraded coalesced `sharedColorPass` `applySharedColorViewport` call to the 5-arg `(shared.encoder, targetW, targetH, ctx.width, ctx.height)` form and added 5-arg `applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height)` on the standalone `beginRenderPass(this.#passDesc)` fallback inside the existing nested `try/finally`.
   - Extended `pass.test.ts` to assert `640x360` standalone viewport/scissor and `#passDesc` object reuse.
2. **`apps/web/src/shared-directory/{boot,model,shared-directory.test,shared-directory.browser.test}.ts` (`#3108`):**
   - Upgraded `@media (forced-colors: active)` in `boot.ts` with `Canvas`/`CanvasText` containers/badges, `(0,2,0)` `:hover`/`:focus-visible` `ButtonFace`/`ButtonText` buttons, `(0,3,0)` `.aw-sd-primary` / `[aria-pressed="true"]` `:hover`/`:focus-visible` `Highlight`/`HighlightText`, `:disabled` `GrayText`, `Field`/`FieldText` inputs with `GrayText` placeholders, and `Highlight` `:focus-visible` outlines.
   - Added `getBoundingClientRect()` backdrop guard on dialog click and a native `<dialog>` `'close'` listener synced with Clean View `focus()` guards.
   - Upgraded `model.ts` `GENERATOR_LABELS` / `GENERATOR_SLUGS` to all `20` live generators (`badlands-hoodoos-v1`, `glacial-lagoons-v1`, `fist-of-god-v1`, `salt-flats-v1`, `cloud-forest-v1`), replaced legacy habitat class & label names with neutral Arcward terminology (`'Open Ring' | 'Island Three' | 'Deep Cylinder'`, `'Standard Open Ring'`), and added Chromium CSSOM assertions in `shared-directory.browser.test.ts`.
3. **`apps/web/src/agent-explorer/{personas,agent-explorer.test}.ts` (`#3115`):**
   - Added `'badlands-hoodoos-v1'` (`Badlands Hoodoos`) and `'glacial-lagoons-v1'` (`Glacial Lagoons`) commentary profiles for `20/20` generator coverage with unknown-generator fallback, and scrubbed legacy habitat/generator labels to neutral Arcward terminology (`'Open Ring' | 'Island Three' | 'Deep Cylinder'`, `'Standard Open Ring'`). Left `agent-explorer/boot.ts` untouched to avoid conflicting with open PR `#3070`.

## Verification

- `pnpm exec biome check` (`10` files): **PASS** (`0` issues)
- `pnpm --filter @arcward/render exec tsc --noEmit` & `pnpm --filter @arcward/web exec tsc --noEmit`: **PASS** (`0` errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/parhelic-circle/pass.test.ts`: **PASS** (`1/1` file, `5/5` tests; `packParhelicCircleUniformsInto` `normalised=0.00521 ms/frame`)
- `pnpm --filter @arcward/web exec vitest run --project node src/shared-directory/shared-directory.test.ts src/agent-explorer/agent-explorer.test.ts`: **PASS** (`2/2` files, `16/16` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated --no-file-parallelism src/parhelic-circle/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts`: **PASS** (`2/2` files, `3/3` tests in `1.82s`; Metal 3 `normalised=0.035 ms, f16=true, sw=false, cap=2.5 ms`)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated --no-file-parallelism src/shared-directory/shared-directory.browser.test.ts`: **PASS** (`1/1` file, `2/2` tests in `963ms`)
- `node tools/check/src/cli.ts`: **PASS** (`16/16` checks)
- `pnpm --filter @arcward/web build`: **PASS** (`1,863` modules)
