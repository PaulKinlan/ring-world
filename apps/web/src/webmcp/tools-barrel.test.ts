// Structural parity, LOC bound, acyclic DAG, and zero performance.now() tests for webmcp/tools.ts.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as toolsExports from './tools.ts';

const here = dirname(fileURLToPath(import.meta.url));
const toolsSubdir = join(here, 'tools');

const EXPECTED_RUNTIME_EXPORTS = ['createWebMcpTools'] as const;

function collectSubmoduleFiles(): string[] {
  return readdirSync(toolsSubdir)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .sort()
    .map((f) => join(toolsSubdir, f));
}

function localImports(filePath: string): string[] {
  const src = readFileSync(filePath, 'utf8');
  const out: string[] = [];
  for (const m of src.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
    const spec = m[1];
    if (!spec) continue;
    const resolved = resolve(dirname(filePath), spec);
    if (resolved === resolve(here, 'tools.ts') || resolved.startsWith(`${toolsSubdir}/`)) {
      out.push(resolved);
    }
  }
  return out;
}

describe('webmcp/tools modular barrel parity and structure', () => {
  it('preserves all exported runtime symbols', () => {
    const entries = new Map<string, unknown>(Object.entries(toolsExports));
    expect([...entries.keys()].sort()).toEqual([...EXPECTED_RUNTIME_EXPORTS]);
    for (const name of EXPECTED_RUNTIME_EXPORTS) {
      expect(typeof entries.get(name), name).toBe('function');
    }
  });

  it('keeps tools.ts and all submodules <= 600 LOC with an acyclic DAG and zero performance.now()', () => {
    const files = [join(here, 'tools.ts'), ...collectSubmoduleFiles()];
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
