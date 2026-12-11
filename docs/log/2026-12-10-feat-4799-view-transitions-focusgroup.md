# 2026-12-10: Progressive View Transitions, `focusgroup` & `interestfor` HUD helpers (`#4799` Slice 2)

Tool: Antigravity (`gemini-flash-next`). Refs `#4799` (`docs/design/38-chrome-capabilities.md`).

## Scope & changes

Added purely progressive, zero-cold-boot HUD transition and accessibility attribute helpers (`0 B` added to bare `/`):

- **`apps/web/src/hud/view-transition.ts`:**
  - Added `evaluateHudViewTransition`, `runHudViewTransition`, `isHudViewTransitionActive`, and `cancelActiveHudViewTransition` wrapping `document.startViewTransition`.
  - Enforces strict bypasses to synchronous fallback when `startViewTransition` is absent, `document.visibilityState === 'hidden'`, `prefers-reduced-motion: reduce` (media query, `.aw-reduced-motion` root/body class, or option) or `forced-colors: active` is set, or a callback invokes `runHudViewTransition` re-entrantly on the same `Document`.
  - Handles concurrent active transitions (`overlap: 'fallback' | 'skip-previous'`), legacy fallback if `{ update, types }` throws before running `update`, `ran` guard preventing double invocation, and safe `.catch()` attachment on internal `ViewTransition` promises.
- **`apps/web/src/hud/progressive-a11y.ts`:**
  - Added `supportsFocusgroup`, `buildFocusgroupValue`, `applyFocusgroup`, `applyFocusgroupNone`, `supportsInterestFor`, `applyInterestFor`, and `createProgressiveA11yScope`.
  - Strictly feature-detected (`focusgroup`/`focusGroup` and `interestForElement`/`interestfor`): returns no-op cleanups without mutating the DOM when unsupported, and returns idempotent reverse-order cleanups restoring exact prior `focusgroup`, `interestfor`, `id`, and `popover="hint"` attributes and unbinding `interest` / `loseinterest` listeners when supported.
- **Tests:** added `apps/web/src/hud/view-transition.test.ts` and `apps/web/src/hud/progressive-a11y.test.ts`.

## Verification (off-GPU)

- `biome check`: `4` files passed (`0` warnings).
- `vitest run --project node --repeats 10 src/hud/view-transition.test.ts src/hud/progressive-a11y.test.ts`: `2/2` files (`6/6` tests × 10) passed in `183 ms`.
- Off-GPU full check (`pnpm install --frozen-lockfile --prefer-offline && pnpm check --browser=none`): `19/19` repo checks, `@arcward/web` `lint`, `typecheck`, `build`, and `test:node` verified cleanly on HEAD (`0` bare `/` impact, zero Chromium/GPU touched).
