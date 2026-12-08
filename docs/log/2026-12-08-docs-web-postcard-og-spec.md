# 2026-12-08 — Author `docs/tasks/web-postcard-og.md` task spec (`Refs #175`)

**Tool / model:** `antigravity gemini-4-neon`
**Issue:** `Refs #175`
**Branch:** `antigravity/docs-175-web-postcard-og-spec`

## What changed

Authored `docs/tasks/web-postcard-og.md` (Wave 13, M2) specifying dynamic Open Graph postcard link previews in `apps/collector` and Photo Mode PNG `tEXt` world-link metadata embedding in `apps/web/src/postcard/`.

Key architectural details grounded in the live codebase:
1. **Zero manual Cloudflare setup or secrets:** `apps/collector/wrangler.jsonc` has no R2 bucket and Paul's policy forbids manual Cloudflare API tokens / `wrangler secret put` steps. Instead, `apps/collector/src/og/render-png.ts` renders deterministic `1200×630` PNG cards on demand using Web Standards `CompressionStream('deflate')` + CRC-32 (zero new npm dependencies, immutable edge caching).
2. **Header isolation safety (`apps/collector/src/headers.ts`):** Observed that `withHeaders` applies `Cross-Origin-Resource-Policy: same-origin` globally, which would block social/chat link unfurlers from loading `og:image`. The spec restricts `Cross-Origin-Resource-Policy: cross-origin` strictly to `/_/og/card.png` while preserving full `COOP`/`COEP`/`CORP: same-origin` on every other route.
3. **Moderation safety (`docs/design/22-multiplayer.md`):** Unverified arbitrary typed ring names never appear in `og:title`, `og:description`, or `og:image:alt` — only verified presets and blocklist-checked deterministic generated names display; unverified names render a neutral ring-class title alongside the deterministic arch preview.
4. **Client PNG `tEXt` metadata + audit fix (`apps/web/src/postcard/`):** Pure zero-dep PNG `tEXt` writer/reader embedding `Arcward-URL` / `Source` into both captioned and clean exports, plus fixing an uncovered `KeyP` hotkey bug spotted during the audit of `apps/web/src/postcard/overlay.ts:512-514` (currently triggers even when a modal `<dialog open>` is active).
5. **Layer/lockfile discipline:** Calls out the tiny prerequisite `dependencies` PR adding workspace packages `@arcward/address` and `@arcward/ringspec` to `apps/collector/package.json` (`Layer 7 -> Layer 2/3`) per `AGENTS.md` Rule 5.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm tasks`: PASS (`web-postcard-og [M]` listed cleanly in Wave 13 with valid dependency graph, no unknown tasks, no cycles)
- Held PR without auto-merge pending `claude planning` / Paul review per `AGENTS.md`.
