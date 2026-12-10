# MCP Connect v5 Option B NaN Bands, Health Control-Char Safety, URL/Coord Bounds & Clean View Dialog Hardening (`apps/web/src/mcp-connect/**`)

- **Date:** 2026-12-10
- **Author:** `[antigravity gemini-4-neon]` (`contracts`)
- **Branch:** `antigravity/feat-web-mcp-connect-v5-hardening`
- **Scope:** `apps/web/src/mcp-connect/{model.ts,boot.ts,mcp-connect.test.ts,mcp-connect.browser.test.ts}`

## Summary

Hardened the `?flags=mcp-connect` ("Invite an AI Agent") model, prompt/URL generators, and WCAG 2.2 AA dialog CSS (`apps/web/src/mcp-connect/**`):

1. **Option B `NaN` Bands & Explorer Prompt Coord Safety (`model.ts`):**
   - Updated `describeOptionBBands` so non-finite `bands` (`NaN`/`Infinity`) on `ends === 'caps'` + trimmed lowercase `oneill-banded-v1` defaults cleanly to `3L+3W` (`6` strips), while preserving explicit Option A (`bands < 2`) and open rings.
   - Guarded `absS(input.pos)` in `buildExplorerPrompt` with `Number.isFinite` so extreme `ts0 = 1e308` or non-finite coordinates never print `s = NaN m` / `s = Infinity m` into copied AI Explorer prompts.
2. **`/health` Prototype & Prompt-Injection Hardening (`model.ts`):**
   - Replaced bare property reads in `parseMcpConnectHealth` with `Object.hasOwn` lookups.
   - Stripped C0/DEL control bytes (`\u0000-\u001f`, `\u007f`) in `safeHealthStr` so untrusted `/health` strings (`env`, `branch`, `builtAt`) cannot inject newlines into multi-line AI prompts.
3. **Relative URL, Agent ID & Nullish Input Guards (`model.ts`):**
   - Hardened `isSafeRelativeNavigationUrl` to reject non-strings, backslashes (`/\evil`), and `\r`/`\n`/`\0` control characters; guarded `buildSharedWorldRelativeUrl` hashes against `\r`/`\n`/`\0`.
   - Bounded `agentId` length (`<= 64`) and type in `buildMcpServerConfigJson`; added nullish/array guards in `shouldToggleMcpConnectKey` and `detectWebMcpStatus`.
4. **5-Selector Clean View Dialog Hide, Mobile `390×844` Clamp & HUD `max-height` Yields (`boot.ts`):**
   - Added `box-sizing: border-box` on `button.aw-mcpc-trigger` and `dialog.aw-mcpc-dialog`, extended all 5 Clean View selectors to hide open `dialog.aw-mcpc-dialog` immediately, added post-base `@media (max-width: 600px)` clamp (`calc(100vw - 20px)`, `>= 36px` `.aw-mcpc-btn` tap targets), and added uniform `:where(body:has(...)) dialog.aw-mcpc-dialog` `max-height` yields for `.aw-p-tool-dock`, `.aw-p-audio-captions`, and `.aw-toast.aw-show` (keeping `@media (forced-colors: active)` last with zero `!important`).

## Verification

- `pnpm exec biome check apps/web/src/mcp-connect/`: PASS (0 issues)
- `pnpm exec tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: PASS (0 errors)
- `node tools/check/src/cli.ts`: 17/17 PASS
- `@arcward/web` Node Vitest (`src/mcp-connect/mcp-connect.test.ts src/skeleton/bundle-diet.test.ts`): PASS
- `@arcward/web` real Chromium (`--project chromium-isolated src/mcp-connect/mcp-connect.browser.test.ts`): PASS
- `./node_modules/.bin/vite build apps/web`: PASS
