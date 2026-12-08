// Imports must go through another package's entry and be declared as a dependency,
// and relative imports must not leave the package.
import { readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { listTs, type Pkg } from './workspace.ts';

const IMPORT_RE =
  /^\s*(?:import|export)\b[^;'"]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)|^\s*import\s*['"]([^'"]+)['"]/gm;
/(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|import\s+['"]([^'"]+)['"]/g;

export function checkImports(root: string, pkgs: Pkg[]): string[] {
  const errors: string[] = [];
  for (const p of pkgs) {
    const pkgRoot = resolve(root, p.dir);
    for (const file of listTs(pkgRoot)) {
      const src = readFileSync(file, 'utf8');
      const rel = relative(root, file);
      for (const m of src.matchAll(IMPORT_RE)) {
        const spec = m[1] ?? m[2] ?? m[3];
        if (!spec) continue;
        if (spec.startsWith('@arcward/')) {
          const parts = spec.split('/');
          const name = parts.slice(0, 2).join('/');
          if (parts.length > 2)
            errors.push(`${rel}: deep import '${spec}'; import '${name}' instead`);
          if (name !== p.name && !p.deps.includes(name)) {
            errors.push(`${rel}: imports ${name} but ${p.name} does not list it in package.json`);
          }
        } else if (spec.startsWith('.')) {
          const target = resolve(join(file, '..'), spec);
          if (!target.startsWith(pkgRoot)) {
            errors.push(
              `${rel}: relative import '${spec}' leaves the package; use the other package's entry`,
            );
          }
        }
      }
    }
  }
  return errors;
}
