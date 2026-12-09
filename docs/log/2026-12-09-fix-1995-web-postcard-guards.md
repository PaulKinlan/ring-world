# 2026-12-09 — Fix #1995: Web Postcard Ring-Switch, Style Ref-Count & Codec Guards

- **Agent / Model:** `antigravity gemini-4-neon` (swarm worker `testkit-fix`)
- **Issue:** #1995
- **Branch:** `antigravity/fix-1995-web-postcard-guards`

## Summary of Changes

Strictly scoped to `apps/web/src/postcard/**`:

1. **`apps/web/src/postcard/boot.ts`**
   - Subscribed to `app.onRingChange` to clear cached `lastView` immediately on ring switch so postcard captions never stamp the departing ring's coordinates or sim time.
   - Guarded `offView` and `readCaptionInput()` against non-finite `pos`, `look`, and `timeS`, and isolated teardown calls (`offView`, `offRing`, `workerCapture.dispose`, `handle.dispose`) with idempotent `stopped` guarding.
2. **`apps/web/src/postcard/worker-capture.ts`**
   - Sanitized `timeoutMs` and `req.maxDim` against `NaN`, non-finite, and non-positive values.
   - Validated `msg.rgba instanceof ArrayBuffer` and safe-integer `msg.width` / `msg.height` / `width * height * 4` in `capturedFrame` replies, and isolated `off()` in `dispose()` so timers and pending requests always clear.
3. **`apps/web/src/postcard/png-meta.ts`**
   - Rejected non-zero-length `IEND` chunks in both `embedPostcardPngMetadata()` (`RangeError`) and `readPostcardPngMetadata()` (`null`) instead of slicing 12 bytes out of a malformed `IEND`.
   - Guarded non-`Uint8Array`, nullish `meta`, and non-string text inputs.
4. **`apps/web/src/postcard/compose.ts`**
   - Replaced prototype-chain lookup on `RING_CLASS_LABELS` with `Object.hasOwn(RING_CLASS_LABELS, trimmed)` in `formatRingClassLabel()`.
   - Guarded opaque/invalid `origin` (such as `'null'`) in `formatPostcardUrl()` by falling back cleanly to the canonical path, and guarded non-string inputs in `postcardFilename()`.
5. **`apps/web/src/postcard/overlay.ts`**
   - Ref-counted the shared `#aw-postcard-style` `<style>` element via `dataset.refCount` so disposing one overlay does not strip styles from a concurrent mount.
   - Extended `isEditableTarget()` to check ancestor elements of text nodes and checked both `e.target` and `doc.activeElement` on `KeyP`; isolated `refreshPreview()` and `URL.revokeObjectURL()`.
6. **Tests**
   - Expanded `png-meta.test.ts`, `compose.test.ts`, `worker-capture.test.ts`, and `postcard.browser.test.ts` to cover every guard above.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/web exec tsc --noEmit`: PASS
- `pnpm exec biome check apps/web/src/postcard`: PASS
- `pnpm --filter @arcward/web exec vitest run --project node src/postcard/png-meta.test.ts src/postcard/compose.test.ts src/postcard/worker-capture.test.ts`: PASS
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/postcard/postcard.browser.test.ts`: PASS
