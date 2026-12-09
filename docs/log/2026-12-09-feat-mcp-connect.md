# 2026-12-09 — `?flags=mcp-connect` "Invite an AI Agent" MCP & WebMCP Connect Modal

- **Tool / Model:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-mcp-connect`
- **Track:** "Invite an AI Agent" MCP & WebMCP Connect Modal (`?flags=mcp-connect`)

## What changed

- `apps/web/src/mcp-connect/model.ts`:
  - `buildMcpServerConfigJson()`: Generates ready-to-copy `mcpServers` JSON targeting `${origin}/mcp` with `X-Arcward-Agent-Id: agent:claude:explorer` (sanitizing origin to `https?://`).
  - `buildSharedWorldRelativeUrl()` & `isSafeRelativeNavigationUrl()`: Builds safe same-origin `/w/<ring>?flags=webmcp,live-presence,explorer-avatars` URLs preserving habitat query params (`ends`, `bands`, `gen`, `radius`, `width`, `q`, `t`) and hash while rejecting `//` protocol-relative URLs.
  - `describeWorldPreset()` & `buildExplorerPrompt()`: Generates a 1-click Explorer prompt pre-filled with the active ring / O'Neill cylinder preset, `/w/` shared URL, `${origin}/mcp`, and live `(s, u, h)` coordinates.
  - `detectWebMcpStatus()`: Inspects `navigator.modelContext`, active `webmcp` flag, `/w/` path, and all 7 registered `arcward_*` WebMCP browser tools.
  - `shouldToggleMcpConnectKey()`: Collision-free **`Alt+Shift+N`** (`KeyN`) hotkey guard (specifically avoiding `Alt+Shift+M` which is already owned by `webmcp` Pause / Take Over and `meteor-shower`, since `?flags=mcp-connect` is used alongside `?flags=webmcp`), protecting IME, editable controls, `.aw-clean`, and other open modals.
- `apps/web/src/mcp-connect/boot.ts`:
  - WCAG 2.2 AA (`>= 4.5:1`), zero-`innerHTML`, `#5106`-compliant `<dialog>` and `Invite AI Agent` trigger pill (`top: 12px; right: 176px` clear to the left of `Share | Saved` & above `PERFORMANCE`, `0 px` overlap with `Share`/`PERFORMANCE`/`PRIVACY`/`COMPASS`/`RING`), capture-phase `Escape` + native `cancel` + backdrop close restoring focus, `app.exitPointerLock()`, `prefers-reduced-motion`, `forced-colors`, and complete `stop()` cleanup.
  - Includes 1-click Copy MCP Config, 1-click Copy Explorer Prompt with `aria-live="polite"` feedback, Live WebMCP Status Card with 1-click `/w/` Shared World switcher, and the 4 Safe Agent Guardrails (`/r/` offline, `/w/` `agent:` badges, `128 ops/hr` + `35 m` spawn protection, `Alt+Shift+M` / `Alt+Shift+V` Human Sovereignty).
- `apps/web/src/flags/mcp-connect.ts`: Cold-boot-diet-safe lazy flag (`0` eager heavy-package imports).
- `apps/web/src/mcp-connect/{mcp-connect.test.ts,mcp-connect.browser.test.ts}`: Full Node + Chromium (`chromium-isolated` & `vitest.copy.config.ts`) test suites.

## Verification

- `node tools/check/src/cli.ts`: PASS (`14/14`)
- `biome check` (`5` files): PASS (`0` issues)
- `tsc --noEmit` (`apps/web/tsconfig.json` & `tsconfig.node.json`): PASS (`0` errors)
- `@arcward/web` Node (`mcp-connect`, `flag-hub/catalog`, `skeleton/flags`): **3/3 files, 14/14 PASS**
- `@arcward/web` Chromium (`chromium-isolated` & `vitest.copy.config.ts`): **PASS** (WCAG AA `>= 4.5:1`, input-focus guard, Copy Config & Prompt, `/w/` switch, capture-phase `Escape` & backdrop close, `.aw-clean`, `stop()`)
- `vite build apps/web`: PASS
