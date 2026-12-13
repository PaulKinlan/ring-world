import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveWat2Wasm, runWatBuild } from '../../dsp-wasm/wat-build.ts';

export { resolveWat2Wasm };

// Delegate to shared compiler; handles `checkOnly && wat2wasm === null` (wat2wasm absent-safe).
if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  runWatBuild({
    dir: dirname(fileURLToPath(import.meta.url)),
    moduleName: 'unified-worklet-kernel',
    constName: 'UNIFIED_WORKLET_KERNEL_WASM_B64',
  });
}
