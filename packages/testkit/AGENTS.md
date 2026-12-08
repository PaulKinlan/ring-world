# @arcward/testkit

Shared test set-up: the Chromium browser-test preset, with or without cross-origin isolation.

- **Layer:** 0. May depend only on packages of a lower layer.
- **Plan:** `docs/plan/2026-12-08-implementation-plan.md`.

## Contract

The public API is whatever `src/index.ts` exports.

## Test in under 30 seconds

```
pnpm test testkit
```

## Do not touch

Files outside this folder.

## Using it

```ts
// packages/<name>/vitest.config.ts
import { browserTest } from '@arcward/testkit';
export default browserTest();            // or browserTest({ isolated: false }) for the copy fallback
```

Name browser tests `*.browser.test.ts`; everything else stays `*.test.ts` and runs in Node.
Locally, if Playwright's Chromium is not installed, run `pnpm exec playwright install chromium`
or set `ARCWARD_CHROMIUM` to a Chromium binary. WebGPU works in headless Chromium (software
adapter), so one-frame render tests can run in CI; GPU timings from it mean nothing.
