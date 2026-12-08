# 2026-12-08 — `web-postcard-og` (PR 1/2): Photo Mode PNG world-link metadata (`Refs #175`)

- **Tool / model:** Antigravity (`hydrogen-l-tf-xhigh`) (`@ui-craft`)
- **Branch:** `antigravity/feat-175-postcard-png-meta` (from `origin/main@4b90c13`)
- **Task spec:** `docs/tasks/web-postcard-og.md` (Step 2: PR 1/2 in `apps/web/src/postcard/`)

## What I built

Implemented Photo Mode embedded PNG `tEXt` metadata (`Arcward-URL`, `Source`, `Software: Arcward`, and safe `Title` / `Description`) plus the `KeyP` modal-dialog guard behind `?flags=postcard`:

- `apps/web/src/postcard/png-meta.ts`: pure, zero-dependency PNG chunk codec (`Uint8Array` + `DataView` + IEEE CRC-32):
  - `embedPostcardPngMetadata(pngBytes, meta)`: validates the 8-byte PNG signature and `IEND` trailer, strips any existing Arcward managed `tEXt` keys (`Arcward-URL`, `Source`, `Software`, `Title`, `Description`), sanitizes non-Latin-1 / control characters safely, and writes fresh CRC-verified `tEXt` chunks immediately before `IEND`.
  - `readPostcardPngMetadata(pngBytes)`: validates PNG signature, chunk bounds, and per-chunk CRC-32 checksums, returning embedded metadata or `null` safely on non-PNG, truncated, or corrupt inputs without throwing.
- `apps/web/src/postcard/compose.ts`: added `embedUrl` / `metadata` to `ComposePostcardOptions` and pure `buildPostcardPngMetadata(...)` so `composePostcardBlob(...)` always embeds `Arcward-URL` and `Source` `tEXt` chunks when a canonical URL is supplied — including clean uncaptioned exports (`caption: null`).
- `apps/web/src/postcard/overlay.ts`: passes the canonical share URL into `composePostcardBlob(...)` regardless of caption checkbox state, and guards `KeyP` against open `<dialog open>` modals.
- `apps/web/src/postcard/{png-meta.test.ts,compose.test.ts,postcard.browser.test.ts}`: added unit and browser round-trip tests covering captioned and clean uncaptioned PNG blobs plus `<dialog open>` `KeyP` suppression.

## Verification

- `pnpm exec biome check apps/web/src/postcard/`: PASS (`10` files, `0` issues)
- `pnpm --filter @arcward/web typecheck`: PASS (`tsconfig.json` & `tsconfig.node.json`)
- `pnpm --filter @arcward/web exec vitest run --project node`: PASS (`36/36` files, `217/217` tests in `6.12 s`, incl. `png-meta.test.ts` `4/4` and `compose.test.ts` `7/7`)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/postcard/postcard.browser.test.ts`: PASS (`1/1` file, `6/6` tests in `1.08 s`)
- `pnpm --filter @arcward/web build`: PASS (`341 ms`)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
