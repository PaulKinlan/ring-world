// Structural parity, LOC bound, acyclic DAG, and zero performance.now() tests for sound-mixer/boot.ts.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as bootExports from './boot.ts';

const here = dirname(fileURLToPath(import.meta.url));
const bootSubdir = join(here, 'boot');

const EXPECTED_RUNTIME_EXPORTS = ['SOUND_MIXER_CSS', 'attachSoundMixer'] as const;

function collectSubmoduleFiles(): string[] {
  return readdirSync(bootSubdir)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .sort()
    .map((f) => join(bootSubdir, f));
}

function localImports(filePath: string): string[] {
  const src = readFileSync(filePath, 'utf8');
  const out: string[] = [];
  for (const m of src.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
    const spec = m[1];
    if (!spec) continue;
    const resolved = resolve(dirname(filePath), spec);
    if (resolved === resolve(here, 'boot.ts') || resolved.startsWith(`${bootSubdir}/`)) {
      out.push(resolved);
    }
  }
  return out;
}

describe('sound-mixer/boot modular barrel parity and structure', () => {
  it('preserves all exported runtime symbols', () => {
    const entries = new Map<string, unknown>(Object.entries(bootExports));
    expect([...entries.keys()].sort()).toEqual([...EXPECTED_RUNTIME_EXPORTS]);
    expect(typeof entries.get('SOUND_MIXER_CSS')).toBe('string');
    expect(typeof entries.get('attachSoundMixer')).toBe('function');
  });

  it('keeps boot.ts and all submodules <= 600 LOC with an acyclic DAG and zero performance.now()', () => {
    const files = [join(here, 'boot.ts'), ...collectSubmoduleFiles()];
    expect(files.length).toBeGreaterThanOrEqual(6);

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
