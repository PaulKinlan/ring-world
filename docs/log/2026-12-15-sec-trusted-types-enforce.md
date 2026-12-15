# 2026-12-15: Promote Trusted Types CSP to Enforced in Production (#6628)

- **Issue:** `#6628` (`Refs #5374, #5918`)
- **Branch:** `antigravity/sec-trusted-types-enforce` (from `origin/main@e37f7a85a`)
- **Owner:** `[antigravity m4-bundle]`

## Readiness Audit

### 1. Live Production & Preview Telemetry (`72h` window)
- `pnpm -s logs reports --remote --since 72h --json`: `11` total reports (`4` deprecation, `7` `csp-violation` — all `7` are expected `script-src` blocks of external Cloudflare beacon `static.cloudflareinsights.com/beacon.min.js`). **`0` Trusted Types violations.**
- `pnpm -s logs reports --remote --preview --since 72h --json`: `0` reports (`0` Trusted Types violations).

### 2. Full Compiled Production Bundle Scan (`apps/web/dist/`, `678` JS/HTML files)
- Fresh `pnpm --filter @arcward/web build` scanned across all `678` `.js`/`.html` files:
  - `0` `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `srcdoc`, `setHTMLUnsafe`, `parseHTMLUnsafe`, `document.write`, `DOMParser.parseFromString`, `Range.createContextualFragment`, `eval()`, `new Function()`, `Function()`, string `setTimeout`/`setInterval`, `importScripts()`, or `javascript:` sinks.
  - Every `new Worker(...)` (`boot-shell`, `net`), `serviceWorker.register(...)` (`sw-register.ts`), `audioWorklet.addModule(...)` (`audio-shared` via `packages/audio/src/trusted-worklet.ts`, landed in PR `#6610`), and `<script type="speculationrules">` (`speculation-rules.ts`) routes through the single shared `'arcward'` `TrustedTypePolicy` cached on `globalThis[Symbol.for('__arcwardTrustedTypesPolicy')]`.
  - All production worker and AudioWorklet asset URLs resolve cleanly under `/assets/<name>-<hash>.js` with no query string or hash (`render`, `sim`, `worldgen`, `net`, `world-probe.worker`, `site-worker`, `patch-worker`, and all `worklet-*.js` bundles).
  - Neither `apps/web/src/skeleton/trusted-types.ts` nor `packages/audio/src/trusted-worklet.ts` creates a `'default'` policy, allowing the allowlist to tighten from `trusted-types arcward default` to `trusted-types arcward`.

### 3. Collector HTML Routes & Static Pages
- Audited `apps/collector/src/routes/{admin-page,admin-email,admin-perf,admin-reports-page,admin-replay-link,dev-recent}.ts`, `apps/collector/src/og/html.ts`, `apps/web/public/help/webgpu.html`, `apps/web/dist/{index,bench/phone/index,benchmarks/index,changelog/index,legal/privacy/index,legal/terms/index}.html`:
  - `0` DOM XSS sinks. All admin inline scripts build DOM exclusively via `document.createElement` (tags limited to safe layout/table/form elements; never `script` or `iframe`) + `textContent` and attach handlers via properties (`onclick`/`onsubmit`/`oninput`/`onchange`), never `on*`/`srcdoc` `setAttribute`.
  - Static inline scripts (`/help/webgpu.html`, `/admin*`, `/day/today`) are parser-inserted and authorized by `script-src` hash/nonce.

### 4. Dev Server (`ENV=dev` & `apps/web/dev/collector-proxy.ts`)
- Inspected `node_modules/vite/dist/client/client.mjs:1151`: Vite's dev HMR client passes a raw `blob:` string URL into `new SharedWorker(objURL)` (`URL.createObjectURL(blob)`), and `/wb/**` workbenches contain inline scripts.
- Therefore dev (`ENV=dev` / `CSP_MODE=report-only` and `apps/web/dev/collector-proxy.ts`) intentionally stays on `Content-Security-Policy-Report-Only`, mirroring the exact enforced `documentPolicy` (including `TRUSTED_TYPES_DIRECTIVES`) without blocking Vite dev HMR.

## Changes Made
1. **`apps/collector/src/headers.ts`** (`519 <= 600` LOC):
   - Replaced `TRUSTED_TYPES_REPORT_ONLY` with `TRUSTED_TYPES_DIRECTIVES = "require-trusted-types-for 'script'; trusted-types arcward"`.
   - Folded `TRUSTED_TYPES_DIRECTIVES` directly into `documentPolicy(...)` so prod/preview HTML documents enforce Trusted Types inside `Content-Security-Policy` (even when `arcward_telemetry=off` or `Sec-GPC: 1`, omitting only `report-to default`) and no longer emit a redundant `Content-Security-Policy-Report-Only` header.
   - `ENV=dev` / `CSP_MODE=report-only` continues sending `documentPolicy(...)` via `Content-Security-Policy-Report-Only`.
2. **`apps/web/dev/collector-proxy.ts`** (`571 <= 600` LOC):
   - Exported matching `TRUSTED_TYPES_DIRECTIVES` and folded it into `buildDevCsp(optedOut)` under a single `Content-Security-Policy-Report-Only` header.
3. **Tests & Verification:**
   - Updated `apps/collector/src/headers.test.ts`, `apps/collector/src/headers-launch.test.ts`, `apps/web/dev/collector-proxy.test.ts` (byte-for-byte parity check against `headers.ts`), `apps/web/dev/serve.test.ts`, and `apps/collector/scripts/csp.production.mjs`.
   - Extended `apps/collector/scripts/csp.browser.mjs` to assert enforced Trusted Types (`require-trusted-types-for 'script'; trusted-types arcward`), absence of `Content-Security-Policy-Report-Only`, `0` `securitypolicyviolation` events and `0` Trusted Types `pageerror`s across `/`, `/day/today`, `/changelog`, `/benchmarks`, and `/help/webgpu.html`, plus a positive Chromium enforcement probe confirming unguarded `innerHTML`, raw `new Worker(...)`, unauthorized policy creation (`'evil'`, `'default'`), and duplicate `'arcward'` creation all throw `TypeError` and fire enforced violation events.
4. **Docs:**
   - Updated `docs/ops/security-headers.md` to document enforced Trusted Types, tightened `trusted-types arcward` allowlist, opt-out enforcement behavior, and dev HMR report-only rationale.

## Verification
- **Stage 1 (`--browser=none`, `0` Chromium):**
  - `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none` passed in `62 s` (`0` cached):
    - `24/24` repo checks (`layers..ratchets`) passed in `7.2 s`.
    - `8/8` affected Turbo tasks (`@arcward/collector` & `@arcward/web` `typecheck`, `lint`, `test:node`, `build`) passed in `54.5 s`.
    - `@arcward/collector:test:node`: `86/86` files (`625/625` tests).
    - `@arcward/web:test:node`: `472/472` files (`2873/2873` tests), including `dev/collector-proxy.test.ts` (`8/8` byte-for-byte parity) and `dev/serve.test.ts` (`12/12` live Vite + workerd).
    - `bundle-budget`: passed.
- **Stage 2 (full `pnpm check --strict`, default `maxWorkersCap: 1`, `0` reruns, code commit `194a7b265` merged onto `origin/main@00776bdfe`):**
  - `pnpm check passed on 194a7b265 in 134 s`:
    - `24/24` repo checks (`layers..ratchets`) passed in `4.3 s`.
    - `8/8` affected Turbo tasks (`@arcward/collector` `86/86` files / `625/625` tests, `@arcward/web` `473/473` files / `2884/2884` tests, `typecheck`, `lint`, `build`) passed.
    - `bundle-budget`: passed.
    - `browser tests (full: @arcward/collector, @arcward/web)` (`3/3` uncached, `0` reruns in `99.1 s`):
      - `@arcward/collector:test:browser` (`apps/collector/scripts/csp.browser.mjs`): `1/1` passed in `3.93 s` (`0` violations and `0` Trusted Types `pageerror`s across `/changelog`, `/benchmarks`, `/help/webgpu.html`, `/`, `/day/today`; positive Chromium `TypeError` + enforced `securitypolicyviolation` proof on `innerHTML`, raw `new Worker`, `'evil'`/`'default'`/duplicate `'arcward'` policy creation).
      - `@arcward/web:test:browser`: `chromium-isolated` `144/144` files / `504/504` tests; `chromium` `22 passed | 1 skipped (23)` files / `75 passed | 2 skipped (77)` tests.
  - `Workers Builds: arcward`: `completed / success` on `194a7b265`.
