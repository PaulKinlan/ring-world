# 2026-12-10 — WebMCP `document.modelContext` Alignment & Lazy Built-in AI Foundation (`Refs #4801`, Slice 1)

- **Tool / Model:** Antigravity (`@render-trees`)
- **Branch:** `antigravity/feat-4801-webmcp-builtin-ai`
- **Base `origin/main`:** `8afa40e16` (post-`#4803` / `#4819`, merged cleanly after initial branch off `49e36dc87`)

## What Was Done

1. **WebMCP `document.modelContext` Alignment (`apps/web/src/webmcp/boot.ts`):**
   - Exported `resolveBrowserModelContext(doc?, nav?)` checking `document.modelContext` first (Chrome 150+ WebMCP namespace) and falling back cleanly to legacy `navigator.modelContext`, validating `typeof mc.registerTool === 'function'`.
   - Wired `attachWebMcp(app, opts)` to resolve via `resolveBrowserModelContext(doc)` when `opts.modelContext` is unspecified.
   - Added async `Promise` handle tracking for Chrome 151+ `document.modelContext.registerTool()` calls (`unregister` / teardown cleanup even when `stop()` completes before registration settles, plus `.catch()` isolation against rejected promises).
   - Updated unit tests in `apps/web/src/webmcp/webmcp.test.ts` covering `document.modelContext` precedence, `navigator.modelContext` fallback, invalid-object fallback, and async `Promise` `registerTool()` teardown.
   - Stayed strictly outside `apps/web/src/webmcp/tools.ts` and `apps/web/src/webmcp/habitat.ts`.

2. **Lazy Chrome Built-in AI Foundation (`apps/web/src/builtin-ai/`):**
   - **Zero cold-boot cost:** Not imported anywhere in `apps/web/src/skeleton/`, `apps/web/src/flags/`, or `apps/web/src/app.ts` (enforced by unit test).
   - `types.ts`: structural interfaces for `Summarizer`, `Translator`, `LanguageDetector`, and `LanguageModel` (Prompt API), including download-progress `monitor` hooks and legacy `ai` fallback.
   - `capabilities.ts`: synchronous `hasBuiltinAiApis()` pre-check, `normalizeBuiltinAiAvailability()` (handling both legacy `'readily'/'after-download'/'no'` and Chrome 138+ `'available'/'downloadable'/'downloading'/'unavailable'`), timeout-bounded `detectBuiltinAiCapabilities()`, shared `sanitizeBuiltinAiText()`, and `attachDownloadMonitor()`.
   - `summarizer.ts`: `formatExpeditionDigestInput()` + `summarizeExpedition()` wrapping `Summarizer` with `AbortSignal`, download progress, and `finally { session?.destroy?.() }`.
   - `translator.ts`: `detectTextLanguage()` (`LanguageDetector`) + `translateFieldText()` (`Translator`) with BCP-47 tag validation, same-language short-circuiting, and `finally { session?.destroy?.() }`.
   - `copilot.ts`: `createFlightCopilot()` + `parseFlightCopilotResponse()` over `LanguageModel`, mapping natural-language requests strictly onto bounded WebMCP flight/navigation tools (`ALLOWED_FLIGHT_COPILOT_TOOLS`) while rejecting malformed, prototype-polluted, or out-of-range outputs.
   - `index.ts` + `builtin-ai.test.ts`: full public barrel and mocked unit tests (`6/6`).

## Verification

- `pnpm biome check` (`9` files): **passed** (`0` warnings/errors).
- `pnpm --filter @arcward/web typecheck`: **passed** (`0` errors).
- `pnpm --filter @arcward/web exec vitest run --project node --repeats 5 src/builtin-ai/builtin-ai.test.ts src/webmcp/webmcp.test.ts`: **`2/2` files / `22/22` tests × 5 passed in `6.27 s`** (`builtin-ai.test.ts` `6/6` in `11 ms`, `webmcp.test.ts` `16/16` in `2.74 s`).
- Uncached `[chromium-slot]` full `pnpm install --frozen-lockfile --prefer-offline && pnpm check` (`907cb6445`, post-`origin/main` `8afa40e16` merge): **`pnpm check passed on 907cb6445 in 50 s`** (`0` cached across `4/4` Turbo `@arcward/web` tasks + `@arcward/web:test:browser`; `repo checks` `19/19` in `2.9 s`; `@arcward/web` `lint` `1016` files, `typecheck`, `build` `2397` modules, `test:node` **`280 passed (280)` files / `1581 passed (1581)` tests** in `6.27 s`; `@arcward/web:test:browser` **`chromium-isolated` `97 passed (97)` / `258 passed (258)`** in `20.15 s` + **`vitest.copy.config.ts` `22 passed | 1 skipped (23)` / `72 passed | 2 skipped (74)`** in `11.35 s`).
