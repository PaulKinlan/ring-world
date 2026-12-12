// Guard for ?flags=cylinder-light-sources in `@arcward/sim` (log 2026-12-11-cylinder-light-sources-transit-flicker): a sim sampler whose result a render pass draws (through an apps/web bridge) asks the frame light (`frameLightAtInto`, `frameDayFractionAt`) with the flag, so it follows a closed cylinder's own sources as the frame light does. This lists only those drawn samplers. Sim code that samples the ring's light scheme for gameplay or HUD text is deliberately not constrained here: a closed list of every caller would fail unrelated work each time someone adds one.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const srcRoot = dirname(fileURLToPath(import.meta.url));

/** Samplers whose result reaches a render pass (through an apps/web bridge): each must ask the frame light with its `cylinderSources` argument. */
const FRAME_LIGHT_CALLERS: readonly { file: string; fn: string }[] = [
  { file: 'transit/kinematics.ts', fn: 'sampleShadowFlickerInto' },
];

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') out.push(...sourceFiles(path));
    } else if (
      entry.name.endsWith('.ts') &&
      !entry.name.endsWith('.test.ts') &&
      !entry.name.endsWith('.d.ts')
    ) {
      out.push(path);
    }
  }
  return out;
}

function rel(file: string): string {
  return relative(srcRoot, file).split('\\').join('/');
}

describe('sim light samplers follow the frame light where they are drawn', () => {
  it('finds the sim sources', () => {
    expect(sourceFiles(srcRoot).map(rel)).toContain('transit/kinematics.ts');
  });

  it('has every drawn sampler ask the frame light with its flag argument', () => {
    for (const { file, fn } of FRAME_LIGHT_CALLERS) {
      const text = readFileSync(join(srcRoot, file), 'utf8');
      expect(text, file).toMatch(
        new RegExp(`export function ${fn}\\([^)]*\\bcylinderSources: boolean`),
      );
      expect(text, file).toMatch(/\bframeLightAtInto\([^)]*\bcylinderSources,?\s*\)/);
      expect(text, file).toMatch(/\bframeDayFractionAt\([^)]*\bcylinderSources\)/);
    }
  });
});
