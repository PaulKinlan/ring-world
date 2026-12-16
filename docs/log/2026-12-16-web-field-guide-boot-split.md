# Session Log: Modularize `apps/web/src/field-guide/boot.ts`

- **Date:** 2026-12-16
- **Issue:** Closes `#7013` (Refs `#5374`)
- **Author:** `[antigravity worker]`
- **Branch:** `antigravity/web-field-guide-boot-split-7013` (off `origin/main@c72846fe9`, merged `origin/main@3f2c5495d`)

## Summary of Changes

Split `apps/web/src/field-guide/boot.ts` (`1,495` LOC) into cohesive, strictly acyclic `<= 600` LOC modules under `apps/web/src/field-guide/boot/` and removed `"apps/web/src/field-guide/boot.ts": 1495` from `tools/check/src/ratchets/god-files-allowlist.json` (`-1,495` cap LOC):

- `apps/web/src/field-guide/boot/types.ts` (`153` LOC): shared constants (`STYLE_ID`, `DEFAULT_SAMPLE_MS`, event names, `TAB_ORDER`), `AttachFieldGuideOptions`, `FieldGuideController`, `FieldGuideDomRefs`, and `FieldGuideEventHost`.
- `apps/web/src/field-guide/boot/helpers.ts` (`221` LOC): `FIELD_GUIDE_CSS`, ref-counted style attach/release (`acquireStyle`), `readCurrentFieldGuideContext`, `copyFieldNoteToClipboard`, `resolveWeatherSeverity`, storage/event/metric format helpers.
- `apps/web/src/field-guide/boot/render.ts` (`316` LOC): `syncFieldGuideTabs`, `renderBiomesSection`, `renderFieldGuideHud`, and card builders.
- `apps/web/src/field-guide/boot/dom.ts` (`424` LOC): `createEmptyFieldGuideDomRefs`, `mountFieldGuideDom` (zero `innerHTML` modal dialog/pill/tabs/search DOM, bounds backdrop click check, keyboard tab nav, and AI translate trigger).
- `apps/web/src/field-guide/boot/events.ts` (`280` LOC): `attachFieldGuideEvents` (`arcward:open-field-guide`, capture-phase `Escape`/hotkey, weather, `storage`, deduped live discoveries, fauna/audio/photo cues).
- `apps/web/src/field-guide/boot.ts` (`421` LOC): barrel preserving 100% of value/type exports (`AttachFieldGuideOptions`, `FieldGuideController`, `FIELD_GUIDE_CSS`, `attachFieldGuide`).
- `apps/web/src/field-guide/boot-barrel.test.ts` (`48` LOC): export parity, strict `<= 600` LOC checks, and DFS acyclic import DAG verification across `boot.ts` and `boot/*.ts`.

## Verification

- `pnpm --filter @arcward/web exec vitest run --project node src/field-guide/ src/flags/defer-slice-2c.test.ts src/flags/clean-view-coverage.test.ts src/tool-dock/field-guide-launcher.test.ts`: `7/7` test files, `34/34` tests passed (`4.11s`).
- `pnpm --filter @arcward/web typecheck` and `node tools/check/src/cli.ts`: passed (`24/24` repo checks).
- Stage-1 off-GPU `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none`: passed on `1fe8876dd` in `10 s` (after `7d9d4716f` in `51 s`; `repo checks: passed in 3.3 s`; `@arcward/web:test:node`: `493` files / `2,961` tests passed; `Tasks: 7 successful, 7 total`; `bundle-budget: passed`).
- Stage-2 Chromium + full `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict`: passed on merged head `c45e87261` in `145 s` (`repo checks: passed in 4.3 s`; `@arcward/tool-check:test:node`: `33/33` files / `241/241` tests; `@arcward/web:test:node`: `495/495` files / `2,969/2,969` tests; `@arcward/collector:test:browser` passed; `@arcward/web` `chromium-isolated`: `147/147` files / `517/517` tests; copy fallback: `22 passed | 1 skipped (23)` files / `76 passed | 2 skipped (78)` tests in `23.98s`; `browser tests (full): passed in 99.1 s`; `bundle-budget: passed`).
