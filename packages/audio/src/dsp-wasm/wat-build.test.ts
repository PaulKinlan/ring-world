import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildWatCompileArgs,
  helpMentionsWatFlag,
  resolveWat2Wasm,
  runWatBuild,
  supportsDisableRelaxedSimd,
} from './wat-build.ts';

const HELP_1_0_34 = `usage: wat2wasm [options] filename

options:
      --help                                   Print this help message
      --version                                Print version information
      --disable-simd                           Disable SIMD support
      --disable-extended-const                 Disable Extended constant expressions
      --enable-all                             Enable all features
  -o, --output=FILE                            Output wasm binary file
`;

const HELP_1_0_42 = `usage: wat2wasm [options] filename

options:
      --help                                   Print this help message
      --version                                Print version information
      --disable-simd                           Disable SIMD support
      --disable-extended-const                 Disable Extended constant expressions
      --disable-relaxed-simd                   Disable Relaxed SIMD
      --enable-all                             Enable all features
  -o, --output=FILE                            Output wasm binary file
`;

const here = dirname(fileURLToPath(import.meta.url));
const fdnSimdDir = join(here, 'fdn-simd');
const committedFdnWasm = join(fdnSimdDir, 'fdn-simd-kernel.wasm');

interface ShimPaths {
  wrapper: string;
  helpCountPath: string;
  compileArgsPath: string;
}

function createWat2WasmShim(
  dir: string,
  name: string,
  opts: {
    version: string;
    helpText: string;
    supportsDisableRelaxedSimd: boolean;
    realWat2Wasm: string | null;
    realWatSupportsFlag: boolean;
  },
): ShimPaths {
  const helpCountPath = join(dir, `${name}.help-count`);
  const compileArgsPath = join(dir, `${name}.compile-args.json`);
  const scriptPath = join(dir, `${name}.mjs`);
  const wrapper = join(dir, name);
  writeFileSync(helpCountPath, '0');
  writeFileSync(
    scriptPath,
    `import { execFileSync } from 'node:child_process';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
if (args.includes('--version')) {
  process.stdout.write(${JSON.stringify(opts.version)} + '\\n');
  process.exit(0);
}
if (args.includes('--help')) {
  const count = Number(readFileSync(${JSON.stringify(helpCountPath)}, 'utf8').trim()) + 1;
  writeFileSync(${JSON.stringify(helpCountPath)}, String(count));
  process.stdout.write(${JSON.stringify(opts.helpText)});
  process.exit(0);
}
writeFileSync(${JSON.stringify(compileArgsPath)}, JSON.stringify(args));
const hasFlag = args.includes('--disable-relaxed-simd');
if (!${JSON.stringify(opts.supportsDisableRelaxedSimd)} && hasFlag) {
  process.stderr.write('error: unknown option --disable-relaxed-simd\\n');
  process.exit(1);
}
if (${JSON.stringify(opts.supportsDisableRelaxedSimd)} && !hasFlag) {
  process.stderr.write('error: expected --disable-relaxed-simd on WABT 1.0.36+\\n');
  process.exit(1);
}
const outIndex = args.indexOf('-o');
const outPath = outIndex >= 0 ? args[outIndex + 1] : '';
if (!outPath) process.exit(2);
const realWat = ${JSON.stringify(opts.realWat2Wasm)};
if (realWat) {
  const forwardArgs = ${JSON.stringify(opts.realWatSupportsFlag)}
    ? args
    : args.filter((a) => a !== '--disable-relaxed-simd');
  execFileSync(realWat, forwardArgs, { stdio: 'inherit' });
} else {
  copyFileSync(${JSON.stringify(committedFdnWasm)}, outPath);
}
`,
  );
  writeFileSync(
    wrapper,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)} "$@"\n`,
  );
  chmodSync(wrapper, 0o755);
  return { wrapper, helpCountPath, compileArgsPath };
}

describe('wat-build wat2wasm version compatibility (#6073)', () => {
  const tempDirs: string[] = [];
  const origOverride = process.env.ARCWARD_WAT2WASM;

  afterEach(() => {
    if (origOverride === undefined) {
      delete process.env.ARCWARD_WAT2WASM;
    } else {
      process.env.ARCWARD_WAT2WASM = origOverride;
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  it('detects --disable-relaxed-simd accurately from --help text', () => {
    expect(helpMentionsWatFlag(HELP_1_0_34, '--disable-relaxed-simd')).toBe(false);
    expect(helpMentionsWatFlag(HELP_1_0_34, '--disable-simd')).toBe(true);
    expect(helpMentionsWatFlag(HELP_1_0_42, '--disable-relaxed-simd')).toBe(true);
    expect(
      helpMentionsWatFlag('  --disable-relaxed-simd-experimental  ', '--disable-relaxed-simd'),
    ).toBe(false);
  });

  it('caches per-binary capability probe and chooses compatible compile args for 1.0.34 vs 1.0.42', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wat-build-shims-'));
    tempDirs.push(dir);

    const shim1034 = createWat2WasmShim(dir, 'wat2wasm-1034', {
      version: '1.0.34',
      helpText: HELP_1_0_34,
      supportsDisableRelaxedSimd: false,
      realWat2Wasm: null,
      realWatSupportsFlag: false,
    });
    const shim1042 = createWat2WasmShim(dir, 'wat2wasm-1042', {
      version: '1.0.42',
      helpText: HELP_1_0_42,
      supportsDisableRelaxedSimd: true,
      realWat2Wasm: null,
      realWatSupportsFlag: false,
    });

    expect(supportsDisableRelaxedSimd(shim1034.wrapper)).toBe(false);
    expect(supportsDisableRelaxedSimd(shim1034.wrapper)).toBe(false);
    expect(buildWatCompileArgs(shim1034.wrapper, 'in.wat', 'out.wasm')).toEqual([
      'in.wat',
      '-o',
      'out.wasm',
    ]);
    expect(readFileSync(shim1034.helpCountPath, 'utf8')).toBe('1');

    expect(supportsDisableRelaxedSimd(shim1042.wrapper)).toBe(true);
    expect(supportsDisableRelaxedSimd(shim1042.wrapper)).toBe(true);
    expect(buildWatCompileArgs(shim1042.wrapper, 'in.wat', 'out.wasm')).toEqual([
      '--disable-relaxed-simd',
      'in.wat',
      '-o',
      'out.wasm',
    ]);
    expect(readFileSync(shim1042.helpCountPath, 'utf8')).toBe('1');
  });

  it('compiles and verifies identical WASM bytes under both 1.0.34 and 1.0.42 wat2wasm behavior', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wat-build-e2e-'));
    tempDirs.push(dir);

    const realWat = resolveWat2Wasm();
    const realWatSupportsFlag = realWat ? supportsDisableRelaxedSimd(realWat) : false;
    const shim1034 = createWat2WasmShim(dir, 'wat2wasm-e2e-1034', {
      version: '1.0.34',
      helpText: HELP_1_0_34,
      supportsDisableRelaxedSimd: false,
      realWat2Wasm: realWat,
      realWatSupportsFlag,
    });
    const shim1042 = createWat2WasmShim(dir, 'wat2wasm-e2e-1042', {
      version: '1.0.42',
      helpText: HELP_1_0_42,
      supportsDisableRelaxedSimd: true,
      realWat2Wasm: realWat,
      realWatSupportsFlag,
    });

    for (const [label, shim, expectFlag] of [
      ['1.0.34', shim1034, false],
      ['1.0.42', shim1042, true],
    ] as const) {
      process.env.ARCWARD_WAT2WASM = shim.wrapper;
      expect(resolveWat2Wasm()).toBe(shim.wrapper);
      runWatBuild({
        dir: fdnSimdDir,
        moduleName: 'fdn-simd-kernel',
        constName: 'FDN_SIMD_KERNEL_WASM_B64',
        argv: ['--check'],
      });
      const invokedArgs = JSON.parse(readFileSync(shim.compileArgsPath, 'utf8')) as string[];
      expect(invokedArgs.includes('--disable-relaxed-simd'), label).toBe(expectFlag);
      expect(readFileSync(shim.helpCountPath, 'utf8')).toBe('1');
    }

    // Absent wat2wasm guard continues to verify committed .wasm and bytes.ts cleanly.
    const missingBin = join(dir, 'missing-wat2wasm');
    process.env.ARCWARD_WAT2WASM = missingBin;
    expect(resolveWat2Wasm()).toBeNull();
    runWatBuild({
      dir: fdnSimdDir,
      moduleName: 'fdn-simd-kernel',
      constName: 'FDN_SIMD_KERNEL_WASM_B64',
      argv: ['--check'],
    });
  });
});
