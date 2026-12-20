// Forbids `@interpolate(flat)` and `@interpolate(flat, first)` in WGSL, which a WebGPU
// compatibility-mode device rejects (#7356, decision 2026-12-20-build-a-compatibility-level).
// Use `@interpolate(flat, either)`: the same result on a full device for values that are equal on
// every vertex of a primitive, and accepted on a compatibility device.
//
// Scans every `.wgsl` file and every non-test `.ts` file under `packages/` and `apps/` (WGSL is
// often built from plain string constants, not only `/* wgsl */` templates). Comments are ignored.
import { existsSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { readSnapshotText } from './snapshot.ts';
import { stripWgslComments } from './wgsl.ts';

export const COMPAT_WGSL_ROOTS = ['packages', 'apps'] as const;

/** Matches `@interpolate(flat)` and `@interpolate(flat, first)`, any spacing; not `flat, either`. */
export const FORBIDDEN_FLAT_RE = /@\s*interpolate\s*\(\s*flat\s*(?:,\s*first\s*)?,?\s*\)/g;

/** Returns `file:line: ...` errors for every forbidden flat interpolation in `src`. */
export function lintCompatWgsl(src: string, label: string): string[] {
  if (!src.includes('interpolate')) return [];
  const code = stripWgslComments(src);
  const errors: string[] = [];
  for (const m of code.matchAll(FORBIDDEN_FLAT_RE)) {
    const line = code.slice(0, m.index).split('\n').length;
    errors.push(
      `${label}:${line}: '${m[0]}' is not supported on a WebGPU compatibility device; use '@interpolate(flat, either)' (the value must be the same on every vertex of the primitive)`,
    );
  }
  return errors;
}

/** Runs the compat-wgsl repo check across `roots` in `root`. */
export function checkCompatWgsl(
  root: string,
  roots: readonly string[] = COMPAT_WGSL_ROOTS,
): string[] {
  const errors: string[] = [];
  const walk = (d: string) => {
    if (!existsSync(d)) return;
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (e.name === 'node_modules' || e.name === 'fixtures' || e.name === 'dist') continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.wgsl') || (e.name.endsWith('.ts') && !e.name.endsWith('.test.ts')))
        errors.push(...lintCompatWgsl(readSnapshotText(p), relative(root, p).replace(/\\/g, '/')));
    }
  };
  for (const rel of roots) walk(resolve(root, rel));
  return errors;
}
