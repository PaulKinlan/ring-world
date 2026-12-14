import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWatBuild } from '../wat-build.ts';

runWatBuild({
  dir: dirname(fileURLToPath(import.meta.url)),
  moduleName: 'modal-simd-kernel',
  constName: 'MODAL_SIMD_KERNEL_WASM_B64',
});
