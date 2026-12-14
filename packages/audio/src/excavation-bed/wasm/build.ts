#!/usr/bin/env node
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveWat2Wasm, runWatBuild } from '../../dsp-wasm/wat-build.ts';

export { resolveWat2Wasm };

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  runWatBuild({
    dir: dirname(fileURLToPath(import.meta.url)),
    moduleName: 'excavation-bed-kernel',
    constName: 'AUDIO_EXCAVATION_BED_KERNEL_WASM_B64',
  });
}
