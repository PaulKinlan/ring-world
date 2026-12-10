# 2026-12-10 — fix(ui/help): tighten commit/health URL validation, enforce own-property & control-char guards, prevent mobile Close clipping

Tool/model: `antigravity gemini-4-neon` (`m2-world`)

## What was found

Auditing the bare-`/` Help & Controls modal (`packages/ui/src/panels/help/`):

1. **Loose URL validation in `sanitizeCommitUrl` & `sanitizeHealthUrl` (`types.ts`):**
   - `sanitizeCommitUrl` only checked `startsWith('https://github.com/')`, accepting arbitrary third-party GitHub repos, `..` path traversal, query/hash injection, and control bytes.
   - `sanitizeHealthUrl` only checked `startsWith('/') && !startsWith('//')`, accepting backslash protocol-relative paths (`/\evil.example/health`), whitespace, and CRLF control bytes.
2. **Prototype-chain reads & unstripped control characters (`types.ts`, `panel.ts`):**
   - `parseHealthBuildResponse` and `resolveHelpBuildMetadata` read metadata fields without `Object.hasOwn` or array checks, and did not strip C0/C1/DEL control chars or bound `builtAt` / `shortCommit` lengths.
   - `onOpenEvent` read `detail.open` without `!Array.isArray(d) && Object.hasOwn(d, 'open')`.
3. **Mobile dialog header flex-shrink & grid overflow (`panel.ts`):**
   - `dialog.aw-help-dialog` lacked `box-sizing: border-box;`, `.aw-help-head > div` lacked `min-width: 0;`, `button.aw-help-close` lacked `flex-shrink: 0; white-space: nowrap;`, and `.aw-help-grid` used `minmax(17.5em, 1fr)` instead of `minmax(min(17.5em, 100%), 1fr)`.

## What was changed

- `packages/ui/src/panels/help/types.ts`: parsed `commitUrl` via `new URL()` strictly pinning `https://github.com/PaulKinlan/ring-world/commit/<7..40 hex>` (no userinfo/port/query/hash/traversal); rejected `\\`, whitespace, and C0/C1/DEL control chars in `sanitizeHealthUrl`; enforced `Object.hasOwn` + non-array checks and control-char/length sanitization (`shortCommit <= 12`, `builtAt <= 64`) in `resolveHelpBuildMetadata` and `parseHealthBuildResponse`.
- `packages/ui/src/panels/help/panel.ts`: added `box-sizing: border-box`, `.aw-help-head > div { min-width: 0 }`, `flex-shrink: 0; white-space: nowrap` on `.aw-help-close`, `minmax(min(17.5em, 100%), 1fr)` on `.aw-help-grid`, and `Object.hasOwn` check in `onOpenEvent`.
- `packages/ui/src/panels/help/panel.test.ts`: added regression tests for all URL, prototype, control-char, and CSS hardening fixes.

## Verification

- `./node_modules/.bin/biome check packages/ui/src/panels/help/`: 0 issues.
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: 0 errors.
- `node tools/check/src/cli.ts`: 17/17 PASS.
- `./node_modules/.bin/vitest run --root packages/ui --project node`: full `@arcward/ui` Node suite PASS.
- `./node_modules/.bin/vitest run --root packages/ui --project chromium-isolated src/panels/help/panel.browser.test.ts`: real Chromium PASS.
