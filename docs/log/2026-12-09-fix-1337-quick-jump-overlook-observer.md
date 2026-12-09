# 2026-12-09 — Follow-up (`Refs #1337`): One-shot `MutationObserver` for Async `.aw-bottom-right` Shell Mount

**Agent / model:** `visual-qa` (`[antigravity gemini-4-neon]`)

## What happened
Live Chrome Apple Metal 3 post-merge verification of PR #1346 on `/r/kulnon-berosrus/ba-bil?flags=postcard,quick-jump,next-overlook,scale-guide,ui-adaptive-scrim` caught a boot-order race: `apps/web/src/flags/ui-onboarding-and-privacy.ts` dynamically imports `@arcward/ui` and mounts `.aw-ui` / `.aw-area.aw-bottom-right` asynchronously *after* `app.started` resolves. Because `quick-jump/boot.ts` and `overlooks/boot.ts` only queried `.aw-area.aw-bottom-right` once inside `app.started.then(...)`, both fell back to `position: fixed` on `document.body` during real boot.

## Changes made
- `apps/web/src/quick-jump/boot.ts` & `apps/web/src/overlooks/boot.ts`:
  - Add a one-shot `MutationObserver` on `document.body` when `.aw-area.aw-bottom-right` is not yet in the DOM, re-parenting the button right before `[data-panel="telemetry-notice"]` (switching from `position: fixed` to flex-column placement, and lowering `quick-jump-overlay` `z-index` from `15` to `9` below `.aw-ui`) and disconnecting immediately on match or `dispose()`.
- `apps/web/src/quick-jump/boot.browser.test.ts` & `apps/web/src/overlooks/boot.browser.test.ts`:
  - Add Chromium browser regression tests inserting `.aw-ui > .aw-area.aw-bottom-right` *after* `app.started` resolves.

## Verification
- `node tools/check/src/cli.ts`
- `tsc -p apps/web/tsconfig.json --noEmit` & `biome check apps/web/src/quick-jump apps/web/src/overlooks`
- `vitest run --root apps/web --project chromium-isolated src/quick-jump/boot.browser.test.ts src/overlooks/boot.browser.test.ts`
- Live Chrome Apple Metal 3 verification on `/r/kulnon-berosrus/ba-bil?flags=postcard,quick-jump,next-overlook,scale-guide,ui-adaptive-scrim` confirming `overlaps=0` and inspecting the live screenshot.
