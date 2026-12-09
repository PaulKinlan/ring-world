# 2026-12-09 Defensive & a11y hardening of core @arcward/ui runtime

Agent: `[antigravity gemini-flash-next]` (`ui-craft` worker)
Branch: `antigravity/fix-ui-core-runtime-guards`

## What changed

- `packages/ui/src/format.ts`:
  - Stripped `-0` across `sig`, `groupInt`, `formatLength`, `formatDuration`, `formatGravity`, `formatScale`, `formatMs`, and `formatBytes` (including `Intl.NumberFormat` rounding tiny negatives like `-1e-25` to `"-0"`, and `formatMs(-0.001)` rounding to `"-0.00 ms"`).
  - Fixed `formatMs` decimal threshold to compare `Math.abs(ms) < 10` instead of signed `ms < 10`, and formatted `>= 1e9` ms / `>= 1e21` bytes / `>= 1e15` gravity via `sig` to avoid scientific-notation output.
- `packages/ui/src/scrim.ts`:
  - Guarded non-number inputs in `scrimAlphaForLuminance` with strict `[SCRIM_ALPHA_MIN, SCRIM_ALPHA_MAX]` clamping (`0.76..0.88`), and guarded non-string / `-0` inputs in `parseDatasetLuminance`.
- `packages/ui/src/mobile-layout.ts`:
  - Sanitized zero/negative/non-finite viewport dimensions in `thumbZones`, rejected inverted/zero-area/non-finite `Box` rects in `overlaps` & `inThumbZone`, and rejected `0`/negative/non-finite window sizes in `isPortrait` & `phoneLayoutApplies`.
- `packages/ui/src/dom.ts`:
  - Added null/non-object guards in `h`, `setText`, and `setAttr` with safe string coercion and unchanged no-op fast paths (`0` `innerHTML`).
- `packages/ui/src/mount.ts`:
  - Added root/`ownerDocument` validation and stub-DOM safe helpers (`appendChildren`, `isHtmlEl`, `hostContains`, `hasModal`, `safeRun`, `eventTarget`).
  - Ignored IME composing (`e.isComposing`), Shadow DOM `composedPath()[0]`, and ARIA `textbox`/`searchbox`/`combobox` typing targets across overlay hotkeys; enforced modal blocks for both `dialog[open]` and `[aria-modal="true"]`.
  - Isolated per-panel errors across `panel.mount()`, `render()`, `setVisible()`, `records()`, and `destroy()` so one broken panel never bricks or starves siblings or leaves host DOM attached, while keeping double `destroy()` an idempotent no-op.
- `packages/ui/src/format.test.ts`, `packages/ui/src/scrim.test.ts`, `packages/ui/src/mobile-layout.test.ts`, `packages/ui/src/mount.test.ts`:
  - Added pure-Node Vitest unit tests covering all guards, teardown isolation, modal/IME/Shadow DOM blocking, and `-0`/extreme number formatting.

## Verification
- `pnpm --filter @arcward/ui lint && pnpm --filter @arcward/ui typecheck`: PASS (`193` files, `0` warnings)
- `pnpm --filter @arcward/ui exec vitest run --project node`: PASS (`50/50` files, `171/171` tests)
- `pnpm --filter @arcward/web exec vitest run --project node`: PASS
- `pnpm --filter @arcward/web build`: PASS
- `node tools/check/src/cli.ts`: PASS
