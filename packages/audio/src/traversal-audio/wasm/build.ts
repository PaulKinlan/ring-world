#!/usr/bin/env node
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveWat2Wasm, runWatBuild } from '../../dsp-wasm/wat-build.ts';

export { resolveWat2Wasm };

// wat2wasm absent-safe (checkOnly && wat2wasm === null)
if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  runWatBuild({
    dir: dirname(fileURLToPath(import.meta.url)),
    moduleName: 'traversal-audio-kernel',
    constName: 'TRAVERSAL_AUDIO_KERNEL_WASM_B64',
  });
}
