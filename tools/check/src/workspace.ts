// Reads the workspace: every package.json under apps/, packages/ and tools/.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Pkg {
  name: string;
  dir: string; // relative to the root, e.g. 'packages/core'
  layer: number | undefined;
  deps: string[]; // workspace package names this one declares
  exportsEntry: string | undefined;
  /** Conditional map under exports['.'] when '.' is a condition object (e.g. `{ workerd, default }`). */
  exportConditions?: Record<string, unknown> | undefined;
  /** Every key of the export map ('.' for a plain string). */
  exportKeys: string[];
}

export const GROUPS = ['apps', 'packages', 'tools'] as const;

export function readWorkspace(root: string): Pkg[] {
  const pkgs: Pkg[] = [];
  for (const group of GROUPS) {
    const groupDir = join(root, group);
    if (!existsSync(groupDir)) continue;
    for (const entry of readdirSync(groupDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const file = join(groupDir, entry.name, 'package.json');
      if (!existsSync(file)) continue;
      const json = JSON.parse(readFileSync(file, 'utf8')) as {
        name: string;
        arcward?: { layer?: number };
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
        exports?: Record<string, unknown> | string;
      };
      const all = { ...json.dependencies, ...json.devDependencies };
      const exp = json.exports;
      const dot = typeof exp === 'string' ? exp : exp?.['.'];
      const exportConditions =
        dot !== null && typeof dot === 'object' && !Array.isArray(dot)
          ? (dot as Record<string, unknown>)
          : undefined;
      const exportsEntry =
        typeof dot === 'string'
          ? dot
          : exportConditions && typeof exportConditions.default === 'string'
            ? exportConditions.default
            : undefined;
      pkgs.push({
        name: json.name,
        dir: `${group}/${entry.name}`,
        layer: json.arcward?.layer,
        deps: Object.keys(all)
          .filter((d) => d.startsWith('@arcward/'))
          .sort(),
        exportsEntry,
        exportConditions,
        exportKeys: typeof exp === 'string' ? ['.'] : Object.keys(exp ?? {}),
      });
    }
  }
  return pkgs.sort((a, b) => a.name.localeCompare(b.name));
}

/** Every .ts file under dir, recursively, skipping node_modules and fixtures. */
export function listTs(dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'fixtures') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...listTs(p));
    else if (e.name.endsWith('.ts')) out.push(p);
  }
  return out.sort();
}
