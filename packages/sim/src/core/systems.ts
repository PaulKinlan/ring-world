// Systems are found by folder scan: every `src/<name>/system.ts` that exports `system`.
// Adding a system is adding a folder; nothing here changes.
import type { System } from './types.ts';

interface SystemModule {
  system?: System;
}

/** Orders systems by `order`, then name, and rejects duplicates. Exported for tests. */
export function orderSystems(modules: Record<string, SystemModule>): System[] {
  if (!modules || typeof modules !== 'object') return [];
  const out: System[] = [];
  const names = new Set<string>();
  for (const [file, mod] of Object.entries(modules)) {
    const s = mod?.system;
    if (!s || typeof s !== 'object') throw new Error(`${file} does not export \`system\``);
    if (typeof s.name !== 'string' || s.name.length === 0) {
      throw new Error(`${file} system has an invalid name`);
    }
    if (!Number.isFinite(s.order)) {
      throw new Error(`${file} system ${s.name} has a non-finite order`);
    }
    if (typeof s.tick !== 'function') {
      throw new Error(`${file} system ${s.name} does not export a callable tick`);
    }
    if (names.has(s.name)) throw new Error(`two systems are named ${s.name}`);
    names.add(s.name);
    out.push(s);
  }
  return out.sort((a, b) => a.order - b.order || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** Every system in the package, in run order. */
export function discoverSystems(): System[] {
  return orderSystems(import.meta.glob<SystemModule>('../*/system.ts', { eager: true }));
}
