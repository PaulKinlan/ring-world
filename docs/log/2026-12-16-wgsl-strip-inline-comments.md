# WGSL Build Stripping: Trailing Inline Comments & Trailing Whitespace (`#6871`)

Date: 2026-12-16
Issue: `#6871` (`Refs #5374, #6534`)
Branch: `antigravity/wgsl-strip-inline-comments-6871`

## Findings on Leading Indentation vs. Runtime Shader Anchors

Running the `apps/web/dev/wgsl-strip.test.ts` repo-wide anchor parity guard (`violationsFor(() => true)`) with leading indentation trimmed broke **126** existing runtime string anchors across `packages/render/src/**/*.ts` (for example `'  @builtin(position) pos: vec4<f32>,'`, `'  wind: vec4<f32>,'`, `'    textureStore(packedOut, ...)'`, and `'        // @terrain-land-spec-begin'`). Because `#6871` keeps `packages/render/**` untouched, `stripWgslSource` preserves leading indentation byte-for-byte while stripping unblocked trailing inline `// ...` comments and trailing horizontal whitespace.

## Changes Made

1. **`apps/web/dev/wgsl-strip.ts` (`133` LOC):**
   - Added `stripInlineCommentAndTrailingWs(raw, blockDepthIn)` tracking WGSL nestable block comment depth (`/*` / `*/`) across kept lines.
   - Strips unblocked (`blockDepth === 0`) trailing inline `// ...` comments while preserving `// @...` anchor markers (both whole-line and inline) and ignoring `//` tokens inside `/* ... */` blocks.
   - Trims trailing horizontal whitespace (`trimEnd()`) on every kept line while preserving CRLF `\r\n` endings, line order, leading indentation, and trailing newline state.
2. **`apps/web/dev/wgsl-strip.test.ts` (`555` LOC):**
   - Updated the `stripWgslSource` baseline test for trailing inline `//` comment and trailing whitespace removal with leading indentation preserved.
   - Added unit tests covering inline `// @...` preservation, nested `/* /* ... */ // ... */` block-comment safety, `// /*` false-open prevention, and CRLF preservation after inline comment trimming.
   - Confirmed `violationsFor(stripsWgslFile)` and `violationsFor(() => true)` both return `[]` (`0` broken anchors across all 100+ render WGSL sources).

## Measured Bundle & WGSL Savings

| Target | Baseline (line-only strip, `origin/main@c066e63c0`) | After (`#6871`) | Delta vs. baseline |
| --- | --- | --- | --- |
| `default-passes-*.js` raw | `653,869 B` | `653,418 B` | `-451 B` |
| `default-passes-*.js` Node gzip | `179,529 B` | `179,127 B` | `-402 B` |
| All `packages/render/src/**/*.wgsl` raw | `1,703,039 B` (`2,111,158 B` unstripped) | `1,696,362 B` | `-6,677 B` (`-414,796 B` vs. unstripped) |
| All `packages/render/src/**/*.wgsl` gzip | `406,077 B` (`588,291 B` unstripped) | `402,751 B` | `-3,326 B` (`-185,540 B` vs. unstripped) |

## Verification

- `apps/web/dev/wgsl-strip.ts` (`133` LOC) `<= 600` LOC.
- `pnpm exec biome check apps/web/dev/wgsl-strip.ts apps/web/dev/wgsl-strip.test.ts`: 0 issues.
- `pnpm --filter @arcward/web exec vitest run dev/wgsl-strip.test.ts`: `9/9` passed (`0` anchor violations).
- `@arcward/web` Node suite, `tsc --noEmit`, `cli.ts`, and `pnpm check --strict --browser=none`: see PR check comments.
