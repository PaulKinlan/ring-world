// Guard for ?flags=cylinder-light-sources (decision 2026-12-11-cylinder-light-sources-in-the-frame-light): a mounted render pass that keeps the flag (`#cylinderSources`) must be the object the Renderer mounts and must have `setRenderFlags`, or the flag never reaches it and it stays on the ring's scheme without a sign. It does not list every file that may call the scheme: a closed list would fail unrelated work each time a pass adds one.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { discoverPasses } from '../frame/passes.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from './cylinder-sources.ts';

const srcRoot = dirname(dirname(fileURLToPath(import.meta.url)));

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && entry.name !== 'wasm') out.push(...sourceFiles(path));
    } else if (
      entry.name.endsWith('.ts') &&
      !entry.name.endsWith('.test.ts') &&
      !entry.name.endsWith('.d.ts') &&
      !/workbench/.test(entry.name)
    ) {
      out.push(path);
    }
  }
  return out;
}

describe('render passes sample the frame light, not the ring scheme', () => {
  const files = sourceFiles(srcRoot);

  it('finds the render sources', () => {
    expect(
      files.some((f) => relative(srcRoot, f).split('\\').join('/') === 'sky/light-compat.ts'),
    ).toBe(true);
  });

  it('hands the flag to every mounted pass whose source reads it', () => {
    // A pass that keeps the flag (`#cylinderSources`) must be the object the Renderer mounts, with
    // `setRenderFlags`, or the flag never reaches it and it stays on the scheme without a sign.
    const readers: string[] = [];
    for (const entry of discoverPasses()) {
      const text = readFileSync(join(srcRoot, entry.id, 'pass.ts'), 'utf8');
      if (!text.includes('#cylinderSources')) continue;
      readers.push(entry.id);
      const pass = entry.module.default() as {
        setRenderFlags?: (flags: ReadonlySet<string>) => void;
      };
      expect(typeof pass.setRenderFlags, `${entry.id} setRenderFlags`).toBe('function');
      pass.setRenderFlags?.(new Set([CYLINDER_LIGHT_SOURCES_FLAG]));
    }
    expect(readers).toContain('atmosphere-hifi');
  });
});
