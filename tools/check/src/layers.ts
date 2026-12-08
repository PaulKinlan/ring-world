// Packages may depend only on packages of a strictly lower layer (plan section 2).
import type { Pkg } from './workspace.ts';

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
    if (p.exportsEntry !== './src/index.ts' || p.exportKeys.length !== 1) {
      errors.push(`${p.name}: "exports" must map "." to "./src/index.ts" and nothing else`);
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
