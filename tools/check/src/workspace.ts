// Reads the workspace: every package.json under apps/, packages/ and tools/.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { getActiveRepoSnapshot } from './snapshot.ts';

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

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function readWorkspace(root: string): Pkg[] {
  const pkgs: Pkg[] = [];
  for (const group of GROUPS) {
    const groupDir = join(root, group);
    if (!existsSync(groupDir)) continue;
    for (const entry of readdirSync(groupDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const file = join(groupDir, entry.name, 'package.json');
      if (!existsSync(file)) continue;
      const relPkg = `${group}/${entry.name}`;
      let parsed: unknown;
      try {
        parsed = JSON.parse(readFileSync(file, 'utf8'));
      } catch (err) {
        throw new Error(
          `${relPkg}/package.json: invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      if (!isRecord(parsed)) {
        throw new Error(`${relPkg}/package.json: top-level JSON value must be an object`);
      }
      const depsObj = isRecord(parsed.dependencies) ? parsed.dependencies : {};
      const devDepsObj = isRecord(parsed.devDependencies) ? parsed.devDependencies : {};
      const all = { ...depsObj, ...devDepsObj };
      const exp = parsed.exports;
      const dot =
        typeof exp === 'string'
          ? exp
          : isRecord(exp) && Object.hasOwn(exp, '.')
            ? exp['.']
            : undefined;
      const exportConditions = isRecord(dot) ? dot : undefined;
      const exportsEntry =
        typeof dot === 'string'
          ? dot
          : exportConditions &&
              Object.hasOwn(exportConditions, 'default') &&
              typeof exportConditions.default === 'string'
            ? exportConditions.default
            : undefined;
      const arcward = isRecord(parsed.arcward) ? parsed.arcward : undefined;
      const rawLayer =
        arcward && Object.hasOwn(arcward, 'layer') && typeof arcward.layer === 'number'
          ? arcward.layer
          : undefined;
      const name =
        Object.hasOwn(parsed, 'name') && typeof parsed.name === 'string' ? parsed.name : '';
      pkgs.push({
        name,
        dir: relPkg,
        layer: rawLayer,
        deps: Object.keys(all)
          .filter((d) => d.startsWith('@arcward/'))
          .sort(),
        exportsEntry,
        exportConditions,
        exportKeys: typeof exp === 'string' ? ['.'] : isRecord(exp) ? Object.keys(exp) : [],
      });
    }
  }
  return pkgs.sort((a, b) => a.name.localeCompare(b.name));
}

/** Every .ts file under dir, recursively, skipping node_modules and fixtures. */
export function listTs(dir: string): string[] {
  const snap = getActiveRepoSnapshot();
  if (snap) {
    const absDir = resolve(dir);
    if (absDir === snap.root || absDir.startsWith(`${snap.root}${sep}`)) {
      return snap.listTs(absDir);
    }
  }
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
