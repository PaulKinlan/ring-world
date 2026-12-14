// Shared WAT -> WASM compiler & `bytes.ts` codegen for `@arcward/audio` (`<= 4,096 B`, 0 imports,
// bounded memory, Fixed-Width v128 SIMD allowed, Relaxed SIMD disabled on WABT 1.0.36+ and
// inherently unsupported on WABT 1.0.34).
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const AUDIO_WASM_MAX_SYNC_BYTES = 4096;
const DISABLE_RELAXED_SIMD_FLAG = '--disable-relaxed-simd';
const WAT2WASM_CANDIDATES = [
  'wat2wasm',
  '/opt/homebrew/bin/wat2wasm',
  '/usr/local/bin/wat2wasm',
  '/usr/bin/wat2wasm',
] as const;

const relaxedSimdSupportCache = new Map<string, boolean>();

/**
 * Resolves the local `wat2wasm` binary (`ARCWARD_WAT2WASM` override first, else `PATH` and standard
 * macOS/Linux WABT locations), or `null` when unavailable.
 */
export function resolveWat2Wasm(): string | null {
  const override = process.env.ARCWARD_WAT2WASM?.trim();
  const candidates = override ? [override] : WAT2WASM_CANDIDATES;
  for (const candidate of candidates) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // Try next candidate.
    }
  }
  return null;
}

/** Returns whether CLI `--help` output advertises a specific option flag token. */
export function helpMentionsWatFlag(helpText: string, flag: string): boolean {
  const escaped = flag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|\\s)${escaped}(?=\\s|$|[=,:])`, 'm').test(helpText);
}

/**
 * Checks (cached per binary path) whether `wat2wasm` supports `--disable-relaxed-simd`.
 * WABT 1.0.34 predates Relaxed SIMD and rejects the flag, whereas WABT 1.0.36+ accepts it.
 */
export function supportsDisableRelaxedSimd(wat2wasm: string): boolean {
  const isBareCommand = !wat2wasm.includes('/') && !wat2wasm.includes('\\');
  const cacheKey = `${wat2wasm}\0${isBareCommand ? (process.env.PATH ?? '') : ''}`;
  const cached = relaxedSimdSupportCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const res = spawnSync(wat2wasm, ['--help'], { encoding: 'utf8' });
  const helpText = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
  const supported =
    res.error === undefined && helpMentionsWatFlag(helpText, DISABLE_RELAXED_SIMD_FLAG);
  if (res.error === undefined) {
    relaxedSimdSupportCache.set(cacheKey, supported);
  }
  return supported;
}

/** Builds the `wat2wasm` CLI argument list compatible with the detected WABT version. */
export function buildWatCompileArgs(wat2wasm: string, watPath: string, outPath: string): string[] {
  return supportsDisableRelaxedSimd(wat2wasm)
    ? [DISABLE_RELAXED_SIMD_FLAG, watPath, '-o', outPath]
    : [watPath, '-o', outPath];
}

function readU32Leb(bytes: Uint8Array, offset: number): { value: number; next: number } {
  let value = 0;
  let shift = 0;
  let pos = offset;
  while (pos < bytes.length) {
    const byte = bytes[pos++] ?? 0;
    value |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) break;
    shift += 7;
  }
  return { value, next: pos };
}

export function hasBoundedMemories(bytes: Uint8Array): boolean {
  let pos = 8;
  while (pos < bytes.length) {
    const secId = bytes[pos++] ?? 0;
    const size = readU32Leb(bytes, pos);
    pos = size.next;
    const secEnd = pos + size.value;
    if (secId === 5) {
      const count = readU32Leb(bytes, pos);
      let cursor = count.next;
      for (let i = 0; i < count.value; i++) {
        const flags = bytes[cursor++] ?? 0;
        if ((flags & 1) === 0) return false;
        cursor = readU32Leb(bytes, cursor).next;
        cursor = readU32Leb(bytes, cursor).next;
      }
      return count.value > 0;
    }
    pos = secEnd;
  }
  return false;
}

function validateAudioWasmBytes(bytes: Uint8Array, label: string): void {
  if (!WebAssembly.validate(bytes as Uint8Array<ArrayBuffer>)) {
    throw new Error(`${label} failed WebAssembly.validate`);
  }
  if (bytes.byteLength === 0 || bytes.byteLength > AUDIO_WASM_MAX_SYNC_BYTES) {
    throw new Error(
      `${label} is ${bytes.byteLength} bytes (must be 1..${AUDIO_WASM_MAX_SYNC_BYTES})`,
    );
  }
  const mod = new WebAssembly.Module(bytes as Uint8Array<ArrayBuffer>);
  if (WebAssembly.Module.imports(mod).length > 0) {
    throw new Error(`${label} must have 0 WASM imports`);
  }
  if (!hasBoundedMemories(bytes)) {
    throw new Error(`${label} must declare bounded memory (max pages)`);
  }
}

interface WatBuildOptions {
  readonly dir: string;
  readonly moduleName: string;
  readonly constName: string;
  readonly argv?: readonly string[];
  readonly includeByteLengthExport?: boolean;
}

export function runWatBuild(opts: WatBuildOptions): void {
  const argv = opts.argv ?? process.argv.slice(2);
  const checkOnly = argv.includes('--check');
  const watPath = join(opts.dir, `${opts.moduleName}.wat`);
  const wasmPath = join(opts.dir, `${opts.moduleName}.wasm`);
  const tsPath = join(opts.dir, 'bytes.ts');
  const wat2wasm = resolveWat2Wasm();

  if (checkOnly && wat2wasm === null) {
    if (!existsSync(wasmPath) || !existsSync(tsPath)) {
      throw new Error(`wat2wasm absent and committed artifacts missing in ${opts.dir}`);
    }
    const committed = new Uint8Array(readFileSync(wasmPath));
    validateAudioWasmBytes(committed, `${opts.moduleName}.wasm`);
    const b64 = Buffer.from(committed).toString('base64');
    const tsText = readFileSync(tsPath, 'utf8');
    if (!tsText.includes(b64)) {
      throw new Error(`${tsPath} base64 mismatch with ${opts.moduleName}.wasm`);
    }
    console.log(`wat2wasm absent — verified committed ${opts.moduleName}.wasm and bytes.ts`);
    return;
  }

  if (!wat2wasm) {
    throw new Error(
      'wat2wasm not found (checked ARCWARD_WAT2WASM, PATH, /opt/homebrew/bin/wat2wasm, /usr/local/bin/wat2wasm, /usr/bin/wat2wasm)',
    );
  }

  const tmp = mkdtempSync(join(tmpdir(), `arcward-${opts.moduleName}-`));
  try {
    const builtWasmPath = join(tmp, `${opts.moduleName}.wasm`);
    execFileSync(wat2wasm, buildWatCompileArgs(wat2wasm, watPath, builtWasmPath), {
      stdio: 'inherit',
    });
    const built = new Uint8Array(readFileSync(builtWasmPath));
    validateAudioWasmBytes(built, `${opts.moduleName}.wasm`);

    const b64 = Buffer.from(built).toString('base64');
    const lines = [
      `// Generated from ${opts.moduleName}.wat via dsp-wasm/wat-build.ts. Do not edit by hand.`,
      `export const ${opts.constName} =\n  '${b64}';`,
    ];
    if (opts.includeByteLengthExport) {
      lines.push(
        `export const ${opts.constName.replace(/_B64$/, '_BYTES')} = ${built.byteLength};`,
      );
    }
    lines.push('');
    const tsContent = lines.join('\n');

    if (checkOnly) {
      const committed = new Uint8Array(readFileSync(wasmPath));
      if (Buffer.compare(committed, built) !== 0) {
        throw new Error(`Mismatch: ${wasmPath} differs from ${opts.moduleName}.wat`);
      }
      const committedTs = readFileSync(tsPath, 'utf8');
      if (committedTs !== tsContent) {
        throw new Error(`Mismatch: ${tsPath} is out of date with ${opts.moduleName}.wat`);
      }
      console.log(
        `wasm check passed: committed .wasm and bytes.ts match .wat (${opts.moduleName}.wasm ${built.byteLength} B)`,
      );
    } else {
      writeFileSync(wasmPath, built);
      writeFileSync(tsPath, tsContent);
      console.log(
        `${opts.moduleName}.wasm: ${built.byteLength} bytes (<= ${AUDIO_WASM_MAX_SYNC_BYTES})`,
      );
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
