import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseSculptShotArgs, sculptShotUsage } from './args.ts';
import { listSculptShotSources } from './capture.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../../..');

describe('tools/bench/src/sculpt-shot (off-GPU)', () => {
  it('parses CLI defaults and explicit flags cleanly', () => {
    const def = parseSculptShotArgs([]);
    expect(def.model).toBe('recipe/explorer-suit');
    expect(def.inspectMode).toBe('lit');
    expect(def.lod).toBe(0);
    expect(def.headed).toBe(false);

    const custom = parseSculptShotArgs([
      '--model',
      'craft/flycycle',
      '--mode',
      'smooth-normals',
      '--wireframe',
      '--crease',
      '25',
      '--subdiv',
      '1',
      '--taubin',
      '4',
      '--sdf-blend',
      '0.75',
      '--province',
      'amber-hollow',
      '--headed',
      '--require-hardware',
      '--json',
      '--out',
      '/tmp/sculpt-out',
    ]);
    expect(custom.model).toBe('craft/flycycle');
    expect(custom.inspectMode).toBe('smooth-normals');
    expect(custom.wireframe).toBe(true);
    expect(custom.creaseDeg).toBe(25);
    expect(custom.subdivideLevel).toBe(1);
    expect(custom.taubinIterations).toBe(4);
    expect(custom.sdfBlend).toBe(0.75);
    expect(custom.provinceId).toBe('amber-hollow');
    expect(custom.headed).toBe(true);
    expect(custom.requireHardware).toBe(true);
    expect(custom.json).toBe(true);
    expect(custom.outDir).toBe('/tmp/sculpt-out');
  });

  it('rejects unknown flags and invalid modes or subdiv levels', () => {
    expect(() => parseSculptShotArgs(['--nope'])).toThrow('Unknown sculpt-shot argument');
    expect(() => parseSculptShotArgs(['--mode', 'rainbow'])).toThrow('Unsupported inspect mode');
    expect(() => parseSculptShotArgs(['--subdiv', '5'])).toThrow('Invalid --subdiv level');
    expect(sculptShotUsage()).toContain('--model');
  });

  it('lists procedural recipes and manifest models without opening Chromium', () => {
    const sources = listSculptShotSources(REPO_ROOT);
    expect(sources.recipes).toContain('recipe/explorer-suit');
    expect(sources.models.length).toBeGreaterThan(100);
  });
});
