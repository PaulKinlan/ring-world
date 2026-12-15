// Synchronous core sim system discovery & ordering (#4765, #6309).
// Kept free of lazy/default-lazy globs so main-thread callers like `webmcp/shadow-world`
// can construct deterministic core `System[]` arrays without emitting a duplicate
// `default-lazy-systems` bundle in the client build.
import { system as atlasSystem } from '../atlas/system.ts';
import { system as clockSystem } from '../clock/system.ts';
import { system as craftSystem } from '../craft/system.ts';
import { system as diggingSystem } from '../digging/system.ts';
import { system as flySystem } from '../fly/system.ts';
import { system as playerSystem } from '../player/system.ts';
import { system as surveySystem } from '../survey/system.ts';
import { system as waterSystem } from '../water/system.ts';
import type { System } from './types.ts';

/** Always-wired core sim systems kept synchronous inside `startSimWorker`. */
export const CORE_SYSTEM_IDS: readonly string[] = [
  'atlas',
  'clock',
  'craft',
  'digging',
  'fly',
  'player',
  'survey',
  'water',
];

const CORE_SYSTEMS_RAW: readonly System[] = [
  atlasSystem,
  clockSystem,
  craftSystem,
  diggingSystem,
  flySystem,
  playerSystem,
  surveySystem,
  waterSystem,
];

/** Validates and orders a list of `System` objects by `order`, then `name`, rejecting duplicates. */
export function sortSystems(systems: readonly System[]): System[] {
  const out: System[] = [];
  const names = new Set<string>();
  for (const s of systems) {
    if (!s || typeof s !== 'object') throw new Error('system entry is not an object');
    if (typeof s.name !== 'string' || s.name.length === 0) {
      throw new Error('system has an invalid name');
    }
    if (!Number.isFinite(s.order)) {
      throw new Error(`system ${s.name} has a non-finite order`);
    }
    if (typeof s.tick !== 'function') {
      throw new Error(`system ${s.name} does not export a callable tick`);
    }
    if (names.has(s.name)) throw new Error(`two systems are named ${s.name}`);
    names.add(s.name);
    out.push(s);
  }
  return out.sort((a, b) => a.order - b.order || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** Returns the always-wired core sim systems in deterministic execution order. */
export function discoverCoreSystems(): System[] {
  return sortSystems(CORE_SYSTEMS_RAW);
}
