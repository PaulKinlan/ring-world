// Packages may depend only on packages of a strictly lower layer (plan section 2).
import type { Pkg } from './workspace.ts';

const ALLOWED_EXPORT_CONDITIONS = new Set(['default', 'workerd']);

function hasValidExports(p: Pkg): boolean {
  if (p.exportsEntry !== './src/index.ts' || p.exportKeys.length !== 1 || p.exportKeys[0] !== '.') {
    return false;
  }
  if (p.exportConditions === undefined) return true;
  const keys = Object.keys(p.exportConditions);
  if (keys.length === 0) return false;
  for (const key of keys) {
    if (!ALLOWED_EXPORT_CONDITIONS.has(key)) return false;
    if (typeof p.exportConditions[key] !== 'string') return false;
  }
  if (p.exportConditions.default !== './src/index.ts') return false;
  if ('workerd' in p.exportConditions && p.exportConditions.workerd !== './src/workerd.ts') {
    return false;
  }
  return true;
}

export function checkLayers(pkgs: Pkg[]): string[] {
  const errors: string[] = [];
  const byName = new Map(pkgs.map((p) => [p.name, p]));
  for (const p of pkgs) {
    if (!p.name.startsWith('@arcward/'))
      errors.push(`${p.dir}: package name must start with @arcward/`);
    if (typeof p.layer !== 'number') {
      errors.push(`${p.name}: missing "arcward": { "layer": N } in package.json`);
      continue;
    }
    if (!hasValidExports(p)) {
      errors.push(
        `${p.name}: "exports" must map "." to "./src/index.ts" (optionally with a "workerd": "./src/workerd.ts" condition) and nothing else`,
      );
    }
    for (const d of p.deps) {
      const dep = byName.get(d);
      if (!dep) {
        errors.push(`${p.name}: depends on unknown workspace package ${d}`);
        continue;
      }
      if (typeof dep.layer === 'number' && dep.layer >= p.layer) {
        errors.push(
          `${p.name} (layer ${p.layer}) may not depend on ${d} (layer ${dep.layer}): dependencies must point to a lower layer`,
        );
      }
    }
  }
  return errors;
}
