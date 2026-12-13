# Trusted Types `arcward` Policy for ScriptURL & Script Sinks (#5918)

- **Date:** 2026-12-13
- **Issue:** `#5918`
- **Owner:** `@render-post` (`[antigravity gemini-4-hydrogen]`)
- **Design refs:** [Design 40](../design/40-security-and-agent-threat-model.md)

## Implemented Architecture

1. **Central `arcward` Trusted Types Policy (`apps/web/src/skeleton/trusted-types.ts`):**
   - Lazily creates and caches `trustedTypes.createPolicy('arcward', { createScriptURL, createScript })` once per factory (with clean validated no-op fallback when `trustedTypes` is unavailable in Node tests or older runtimes).
   - `createScriptURL` enforces non-empty trimmed strings free of control chars/backslashes/credentials/encoded traversal (`%2e`, `%2f`, `%5c`) and allows only same-origin URLs under `/assets/` (production compiled worker chunks) and `/sw.js`, plus `/src/` strictly when `import.meta.env.DEV` is true. External origins, protocol-relative URLs (`//...`), `javascript:`, `data:`, `blob:`, `file:`, and non-allowlisted paths throw `TypeError`.
   - `createScript` validates Speculation Rules payloads strictly as bounded JSON objects (`<= 16 KiB`, no `</`, only `prefetch`/`prerender` rule arrays), rejecting arbitrary JS or HTML.
2. **All 11 `#5918` Sinks + Bench Entry Wired (`apps/web/src/**`):**
   - Converted worker URLs to Vite `?worker&url` asset URLs and routed every `new Worker(...)` call through `toTrustedScriptUrl`:
     - `apps/web/src/app.ts` (`render`, `sim`, `worldgen` via `WORKER_URLS`)
     - `apps/web/src/live-presence/net-worker-host.ts` (`net`)
     - `apps/web/src/integration/start-view.ts` (`worldgen`) & `apps/web/src/integration/start-view-client.ts` (`start-view`)
     - `apps/web/src/audio/world-probe-client.ts` (`world-probe.worker`)
     - `apps/web/src/arch-telescope/boot.ts` (`patch-worker`)
     - `apps/web/src/models/boot.ts` (`site-worker`)
     - `apps/web/src/bench/entry.ts` (`bench` `render`, `sim`, `worldgen`)
   - Routed `apps/web/src/sw-register.ts` (`navigator.serviceWorker.register`) through `toTrustedScriptUrl`.
   - Routed `apps/web/src/skeleton/speculation-rules.ts` (`<script type="speculationrules">.textContent`) through `toTrustedSpeculationScript`.
   - Updated `apps/web/src/skeleton/bundle-diet.test.ts` to recognize `?worker&url` imports as compiled URL strings rather than eager JS module imports.
   - Added `trusted-types` and boot worker URL modules to `MAIN_BOOT_SHELL_RE` in `apps/web/vite.config.ts` (keeping `index.html` `preloads=10 <= 10` and `bootClosure=60 <= 80` in `dev/worklet-dist.test.ts`).

## Verification

- `apps/web/src/skeleton/trusted-types.test.ts`: verifies single `'arcward'` policy creation, `/assets/` & `/sw.js` acceptance, rejection of external origins / `javascript:` / `data:` / `blob:` / `file:` / credentials / traversal / non-`/assets/` paths in prod mode, strict Speculation Rules JSON validation, `registerServiceWorker`, `injectSpeculationRules`, and `defaultWorkers` (`render`, `sim`, `worldgen`) `TrustedScriptURL` passing.
- `apps/web/dev/worklet-dist.test.ts`: `preloads=10`, `bootClosure=60`, `jsAssets=771`, `worklets=34`, `0` `video/mp2t` bundles.
- `env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` run recorded on PR head below (`0` Chromium runs; live browser CSP report-only verification pending `[chromium-slot]` or preview check with `#5912`).
