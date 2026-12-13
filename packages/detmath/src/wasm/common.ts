// Shared Wasm base64 decoding and module signature validation for @arcward/detmath scalar runners.

const B64_LUT = /* @__PURE__ */ (() => {
  const lut = new Int16Array(128).fill(-1);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) {
    lut[chars.charCodeAt(i)] = i;
  }
  return lut;
})();

function decodeBase64Pure(b64: string): Uint8Array<ArrayBuffer> {
  let end = b64.length;
  while (end > 0 && b64.charCodeAt(end - 1) === 61) end--;
  const out = new Uint8Array(new ArrayBuffer((end * 3) >>> 2));
  let p = 0;
  for (let i = 0; i < end; ) {
    const a = B64_LUT[b64.charCodeAt(i++) & 127] ?? -1;
    const b = B64_LUT[b64.charCodeAt(i++) & 127] ?? -1;
    const c = i < end ? (B64_LUT[b64.charCodeAt(i++) & 127] ?? -1) : -1;
    const d = i < end ? (B64_LUT[b64.charCodeAt(i++) & 127] ?? -1) : -1;
    if (a < 0 || b < 0) break;
    out[p++] = (a << 2) | (b >> 4);
    if (c >= 0) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (d >= 0) out[p++] = ((c & 3) << 6) | d;
  }
  return out.subarray(0, p) as Uint8Array<ArrayBuffer>;
}

/** Decodes a base64-encoded WebAssembly binary into an ArrayBuffer-backed Uint8Array. */
export function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return decodeBase64Pure(b64);
}

export type ExportSpec = readonly [name: string, kind: WebAssembly.ImportExportKind];
export type ImportSpec = readonly [
  module: string,
  name: string,
  kind: WebAssembly.ImportExportKind,
];

/** Returns true when WebAssembly synchronous compilation & instantiation are available. */
export function hasWasmRuntime(): boolean {
  return (
    typeof WebAssembly !== 'undefined' &&
    typeof WebAssembly.Module === 'function' &&
    typeof WebAssembly.Instance === 'function'
  );
}

/** Verifies a seeded `WebAssembly.Module` matches required exports and imports before accepting it. */
export function matchesModuleSignature(
  mod: unknown,
  requiredExports: readonly ExportSpec[],
  allowedImports: readonly ImportSpec[] = [],
): mod is WebAssembly.Module {
  if (!hasWasmRuntime() || !(mod instanceof WebAssembly.Module)) return false;
  try {
    const imports = WebAssembly.Module.imports(mod);
    if (imports.length !== allowedImports.length) return false;
    for (const imp of imports) {
      if (
        !allowedImports.some(([m, n, k]) => imp.module === m && imp.name === n && imp.kind === k)
      ) {
        return false;
      }
    }
    const exports = WebAssembly.Module.exports(mod);
    for (const [name, kind] of requiredExports) {
      if (!exports.some((e) => e.name === name && e.kind === kind)) return false;
    }
    return true;
  } catch {
    return false;
  }
}
