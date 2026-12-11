# Stabilize `mobile/integration.browser.test.ts` Laptop Layout Parity Check (`Closes #4838`)

- **Date:** 2026-12-11
- **Agent / Tool:** `[antigravity auto]` (`render-terrain`)
- **Branch:** `antigravity/fix-4838-mobile-integration-laptop-flake`
- **Issue:** `Closes #4838`

## Root Causes

Three asynchronous layout races caused `apps/web/src/mobile/integration.browser.test.ts > a laptop is unchanged (1280x720, mouse)` to flake under parallel Vitest load:

1. **Invisible / zero-height `contextual-hud`-collapsed panels (`"craft": "988,672 280x0"` vs `"988,668 280x0"`):** `contextual-hud` (`defaultEnabled: true`, `apps/web/src/contextual-hud/boot.ts`) hides dormant panels (`thermals`, `caves-hud`, `weather-hud`, `craft`) via CSS (`opacity: 0; visibility: hidden; max-height: 0; transform: translateY(4px); transition: 220ms`) rather than `[hidden]` or `display: none`. `overlayLayout()` checked only `el.hidden || cs.display === 'none'`, capturing the 4 px `translateY(4px)` transition on an invisible `280x0` box.
2. **Cold vs. warm dynamic-import race (`caves-hud: "hidden"` vs `"12,468 264x156"`):** `p.sk.applied` resolves once `flag.apply(app)` starts its dynamic `import()` without awaiting it. Under heavy load, the 300 ms equality loop could break before `contextual-hud` finished importing on one boot while the warm-cached second boot captured a different transient state.
3. **Unawaited first sim `view` (`mode: "920,172 348x52"` vs `"1016,172 252x52"`):** `[data-panel="mode"]` hides its inline `.aw-mode-readout` (`252 px` wide, right-aligned at `1268 px`) until `onboarding-boot.ts` receives the first sim `view` (`altitudeM` / `address.sector`) and unhides the readout (`348 px` wide, right-aligned at `1268 px`). `laptopPage()` never awaited that first sim `view` before reading panel geometry.

Note: the secondary flake noted in `#4838` comment #1 (`apps/web/src/live-presence/net-worker.browser.test.ts` placeholder `:slot-` IDs) was already fixed on `main` by `#4986` / `#4987`.

## Changes

- **`apps/web/src/mobile/integration.browser.test.ts`:**
  - `overlayLayout()`: treats panels with `visibility: hidden`, `opacity: 0`, or zero bounding area (`width <= 0 || height <= 0`, exempting `audio-captions` which anchors at bottom with 0 height before its first cue pill) as `'hidden'`.
  - `hasFinitePanelAnimation()`: detects running finite CSS transitions/animations on `#arcward-ui [data-panel]` while ignoring infinite keyframe animations.
  - `laptopPage()`: awaits `html[data-chud-active="true"]` when `contextual-hud` is active in `p.sk.flags`, awaits the first sim `view` + populated `[data-panel="mode"] [data-role="mode-readout"]`, and requires `!hasFinitePanelAnimation()` plus two consecutive identical `overlayLayout()` captures `250 ms` apart.

## Verification

- Off-GPU check (`7a93f0edc`): `pnpm check --browser=none` -> `pnpm check passed on 7a93f0edc in 16 s` (`0` cached, `4/4` tasks, `19/19` repo checks, `@arcward/web:test:node` `306/306` / `1,771/1,771` in `7.71 s`).
- Real Chromium targeted repeats: `pnpm --filter @arcward/web exec vitest run --project chromium-isolated --repeats 5 src/mobile/integration.browser.test.ts` -> `1/1` files, `2/2 × 5` tests PASS (`54.14 s`, `0` flakes).
- Full uncached workspace + Chromium check (merged onto green `8c824ff1a` while `PR #5028` syncs `#4965` `signal-fires` into `render-pass-flags.ts`):
  - `pnpm install --frozen-lockfile --prefer-offline && pnpm check`
  - `pnpm check passed on f93b812c0 in 55 s` (`19/19` repo checks `2.6 s`; `@arcward/web:test:node` `307/307` files / `1,780/1,780` tests `9.92 s`; `@arcward/web:test:browser` `chromium-isolated` `104/104` / `296/296` `26.07 s` + `vitest.copy.config.ts` `22 passed | 1 skipped (23)` / `72 passed | 2 skipped (74)` `13.40 s`).
