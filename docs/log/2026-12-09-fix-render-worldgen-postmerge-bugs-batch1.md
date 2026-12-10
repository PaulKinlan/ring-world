# 2026-12-09 — Post-Merge Triage & `flight-autopilot` Modal/Focus/Escape/Forced-Colors Fixes (`Closes #2890, #3023`)

**Agent / Tool:** Antigravity swarm worker (`render-post`)
**Branch:** `antigravity/fix-render-worldgen-postmerge-bugs-batch1` (rebased onto `origin/main` `7f01f5a96`, verified after triage off `a80c3ec91b01276b1cc1ed72b472b560f3134b96`)

## 1. Triage of Assigned Open Issues vs `origin/main` (`a80c3ec91`)

- **`#2818` — Already fixed on `origin/main`:**
  - `packages/render/src/cloud-virga/placement.ts:76-77, 235-267` (`hashUnit16`, PR `#3320` / `c0506f120`) + `cloud-virga/pass.test.ts:83-105`.
  - `packages/ui/src/panels/world-lab/panel.ts:547-659` (`@media (forced-colors: active)` covers `button.aw-worldlab-showcase`, `.aw-worldlab-cat-badge`, `[aria-pressed="true"]`, `:focus-visible`, system colors only).
- **`#2928` — Already fixed on `origin/main`:**
  - `packages/render/src/diamond-dust/placement.ts:19` (`DIAMOND_DUST_PASS_ORDER = PASS_ORDER.clouds + 91 = 401`, PR `#3324` / `9f318bb30`) + `pass.test.ts:152` + `pass.browser.test.ts:71`.
  - `packages/worldgen/src/generators/{braided-delta-v1.ts:225, karst-towers-v1.ts:244}` (`ctx.tilesAround0 % step === 0` guard) + `nonpot-coarse-lod.test.ts:30`.
  - `packages/render/src/anticrepuscular-rays/{model.ts:17, pass.ts:342,357, pass.browser.test.ts:232}` (`AnticrepuscularRaysScratch.result`, 5-arg `applySharedColorViewport`, `0` `performance.now()`, `measureBudget`, PR `#3324`).
- **`#3000` — Already fixed on `origin/main`:**
  - `packages/worldgen/src/generators/{basalt-columns-v1.ts:249, mesa-buttes-v1.ts:239}` (`ctx.tilesAround0 % step === 0` guard) + `nonpot-coarse-lod.test.ts:30`.
  - `packages/render/src/noctilucent-clouds/{model.ts:139, pass.ts:113,377,404}` (`#packResult`, 5-arg `applySharedColorViewport`, PRs `#3287` & `#3531`).
- **`#2890` & `#3023` — Remaining items fixed here (`apps/web/src/flight-autopilot/boot.ts`):**
  - Already fixed on `origin/main`: `cylinder-cityglow` (`#2890` item 1, PR `#3331` / `95a7984c1`), `world-lab/panel.ts` (`#2890` item 3), `apps/collector/src/routes/{admin-activity.ts:33,61,234, admin-page.ts:200-223,669}` (`#3023` item 1, `#3335` / `#3213`), `oneill-mirror-glint` (`#3023` item 2, `#3222`), and `river-rapids` (`#3023` item 3, `#3222`).
  - **Still reproducible & fixed below:** `#2890` item 2 (`#2843`) + `#3023` item 4 (`#2966`) in `apps/web/src/flight-autopilot/boot.ts`.

## 2. Changes in `apps/web/src/flight-autopilot/`

- **`apps/web/src/flight-autopilot/boot.ts`:**
  1. **Capture `Escape` & modal guards:** Check `isEditableKeyTarget(e, doc)` before `Escape`, match `e.key === 'Escape' || e.code === 'Escape'`, require `!e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey`, guard `isCleanViewActive(doc)` and `hasOtherOpenDialog(doc, dialogEl)`, and extend `hasOtherOpenDialog` to detect visible `[aria-modal="true"]:not([hidden])` alongside `dialog[open]` (with `querySelector` fallback for minimal test stubs).
  2. **Clean View focus guard & `<dialog>` `'close'` sync:** Guard `pillBtn?.focus?.()` behind `!isCleanViewActive(doc)` inside `setOpen(false)` and a new `onDialogClose` listener registered via `dialog.addEventListener('close', onDialogClose)` (removed in `stop()`).
  3. **Padding backdrop click check:** Check `dialogEl.getBoundingClientRect()` inside `onDialogClick` so clicking inside the dialog's `16px` CSS padding (`e.target === dialogEl`) does not accidentally dismiss the modal.
  4. **Complete `@media (forced-colors: active)` coverage:** Added `CanvasText` rules for `.aw-fa-title`, `.aw-fa-sub`, `.aw-fa-section-label`, `.aw-fa-circuit-readout`, `.aw-fa-corridor-layout`, `.aw-fa-guard-text`, `.aw-fa-guard-text[data-guard-state="steering"]`, `.aw-fa-envelope-meta`, `.aw-fa-envelope-detail`, `.aw-fa-envelope-detail[data-warn="true"]`, `.aw-fa-hint`, `.aw-fa-status`, `ButtonFace`/`ButtonText` for `.aw-fa-kbd` and `.aw-fa-btn-desc`, `HighlightText` for `.aw-fa-btn[aria-pressed="true"] .aw-fa-btn-desc`, and disabled/focus-visible coverage for `.aw-fa-copy-btn` (zero `!important`).
- **`apps/web/src/flight-autopilot/flight-autopilot.test.ts`:**
  - Added deterministic unit coverage verifying `@media (forced-colors: active)` selectors, padding click preservation via `getBoundingClientRect()`, `<dialog>` `'close'` state sync + Clean View focus suppression, and capture `Escape` guards (editable target, modifier keys, Clean View, `[aria-modal="true"]`, unmodified disengage).

## 3. Verification (`EXIT=0`)

Verified on committed `HEAD` against `origin/main`:
- `biome check` on `boot.ts` & `flight-autopilot.test.ts`
- `tsc -p apps/web/tsconfig.json --noEmit`
- `vitest run --project node --repeats 5` on `src/flight-autopilot/flight-autopilot.test.ts`
- Full `@arcward/web` `vitest run --project node`
- `node --experimental-strip-types tools/check/src/cli.ts` (`17` checks)
- `pnpm --filter @arcward/tool-check test`
- `pnpm --filter @arcward/web run build`
