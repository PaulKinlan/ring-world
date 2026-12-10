// Composable world-generator registry (design 36, #2219).
// Works identically in Node, browsers, and Cloudflare workerd (no import.meta.glob).
import { DEFAULT_WORLD_GENERATOR, type RingSpec, type WorldGeneratorId } from '@arcward/core';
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
import { terracedGardenV1Generator } from './terraced-garden-v1.ts';
import { topopolisV1Generator } from './topopolis-v1.ts';
import type { WorldGenerator } from './types.ts';
import { volcanicCalderaV1Generator } from './volcanic-caldera-v1.ts';

worldGeneratorStore.set(ringV1Generator.id, ringV1Generator);
worldGeneratorStore.set(oneillHabitatV1Generator.id, oneillHabitatV1Generator);
worldGeneratorStore.set(oneillBandedV1Generator.id, oneillBandedV1Generator);
worldGeneratorStore.set(topopolisV1Generator.id, topopolisV1Generator);
worldGeneratorStore.set(archipelagoV1Generator.id, archipelagoV1Generator);
worldGeneratorStore.set(canyonRiftV1Generator.id, canyonRiftV1Generator);
worldGeneratorStore.set(alpineFjordV1Generator.id, alpineFjordV1Generator);
worldGeneratorStore.set(terracedGardenV1Generator.id, terracedGardenV1Generator);
worldGeneratorStore.set(volcanicCalderaV1Generator.id, volcanicCalderaV1Generator);
worldGeneratorStore.set(coralAtollV1Generator.id, coralAtollV1Generator);
worldGeneratorStore.set(desertDunesV1Generator.id, desertDunesV1Generator);
worldGeneratorStore.set(glacialIcecapV1Generator.id, glacialIcecapV1Generator);
worldGeneratorStore.set(fistOfGodV1Generator.id, fistOfGodV1Generator);
worldGeneratorStore.set(karstTowersV1Generator.id, karstTowersV1Generator);
worldGeneratorStore.set(braidedDeltaV1Generator.id, braidedDeltaV1Generator);
worldGeneratorStore.set(mesaButtesV1Generator.id, mesaButtesV1Generator);
worldGeneratorStore.set(basaltColumnsV1Generator.id, basaltColumnsV1Generator);
worldGeneratorStore.set(saltFlatsV1Generator.id, saltFlatsV1Generator);
worldGeneratorStore.set(cloudForestV1Generator.id, cloudForestV1Generator);
worldGeneratorStore.set(badlandsHoodoosV1Generator.id, badlandsHoodoosV1Generator);
worldGeneratorStore.set(glacialLagoonsV1Generator.id, glacialLagoonsV1Generator);
worldGeneratorStore.set(seaStacksV1Generator.id, seaStacksV1Generator);
worldGeneratorStore.set(limestoneCenotesV1Generator.id, limestoneCenotesV1Generator);
worldGeneratorStore.set(mangroveDeltasV1Generator.id, mangroveDeltasV1Generator);
worldGeneratorStore.set(obsidianSteppesV1Generator.id, obsidianSteppesV1Generator);
worldGeneratorStore.set(bioluminescentFjordsV1Generator.id, bioluminescentFjordsV1Generator);
worldGeneratorStore.set(redwoodCalderasV1Generator.id, redwoodCalderasV1Generator);

const registry = worldGeneratorStore;

const MAX_WORLD_GENERATOR_ID_LEN = 128;

function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c <= 0x1f || (c >= 0x7f && c <= 0x9f)) return true;
  }
  return false;
}

/** Registers a pluggable `WorldGenerator` (rejects empty/control-char ids, arrays, or missing methods). */
export function registerWorldGenerator(gen: WorldGenerator): void {
  if (!gen || typeof gen !== 'object' || Array.isArray(gen)) {
    throw new RangeError('registerWorldGenerator: generator must be an object');
  }
  const trimmed = typeof gen.id === 'string' ? gen.id.trim() : '';
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_WORLD_GENERATOR_ID_LEN ||
    hasControlChar(trimmed)
  ) {
    throw new RangeError('registerWorldGenerator: generator id must be a non-empty string');
  }
  if (
    typeof gen.heightAt !== 'function' ||
    typeof gen.materialAt !== 'function' ||
    typeof gen.sampleCoarse !== 'function' ||
    typeof gen.generateTile !== 'function' ||
    typeof gen.generateOverview !== 'function' ||
    typeof gen.groundFor !== 'function'
  ) {
    throw new RangeError(
      `registerWorldGenerator: generator "${trimmed}" is missing required methods`,
    );
  }
  registry.set(trimmed, gen);
}

/** Unregisters a custom generator id (the built-in default `'ring-v1'` cannot be removed). */
export function unregisterWorldGenerator(id: string): boolean {
  if (typeof id !== 'string') return false;
  const key = id.trim();
  if (key.length === 0 || key.toLowerCase() === DEFAULT_WORLD_GENERATOR) return false;
  return registry.delete(key);
}

/** True when a world generator is registered under `id` (exact or lowercase built-in match). */
export function hasWorldGenerator(id: string): boolean {
  if (typeof id !== 'string') return false;
  const key = id.trim();
  if (key.length === 0) return false;
  return registry.has(key) || registry.has(key.toLowerCase());
}

/** Returns the registered `WorldGenerator` for `id`, falling back cleanly to `'ring-v1'`. */
export function getWorldGenerator(id?: WorldGeneratorId | null): WorldGenerator {
  if (typeof id === 'string') {
    const key = id.trim();
    if (key.length > 0) {
      const found = registry.get(key) ?? registry.get(key.toLowerCase());
      if (found) return found;
    }
  }
  return ringV1Generator;
}

/** Resolves the active `WorldGenerator` for a `RingSpec` (defaults to `'ring-v1'`). */
export function generatorForSpec(
  spec: Pick<RingSpec, 'generator'> | null | undefined,
): WorldGenerator {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return ringV1Generator;
  return getWorldGenerator(spec.generator);
}

/** Lists all registered world generators in deterministic sorted id order. */
export function listWorldGenerators(): readonly WorldGenerator[] {
  return [...registry.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
