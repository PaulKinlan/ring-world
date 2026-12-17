// Structural & export-parity checks for the modularized `device/vram*.ts` files.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as vram from './vram.ts';
import * as vramEstimate from './vram-estimate.ts';
import * as vramGovernor from './vram-governor.ts';
import * as vramTracker from './vram-tracker.ts';

const DEVICE_DIR = new URL('.', import.meta.url).pathname;

const RUNTIME_FILES = [
  'vram.ts',
  'vram-estimate.ts',
  'vram-tracker.ts',
  'vram-governor.ts',
] as const;

const INTERNAL_IMPORT_RE = /from\s+['"]\.\/(vram(?:-[a-z]+)?\.ts)['"]/g;

function readLoc(filename: string): string[] {
  return readFileSync(join(DEVICE_DIR, filename), 'utf8').split('\n');
}

describe('device/vram modular split invariants', () => {
  it('preserves 100% export identity across the barrel and submodules', () => {
    expect(vram.VRAM_SUBSYSTEMS).toBe(vramEstimate.VRAM_SUBSYSTEMS);
    expect(vram.VRAM_METRIC).toBe(vramEstimate.VRAM_METRIC);
    expect(vram.VRAM_CEILING_BYTES).toBe(vramEstimate.VRAM_CEILING_BYTES);
    expect(vram.formatBlockLayout).toBe(vramEstimate.formatBlockLayout);
    expect(vram.estimateTextureBytes).toBe(vramEstimate.estimateTextureBytes);
    expect(vram.estimateBufferBytes).toBe(vramEstimate.estimateBufferBytes);
    expect(vram.classifyVramSubsystem).toBe(vramEstimate.classifyVramSubsystem);

    expect(vram.VramTracker).toBe(vramTracker.VramTracker);
    expect(vram.attachVramTracker).toBe(vramTracker.attachVramTracker);
    expect(vram.vramTrackerFor).toBe(vramTracker.vramTrackerFor);

    expect(vram.vramCeilingForQuality).toBe(vramGovernor.vramCeilingForQuality);
    expect(vram.VramGovernor).toBe(vramGovernor.VramGovernor);

    const expectedKeys = [
      ...Object.keys(vramEstimate),
      ...Object.keys(vramTracker),
      ...Object.keys(vramGovernor),
    ].sort();
    expect(Object.keys(vram).sort()).toEqual(expectedKeys);
  });

  it('keeps every runtime module and this test at or below 600 LOC', () => {
    for (const file of [...RUNTIME_FILES, 'vram-barrel.test.ts']) {
      const lines = readLoc(file).length;
      expect(lines, `${file} exceeds 600 LOC (${lines})`).toBeLessThanOrEqual(600);
    }
  });

  it('maintains a strictly acyclic dependency graph among vram*.ts modules', () => {
    const graph = new Map<string, string[]>();
    for (const file of RUNTIME_FILES) {
      const src = readFileSync(join(DEVICE_DIR, file), 'utf8');
      const deps: string[] = [];
      for (const match of src.matchAll(INTERNAL_IMPORT_RE)) {
        if (match[1]) deps.push(match[1]);
      }
      graph.set(file, deps);
    }

    const visiting = new Set<string>();
    const visited = new Set<string>();
    const dfs = (node: string) => {
      if (visited.has(node)) return;
      expect(visiting.has(node), `cycle involving ${node}`).toBe(false);
      visiting.add(node);
      for (const dep of graph.get(node) ?? []) {
        dfs(dep);
      }
      visiting.delete(node);
      visited.add(node);
    };
    for (const file of RUNTIME_FILES) dfs(file);
  });

  it('introduces no new wall-clock timer calls beyond the original two defaults', () => {
    const timerToken = ['performance', 'now'].join('.');
    let totalCount = 0;
    for (const file of RUNTIME_FILES) {
      const codeOnly = readFileSync(join(DEVICE_DIR, file), 'utf8').replace(
        /\/\*[\s\S]*?\*\/|\/\/.*$/gm,
        '',
      );
      totalCount += codeOnly.split(timerToken).length - 1;
    }
    expect(totalCount).toBeLessThanOrEqual(2);
  });
});
