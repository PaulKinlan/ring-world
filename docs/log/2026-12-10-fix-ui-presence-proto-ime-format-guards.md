# 2026-12-10 — Harden `ui/presence` event/beacon own-property guards, control-char sanitization, IME Escape, extreme format bounds & hook isolation

**Agent:** `m2-world` (`[antigravity gemini-4-neon]`)  
**Branch:** `antigravity/fix-ui-presence-proto-ime-format-guards`

## What I did

Hardened `packages/ui/src/panels/presence/{types.ts,panel.ts}`:

1. **`types.ts`:**
   - Exported `MAX_PRESENCE_TEXT_LEN = 96`.
   - Fixed `formatAngularOffsetDeg(1e308)` overflowing to `"+Infinity°"` (returns `'0°'` on non-finite degrees).
   - Fixed `formatChordDistance` rounding boundary (`999.9 -> '1.0 km'` instead of `'1000 m'`) and guarded scientific-notation `10 ** exp` / `mantissa` finiteness for extreme values.
   - Added safe `default` fallbacks to `formatActivityLabel` (`'Exploring'`) and `formatVisibilityLabel` (`'Stealth (hidden)'`).
2. **`panel.ts`:**
   - Added 5th Clean View CSS selectors (`.aw-clean .aw-panel.aw-p-presence`, `.aw-clean .aw-presence-layer`, zero `!important`).
   - Added IME composition (`isComposing || keyCode === 229`) and ARIA modal dialog (`[role="dialog"][aria-modal="true"]:not([hidden])`) guards on Escape keydown.
   - Hardened `onPresenceEvent` against arrays and prototype-inherited `detail` fields (`!Array.isArray` + `Object.hasOwn`), validated `overlayVisible`/`visibility`/`filter`/`beacons`/`totalExplorers`/`readView`, sanitized beacon `id`/`sector` against C0/C1/DEL control chars, and isolated `api.readViewSnapshot`, `bridgeReadView`, `requestAnimationFrame`, `cancelAnimationFrame`, and `doc.dispatchEvent` in `try/catch`.
3. **Tests:** Extended `presence.test.ts` and `panel.test.ts`.

## Checks

- `./node_modules/.bin/biome check packages/ui/src/panels/presence/` — `6` files, `0` issues
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit` — `0` errors
- `node tools/check/src/cli.ts` — `17/17 PASS`
- `./node_modules/.bin/vitest run --root packages/ui --project node` — `57/57` files, `260/260 PASS` (`858 ms`)
- `./node_modules/.bin/vitest run --root packages/ui --project chromium-isolated src/panels/presence/presence.browser.test.ts` — `1/1` file, `4/4 PASS` (`157 ms`, `panelUpdate(24) = 0.0131 ms` vs `0.200 ms` budget)
