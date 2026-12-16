// Structural parity, LOC bound, acyclic DAG, and zero performance.now() tests for craft/step.ts.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as stepExports from './step.ts';

const here = dirname(fileURLToPath(import.meta.url));
const stepDir = join(here, 'step');

const EXPECTED_FN_EXPORTS = [
  'createCraftState',
  'isCraftTier',
  'isFinitePos',
  'resetCraftAux',
  'sampleCraftSupport',
  'sanitisePos',
  'stepCraft',
  'stepCraftTrajectory',
  'stepCraftTrajectoryTs',
  'stepCraftTs',
] as const;

const EXPECTED_ALL_EXPORTS = [
  'MAX_CRAFT_STEP_DT_S',
  'MAX_CRAFT_TRAJECTORY_TICKS',
  ...EXPECTED_FN_EXPORTS,
].sort();

function collectSubmoduleFiles(): string[] {
  return readdirSync(stepDir)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .sort()
    .map((f) => join(stepDir, f));
}

function localImports(filePath: string): string[] {
  const src = readFileSync(filePath, 'utf8');
  const out: string[] = [];
  for (const m of src.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
    const spec = m[1];
    if (!spec) continue;
    const resolved = resolve(dirname(filePath), spec);
    if (resolved === resolve(here, 'step.ts') || resolved.startsWith(`${stepDir}/`)) {
      out.push(resolved);
    }
  }
  return out;
}

describe('craft/step modular barrel parity and structure', () => {
  it('preserves all 12 runtime exports', () => {
    const entries = new Map<string, unknown>(Object.entries(stepExports));
    expect([...entries.keys()].sort()).toEqual(EXPECTED_ALL_EXPORTS);
    expect(typeof entries.get('MAX_CRAFT_STEP_DT_S')).toBe('number');
    expect(typeof entries.get('MAX_CRAFT_TRAJECTORY_TICKS')).toBe('number');
    for (const name of EXPECTED_FN_EXPORTS) {
      expect(typeof entries.get(name), name).toBe('function');
    }
  });

  it('keeps step.ts and all submodules <= 600 LOC with an acyclic DAG and zero performance.now()', () => {
    const files = [join(here, 'step.ts'), ...collectSubmoduleFiles()];
    expect(files.length).toBeGreaterThanOrEqual(5);

    for (const file of files) {
      const src = readFileSync(file, 'utf8');
      const lines = src.split('\n').length;
      expect(lines, `${file} exceeds 600 LOC`).toBeLessThanOrEqual(600);
      expect(src, `${file} must not call performance.now()`).not.toMatch(/\bperformance\.now\b/);
    }

    const visiting = new Set<string>();
    const visited = new Set<string>();
    const visit = (file: string) => {
      if (visited.has(file)) return;
      expect(visiting.has(file), `cycle detected at ${file}`).toBe(false);
      visiting.add(file);
      for (const dep of localImports(file)) visit(dep);
      visiting.delete(file);
      visited.add(file);
    };
    for (const file of files) visit(file);
  });
});
