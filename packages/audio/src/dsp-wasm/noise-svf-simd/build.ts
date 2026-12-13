import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWatBuild } from '../wat-build.ts';

runWatBuild({
  dir: dirname(fileURLToPath(import.meta.url)),
  moduleName: 'noise-svf-simd-kernel',
  constName: 'NOISE_SVF_SIMD_KERNEL_WASM_B64',
});
