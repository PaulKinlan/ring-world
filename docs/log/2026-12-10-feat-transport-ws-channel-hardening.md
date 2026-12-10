# 2026-12-10 — Transport `WebSocketPort` & `Channel` Hardening (`packages/transport/src/**`)

**Tool / Model:** `[antigravity gemini-4-neon]` (swarm worker `contracts`)
**Branch:** `antigravity/feat-transport-ws-channel-hardening`

## What I did

Hardened core `@arcward/transport` `WebSocketPort` and `Channel` runtime paths (`packages/transport/src/{ws-port.ts,channel.ts}`):

1. **`WebSocketPort` (`packages/transport/src/ws-port.ts`)**
   - Hoisted a shared module-level `TextEncoder` instance (`SHARED_TEXT_ENCODER`) and added fast-path `string.length > maxMessageBytes` rejection BEFORE UTF-8 encoding on both inbound `deliverMessage()` and outbound `postMessage()` (eliminating per-frame `TextEncoder` allocations and preventing multi-MB `Uint8Array` allocations on oversized text frames).
   - Isolated every `onError` callback invocation inside `#reportError(...)` (`try/catch`) so throwing error handlers never break socket dispatch or teardown.
   - Normalized RFC 6455 `dispose(true, code, reason)` close codes (`1000` or `3000..4999`, defaulting to `1000`) and truncated UTF-8 close reasons to `<= 123` bytes without splitting UTF-16 surrogate pairs so `ws.close()` never fails with `InvalidAccessError`.
   - Guarded nullish constructor `opts` and isolated `!Array.isArray` property reads on `#handleMessage` (`data`) and `#handleClose` (`code`, `reason`, finite `code`) so real WebIDL `MessageEvent` / `CloseEvent` prototype getters work cleanly.
2. **`Channel` (`packages/transport/src/channel.ts`)**
   - Enforced `!Array.isArray` + `Object.hasOwn` on `#onMessage` (`v`, `type`, `re`, `ok`, `value`, `error`) so arrays and prototype-inherited objects are ignored cleanly.
   - Sanitized non-string/empty remote error payloads (`'remote error'`) before constructing `RemoteError`.
   - Isolated `#unlisten()` in `close()`, `signal.removeEventListener` in `#settle()`, and `#onError` in `#reportError()` so throwing port/signal/error hooks never leave pending promises stuck or throw out of message dispatch.
   - Guarded nullish `opts` in `constructor` and `request()`.
3. **Regression tests (`packages/transport/src/{ws-port,lifecycle}.test.ts`)**
   - Added unit regression tests covering RFC 6455 close code/reason normalization, throwing `onError`/`removeEventListener` isolation, array/inherited message rejection, and non-string `RemoteError` fallback.

## Verification

- `pnpm exec biome check packages/transport/src/`: **26 files, 0 issues**
- `pnpm exec tsc -p packages/transport/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `pnpm --filter @arcward/transport exec vitest run --project node`: **7/7 files, 33/33 PASS (`354 ms`)**
- `pnpm --filter @arcward/transport exec vitest run --project chromium-isolated`: **4/4 files, 25/25 PASS (`1.62 s`)**
