// Structural parity, LOC bound, acyclic DAG, and zero performance.now() tests for autopilot/autopilot.ts.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as autopilotExports from './autopilot.ts';

const here = dirname(fileURLToPath(import.meta.url));
const autopilotSubdir = join(here, 'autopilot');

const EXPECTED_RUNTIME_EXPORTS = [
  'AUTOPILOT_LOOKAHEAD_PROBES_M',
  'AUTOPILOT_OPTION_B_WINDOW_MARGIN',
  'CRUISE_AGL_PRESETS_M',
  'CRUISE_SPEED_PRESETS_MPS',
  'CYLINDER_CAP_CORRIDOR_LIMIT_FRAC',
  'CYLINDER_CAP_TURN_START_FRAC',
  'CYLINDER_MAX_ALTITUDE_FRAC',
  'createFlightAutopilotState',
  'detAtan2',
  'detHypot2',
  'isAutopilotPosOnOptionBWindow',
  'resetFlightAutopilotState',
  'resolveAutopilotBandPairs',
  'stepFlightAutopilot',
  'stepFlightAutopilotBatch',
  'wrapAutopilotAbsS',
] as const;

function collectSubmoduleFiles(): string[] {
  return readdirSync(autopilotSubdir)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .sort()
    .map((f) => join(autopilotSubdir, f));
}

function localImports(filePath: string): string[] {
  const src = readFileSync(filePath, 'utf8');
  const out: string[] = [];
  for (const m of src.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
    const spec = m[1];
    if (!spec) continue;
    const resolved = resolve(dirname(filePath), spec);
    if (resolved === resolve(here, 'autopilot.ts') || resolved.startsWith(`${autopilotSubdir}/`)) {
      out.push(resolved);
    }
  }
  return out;
}

describe('autopilot/autopilot modular barrel parity and structure', () => {
  it('preserves all 16 exported runtime symbols', () => {
    const entries = new Map<string, unknown>(Object.entries(autopilotExports));
    expect([...entries.keys()].sort()).toEqual([...EXPECTED_RUNTIME_EXPORTS]);
    for (const name of EXPECTED_RUNTIME_EXPORTS) {
      expect(entries.get(name), name).toBeDefined();
    }
  });

  it('keeps autopilot.ts and all submodules <= 600 LOC with an acyclic DAG and zero performance.now()', () => {
    const files = [join(here, 'autopilot.ts'), ...collectSubmoduleFiles()];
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
