// The pinned QuickJS release-sync WebAssembly build (#7193) as the layout sandbox engine.
// Import this only from the worker entry: it pulls in the engine and its 0.5 MB Wasm file.
// Never falls back to host `eval` or `new Function` (forbidden by CSP and Design 77 §6).
import variant from '@jitl/quickjs-wasmfile-release-sync';
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core';
import type { LayoutRuntimeLoader } from './host.ts';
import { createQuickJsRuntimeAdapter } from './runtime.ts';

export const quickJsRuntimeLoader: LayoutRuntimeLoader = async () =>
  createQuickJsRuntimeAdapter(() => newQuickJSWASMModuleFromVariant(variant));
