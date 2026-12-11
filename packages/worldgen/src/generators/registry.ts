// Composable world-generator full synchronous registry (design 36, #2219, #4765).
// Works identically in Node, browsers, and Cloudflare workerd (no import.meta.glob).
// Side-effect-free at module import time: callers needing synchronous full-catalog access
// (e.g. `@arcward/collector` or Node tests) call `listWorldGenerators()` or
// `registerAllWorldGenerators()`; browser workers load individual non-default generators on
// demand via `ensureGeneratorForSpec()` in `./lazy.ts` so bare `/` ships zero unused generators.
import { alpineFjordV1Generator } from './alpine-fjord-v1.ts';
import { archipelagoV1Generator } from './archipelago-v1.ts';
import { badlandsHoodoosV1Generator } from './badlands-hoodoos-v1.ts';
import { basaltColumnsV1Generator } from './basalt-columns-v1.ts';
import { bioluminescentFjordsV1Generator } from './bioluminescent-fjords-v1.ts';
import { braidedDeltaV1Generator } from './braided-delta-v1.ts';
import { canyonRiftV1Generator } from './canyon-rift-v1.ts';
import { cloudForestV1Generator } from './cloud-forest-v1.ts';
import { coralAtollV1Generator } from './coral-atoll-v1.ts';
import { desertDunesV1Generator } from './desert-dunes-v1.ts';
import { worldGeneratorStore } from './dispatch.ts';
import { fistOfGodV1Generator } from './fist-of-god-v1.ts';
import { glacialIcecapV1Generator } from './glacial-icecap-v1.ts';
import { glacialLagoonsV1Generator } from './glacial-lagoons-v1.ts';
import { karstTowersV1Generator } from './karst-towers-v1.ts';
import { limestoneCenotesV1Generator } from './limestone-cenotes-v1.ts';
import { mangroveDeltasV1Generator } from './mangrove-deltas-v1.ts';
import { mesaButtesV1Generator } from './mesa-buttes-v1.ts';
import { obsidianSteppesV1Generator } from './obsidian-steppes-v1.ts';
import { oneillBandedV1Generator } from './oneill-banded-v1.ts';
import { oneillHabitatV1Generator } from './oneill-habitat-v1.ts';
import { redwoodCalderasV1Generator } from './redwood-calderas-v1.ts';
import { ringV1Generator } from './ring-v1.ts';
import { saltFlatsV1Generator } from './salt-flats-v1.ts';
import { seaStacksV1Generator } from './sea-stacks-v1.ts';
import {
  generatorForSpec,
  getWorldGenerator,
  hasWorldGenerator,
  listRegisteredWorldGenerators,
  registerWorldGenerator,
  unregisterWorldGenerator,
} from './store.ts';
import { terracedGardenV1Generator } from './terraced-garden-v1.ts';
import { topopolisV1Generator } from './topopolis-v1.ts';
import type { WorldGenerator } from './types.ts';
import { volcanicCalderaV1Generator } from './volcanic-caldera-v1.ts';

export {
  generatorForSpec,
  getWorldGenerator,
  hasWorldGenerator,
  listRegisteredWorldGenerators,
  registerWorldGenerator,
  unregisterWorldGenerator,
};

const BUILTIN_GENERATORS: readonly WorldGenerator[] = [
  ringV1Generator,
  oneillHabitatV1Generator,
  oneillBandedV1Generator,
  topopolisV1Generator,
  archipelagoV1Generator,
  canyonRiftV1Generator,
  alpineFjordV1Generator,
  terracedGardenV1Generator,
  volcanicCalderaV1Generator,
  coralAtollV1Generator,
  desertDunesV1Generator,
  glacialIcecapV1Generator,
  fistOfGodV1Generator,
  karstTowersV1Generator,
  braidedDeltaV1Generator,
  mesaButtesV1Generator,
  basaltColumnsV1Generator,
  saltFlatsV1Generator,
  cloudForestV1Generator,
  badlandsHoodoosV1Generator,
  glacialLagoonsV1Generator,
  seaStacksV1Generator,
  limestoneCenotesV1Generator,
  mangroveDeltasV1Generator,
  obsidianSteppesV1Generator,
  bioluminescentFjordsV1Generator,
  redwoodCalderasV1Generator,
];

let builtinsSeeded = false;

/** Synchronously registers all 27 built-in world generators in `worldGeneratorStore` (idempotent). */
export function registerAllWorldGenerators(): void {
  builtinsSeeded = true;
  for (const gen of BUILTIN_GENERATORS) {
    worldGeneratorStore.set(gen.id, gen);
  }
}

/**
 * Lists all registered world generators in deterministic sorted id order, ensuring all built-in
 * generators are registered synchronously on first call (preserves full-catalog behavior for
 * `@arcward/collector`, Node tools, and tests while keeping module import side-effect-free).
 */
export function listWorldGenerators(): readonly WorldGenerator[] {
  if (!builtinsSeeded) {
    registerAllWorldGenerators();
  }
  return listRegisteredWorldGenerators();
}
