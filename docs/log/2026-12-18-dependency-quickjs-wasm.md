# QuickJS for the layout worker (#7193)

Fleet implementer. Design 77 §6 requires an isolated JavaScript interpreter under a CSP
that allows Wasm but forbids host eval. A worker alone does not supply that interpreter,
and implementing one is not a small helper. This dependency PR leaves all imports and
sandbox integration to #7196.

Pinned `@jitl/quickjs-wasmfile-release-sync` and `quickjs-emscripten-core` at 0.32.0.
The core provides the runtime API without pulling in debug or Asyncify engines; the
separate Wasm file avoids base64 in JS. The only transitive addition is their shared
`@jitl/quickjs-ffi-types`. All three latest releases were published 2026-02-16 per
`pnpm view` (305 days old, versus 24 required).

## Design 70 cost note

Used a temporary Vite production fixture with ES workers and Chromium over localhost
(`script-src 'self' 'wasm-unsafe-eval'`). Before installation the worker build failed to
resolve the variant. Afterwards only HTML and page JS loaded before requesting a worker.
Inside it, dynamically importing both packages and awaiting
`newQuickJSWASMModuleFromVariant(variant)` took 18.6 ms median (11.1–21 ms across five
fresh browser contexts), including local fetch, compile and instantiation, excluding
worker startup. The Wasm asset was 503,134 bytes (235.94 kB gzip per Vite), plus about
59 kB uncompressed JS glue. Real network latency and transfer time will vary.

`evalCode('6*7')` with a 32 MiB runtime limit returned 42 five times (5.1 ms median,
not a layout benchmark). The Emscripten heap buffer measured 16 MiB per worker after
this run, not a peak or total process memory bound. Terminate after each job; no engine
or worker is loaded by the game in this PR. Actual layout limits and timing remain for
integration behind `sidekick` and `sidekick-build`.
