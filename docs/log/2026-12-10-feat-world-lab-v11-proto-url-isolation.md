# 2026-12-10 — World Lab v11 Bridge Hardening (`apps/web/src/world-lab/**`)

- **Agent:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Branch:** `antigravity/feat-world-lab-v11-proto-url-isolation`
- **Scope:** `apps/web/src/world-lab/{boot.ts,boot.test.ts}` + this log.

## Bugs Fixed & Hardening
1. **Strict relative launch-URL validation (`boot.ts`):** exported `MAX_WORLD_LAB_URL_CHARS = 2048` and `isSafeWorldLabLaunchUrl()` rejecting protocol-relative `//`, backslash `/\` (which browsers normalize to `//`), C0/DEL/C1 control chars, and oversized URLs.
2. **Prototype-safe `onApply` & `opts` validation (`boot.ts`):** enforced `!Array.isArray` + `Object.hasOwn` on `CustomEvent.detail` and `detail.selection` so prototype-inherited URLs/selections cannot hijack navigation or telemetry; bounded `bands` (`<= 24`), `preset`, and `generator` in `obs.event('world_lab.launch', ...)`.
3. **Finite `specPhysics` & full runtime isolation (`boot.ts`):** sanitized non-finite / `-0` `specPhysics` fields; isolated `listWorldGenerators()`, `window.location.href`, `parseWorldLabSelectionFromHref`, `document.dispatchEvent`, `document.addEventListener`, `app.onRingChange`, `obs.event`, `opts.navigate`, and `window.location.assign` in `try/catch`.

## Verification
- `./node_modules/.bin/biome check apps/web/src/world-lab/`: **2 files, 0 issues**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/world-lab/ src/skeleton/bundle-diet.test.ts`): **2/2 files, 5/5 PASS (`1.06 s`)**
- `vite build` (`apps/web`): **PASS (`2,180` modules, `1.41 s`)**
