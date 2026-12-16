// Zero-import synchronous WASM kernel wrapper for `render/world-markings` stamp atlas baking
// (`packages/render/src/world-markings/atlas.ts`). Falls back cleanly to pure TS on runtimes
// without synchronous `WebAssembly.Module` compilation (`workerd`).
import { MARKING_ATLAS_COLS, MARKING_ATLAS_ROWS, MARKING_STAMP_COUNT } from './types.ts';
import { ATLAS_KERNEL_WASM_B64 } from './wasm/bytes.ts';

const OFF_TILE_RANGES = 0x00800;
const OFF_CMD_STREAM = 0x00900;
const OFF_TILE_OUT = 0x50000;
const CMD_STRIDE_BYTES = 24;

const OP_SEGMENT = 0;
const OP_CIRCLE = 1;
const OP_ELLIPSE = 2;
const OP_BOX = 3;
const OP_RING = 4;
const OP_WAVE = 5;
const OP_ECLIPSE_SUN = 6;
const OP_DIAMOND = 7;
const OP_OCTAGON = 8;
const OP_HEX = 9;

type StampCmd = readonly [op: number, a: number, b: number, c?: number, d?: number, e?: number];

const seg = (ax: number, ay: number, bx: number, by: number, r: number): StampCmd => [
  OP_SEGMENT,
  ax,
  ay,
  bx,
  by,
  r,
];
const circle = (cx: number, cy: number, r: number): StampCmd => [OP_CIRCLE, cx, cy, r];
const ellipse = (cx: number, cy: number, rx: number, ry: number): StampCmd => [
  OP_ELLIPSE,
  cx,
  cy,
  rx,
  ry,
];
const box = (cx: number, cy: number, hx: number, hy: number): StampCmd => [OP_BOX, cx, cy, hx, hy];
const ring = (cx: number, cy: number, r: number, halfThick: number, clipYMin = -2.0): StampCmd => [
  OP_RING,
  cx,
  cy,
  r,
  halfThick,
  clipYMin,
];
const wave = (yOff: number): StampCmd => [OP_WAVE, yOff, 0];
const eclipseSun = (r: number, bx: number, by: number, bhx: number, bhy: number): StampCmd => [
  OP_ECLIPSE_SUN,
  r,
  bx,
  by,
  bhx,
  bhy,
];
const diamond = (size: number, r: number): StampCmd => [OP_DIAMOND, size, r];
const octagon = (size: number, r: number): StampCmd => [OP_OCTAGON, size, r];
const hex = (size: number, r: number): StampCmd => [OP_HEX, size, r];

const TILE_COMMANDS: readonly (readonly StampCmd[])[] = [
  // 0: Open Hand
  [
    ellipse(0.02, -0.22, 0.3, 0.28),
    seg(-0.25, -0.22, -0.56, 0.08, 0.085),
    seg(-0.18, 0.02, -0.34, 0.56, 0.072),
    seg(-0.02, 0.06, -0.04, 0.68, 0.074),
    seg(0.14, 0.03, 0.22, 0.6, 0.07),
    seg(0.27, -0.08, 0.48, 0.38, 0.062),
  ],
  // 1: Direction Arrow
  [
    seg(-0.66, 0, 0.56, 0, 0.065),
    seg(0.16, 0.38, 0.64, 0, 0.065),
    seg(0.16, -0.38, 0.64, 0, 0.065),
    seg(-0.68, 0.22, -0.44, 0, 0.05),
    seg(-0.68, -0.22, -0.44, 0, 0.05),
  ],
  // 2: Water Source
  [
    wave(0.42),
    wave(0.16),
    wave(-0.1),
    seg(-0.3, -0.36, -0.3, -0.66, 0.048),
    seg(0, -0.36, 0, -0.66, 0.048),
    seg(0.3, -0.36, 0.3, -0.66, 0.048),
  ],
  // 3: Safe Shelter
  [
    seg(-0.62, -0.34, 0, 0.58, 0.068),
    seg(0.62, -0.34, 0, 0.58, 0.068),
    seg(-0.7, -0.36, 0.7, -0.36, 0.055),
    circle(0, -0.05, 0.14),
    seg(-0.22, -0.58, 0.22, -0.58, 0.045),
  ],
  // 4: Hazard Warning
  [
    seg(0, 0.66, -0.66, -0.5, 0.062),
    seg(0, 0.66, 0.66, -0.5, 0.062),
    seg(-0.66, -0.5, 0.66, -0.5, 0.062),
    seg(0, 0.28, 0, -0.1, 0.062),
    circle(0, -0.31, 0.075),
  ],
  // 5: Ring Arch
  [
    ring(0, -0.32, 0.72, 0.068, -0.34),
    ring(0, -0.32, 0.56, 0.032, -0.34),
    seg(-0.74, -0.34, 0.74, -0.34, 0.05),
    circle(0, -0.02, 0.11),
  ],
  // 6: Eclipse Sun
  [
    eclipseSun(0.38, 0.08, 0.04, 0.22, 0.22),
    seg(0, 0.52, 0, 0.74, 0.046),
    seg(0, -0.52, 0, -0.74, 0.046),
    seg(-0.52, 0, -0.74, 0, 0.046),
    seg(0.52, 0, 0.74, 0, 0.046),
  ],
  // 7: Sprout / Seed
  [
    seg(0, -0.66, 0, 0.62, 0.048),
    seg(0, -0.26, -0.44, -0.02, 0.062),
    seg(0, -0.26, 0.44, -0.02, 0.062),
    seg(0, 0.08, -0.38, 0.34, 0.058),
    seg(0, 0.08, 0.38, 0.34, 0.058),
    ellipse(0, 0.56, 0.13, 0.17),
    seg(-0.32, -0.66, 0.32, -0.66, 0.042),
  ],
  // 8: Strata Ward
  [
    diamond(0.66, 0.052),
    seg(-0.34, 0.16, 0.34, 0.16, 0.046),
    seg(-0.42, 0, 0.42, 0, 0.046),
    seg(-0.34, -0.16, 0.34, -0.16, 0.046),
  ],
  // 9: Seal of Nine / Wayfinder
  [
    octagon(0.62, 0.052),
    seg(-0.58, 0, -0.22, 0, 0.046),
    seg(0.22, 0, 0.58, 0, 0.046),
    seg(0, -0.58, 0, -0.22, 0.046),
    seg(0, 0.22, 0, 0.58, 0.046),
    circle(0, 0, 0.14),
  ],
  // 10: Conduit Gate
  [
    seg(-0.48, -0.62, -0.48, 0.46, 0.062),
    seg(0.48, -0.62, 0.48, 0.46, 0.062),
    seg(-0.56, 0.52, 0.56, 0.52, 0.062),
    seg(-0.2, 0.04, 0, 0.26, 0.052),
    seg(0.2, 0.04, 0, 0.26, 0.052),
    seg(0, -0.46, 0, 0.22, 0.048),
  ],
  // 11: Vault Archive
  [
    box(-0.5, -0.06, 0.12, 0.16),
    box(-0.17, 0.2, 0.12, 0.16),
    box(0.17, 0.2, 0.12, 0.16),
    box(0.5, -0.06, 0.12, 0.16),
    ring(0, -0.68, 0.72, 0.036, -0.32),
  ],
  // 12: Beacon Spire
  [
    box(0, -0.48, 0.68, 0.08),
    box(0, -0.22, 0.48, 0.08),
    box(0, 0.04, 0.3, 0.08),
    seg(0, 0.62, -0.26, 0.22, 0.052),
    seg(0, 0.62, 0.26, 0.22, 0.052),
    seg(-0.26, 0.22, 0.26, 0.22, 0.052),
  ],
  // 13: Reservoir Basin
  [
    ring(0, -0.28, 0.6, 0.062, -0.32),
    seg(-0.68, -0.34, 0.68, -0.34, 0.058),
    seg(-0.34, -0.58, 0.34, -0.58, 0.048),
    circle(0, 0.02, 0.14),
  ],
  // 14: Fracture Fault
  [hex(0.58, 0.052), seg(-0.54, 0.52, 0.54, -0.52, 0.058), seg(-0.18, -0.2, 0.22, 0.22, 0.048)],
  // 15: Anchor Node
  [
    seg(-0.68, 0, 0.68, 0, 0.052),
    seg(0, -0.68, 0, 0.68, 0.052),
    seg(-0.46, -0.46, 0.46, 0.46, 0.042),
    seg(-0.46, 0.46, 0.46, -0.46, 0.042),
    ring(0, 0, 0.28, 0.048),
  ],
];

function decodeBase64(b64: string): Uint8Array {
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  const tbl = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = b64.replace(/=+$/, '');
  const out = new Uint8Array((clean.length * 3) >> 2);
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = tbl.indexOf(clean[i] ?? 'A');
    const b = tbl.indexOf(clean[i + 1] ?? 'A');
    const c = i + 2 < clean.length ? tbl.indexOf(clean[i + 2] ?? 'A') : 0;
    const d = i + 3 < clean.length ? tbl.indexOf(clean[i + 3] ?? 'A') : 0;
    out[p++] = (a << 2) | (b >> 4);
    if (i + 2 < clean.length) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (i + 3 < clean.length) out[p++] = ((c & 3) << 6) | d;
  }
  return out;
}

/** Decoded bytes of the zero-import world-markings WASM stamp atlas kernel. */
export function getWorldMarkingsWasmBytes(): Uint8Array {
  return decodeBase64(ATLAS_KERNEL_WASM_B64);
}

interface AtlasWasmExports {
  mem: WebAssembly.Memory;
  bakeStampAtlas(safeSize: number, tileIdx: number): void;
}

const WORLD_MARKINGS_IDLE_RELEASE_MS = 250;

let cachedModule: WebAssembly.Module | null | undefined;
let cachedKernel: AtlasWasmExports | null | undefined;
let idleReleaseTimer: ReturnType<typeof setTimeout> | null = null;

function clearWorldMarkingsIdleTimer(): void {
  if (idleReleaseTimer !== null) {
    clearTimeout(idleReleaseTimer);
    idleReleaseTimer = null;
  }
}

/** Releases the 6-page linear WASM instance while keeping the compiled Module cached. */
export function disposeWorldMarkingsWasmInstance(): void {
  clearWorldMarkingsIdleTimer();
  cachedKernel = undefined;
}

function scheduleWorldMarkingsIdleRelease(): void {
  clearWorldMarkingsIdleTimer();
  if (typeof setTimeout !== 'function') return;
  const timer = setTimeout(() => {
    idleReleaseTimer = null;
    cachedKernel = undefined;
  }, WORLD_MARKINGS_IDLE_RELEASE_MS);
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
    (timer as { unref?: () => void }).unref?.();
  }
  idleReleaseTimer = timer;
}

function getAtlasWasmModule(): WebAssembly.Module | null {
  if (cachedModule !== undefined) return cachedModule;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      cachedModule = null;
      return null;
    }
    const wasmBytes = getWorldMarkingsWasmBytes();
    const copy = new Uint8Array(wasmBytes.byteLength);
    copy.set(wasmBytes);
    cachedModule = new WebAssembly.Module(copy);
    return cachedModule;
  } catch {
    cachedModule = null;
    return null;
  }
}

function initAtlasWasmKernel(): AtlasWasmExports | null {
  const mod = getAtlasWasmModule();
  if (!mod) return null;
  try {
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as Partial<AtlasWasmExports>;
    if (!exports.mem || typeof exports.bakeStampAtlas !== 'function') {
      return null;
    }

    const rangesView = new Int32Array(exports.mem.buffer, OFF_TILE_RANGES, MARKING_STAMP_COUNT * 2);
    const cmdView = new DataView(exports.mem.buffer, OFF_CMD_STREAM);

    let cmdIdx = 0;
    for (let tile = 0; tile < MARKING_STAMP_COUNT; tile++) {
      const cmds = TILE_COMMANDS[tile] ?? [];
      rangesView[tile * 2] = cmdIdx;
      rangesView[tile * 2 + 1] = cmds.length;
      for (const cmd of cmds) {
        const off = cmdIdx * CMD_STRIDE_BYTES;
        cmdView.setInt32(off, cmd[0], true);
        cmdView.setFloat32(off + 4, cmd[1], true);
        cmdView.setFloat32(off + 8, cmd[2], true);
        cmdView.setFloat32(off + 12, cmd[3] ?? 0, true);
        cmdView.setFloat32(off + 16, cmd[4] ?? 0, true);
        cmdView.setFloat32(off + 20, cmd[5] ?? 0, true);
        cmdIdx++;
      }
    }

    return {
      mem: exports.mem,
      bakeStampAtlas: exports.bakeStampAtlas,
    };
  } catch {
    return null;
  }
}

function getAtlasWasmKernel(): AtlasWasmExports | null {
  if (cachedKernel === undefined) {
    cachedKernel = initAtlasWasmKernel();
  }
  if (cachedKernel !== null) scheduleWorldMarkingsIdleRelease();
  return cachedKernel;
}

/** Clears the cached synchronous WASM module and instance so runtime fallback can be exercised in tests. */
export function resetWorldMarkingsWasmCacheForTests(): void {
  cachedModule = undefined;
  disposeWorldMarkingsWasmInstance();
}

/**
 * Synchronously bakes all 16 stamp atlas motifs into a fresh `Uint8Array(safeSize * safeSize)` via
 * the zero-import WASM kernel. Returns `null` when synchronous WASM instantiation is unavailable.
 */
export function tryBakeStampAtlasWasm(safeSize: number): Uint8Array | null {
  if (!Number.isInteger(safeSize) || safeSize < 64 || safeSize > 1024 || safeSize % 4 !== 0) {
    return null;
  }
  const kernel = getAtlasWasmKernel();
  if (!kernel) return null;

  const cell = safeSize >> 2;
  const out = new Uint8Array(safeSize * safeSize);

  if ((cell & 3) === 0) {
    const cell32 = cell >> 2;
    const stride32 = safeSize >> 2;
    const tile32 = new Uint32Array(kernel.mem.buffer, OFF_TILE_OUT, (cell * cell) >> 2);
    const out32 = new Uint32Array(out.buffer);
    for (let row = 0; row < MARKING_ATLAS_ROWS; row++) {
      const baseY = row * cell;
      for (let col = 0; col < MARKING_ATLAS_COLS; col++) {
        const tileIdx = row * MARKING_ATLAS_COLS + col;
        kernel.bakeStampAtlas(safeSize, tileIdx);
        const baseX32 = (col * cell) >> 2;
        for (let py = 0; py < cell; py++) {
          const srcOff = py * cell32;
          const dstOff = (baseY + py) * stride32 + baseX32;
          for (let px32 = 0; px32 < cell32; px32++) {
            out32[dstOff + px32] = tile32[srcOff + px32] as number;
          }
        }
      }
    }
    return out;
  }

  const tileView = new Uint8Array(kernel.mem.buffer, OFF_TILE_OUT, cell * cell);
  for (let row = 0; row < MARKING_ATLAS_ROWS; row++) {
    const baseY = row * cell;
    for (let col = 0; col < MARKING_ATLAS_COLS; col++) {
      const tileIdx = row * MARKING_ATLAS_COLS + col;
      kernel.bakeStampAtlas(safeSize, tileIdx);
      const baseX = col * cell;
      for (let py = 0; py < cell; py++) {
        const srcOff = py * cell;
        const dstOff = (baseY + py) * safeSize + baseX;
        for (let px = 0; px < cell; px++) {
          out[dstOff + px] = tileView[srcOff + px] as number;
        }
      }
    }
  }
  return out;
}
