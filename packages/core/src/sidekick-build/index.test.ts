import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  BLUEPRINT_GRID_M,
  BLUEPRINT_MAX_FOOTPRINT_M,
  BLUEPRINT_MAX_HEIGHT_M,
  BLUEPRINT_MAX_PARTS,
  BLUEPRINT_STEP_H_M,
  type Blueprint,
  type BlueprintPart,
  type BuildJob,
  type BuildJobPhase,
  type BuildStep,
  isBlueprint,
  isBuildJob,
  isBuildJobPhase,
  isBuildStep,
  type SidekickBuildJobMessage,
  type SidekickJobStateMessage,
  type SidekickJobStopMessage,
} from './index.ts';

const part: BlueprintPart = { kind: 'stone-wall', s: -1, u: 0, h: 0, rot: 3, mat: 0 };
const blueprint: Blueprint = { v: 1, parts: [part], footprintM: [2, 2], tags: ['mine'] };
const job: BuildJob = {
  ownerId: 'owner',
  sidekick: 'owner:1',
  taskId: 'task',
  id: 'job',
  request: 'A tower',
  phase: 'building',
  partsPlaced: 1,
  stepsSkipped: 0,
};

describe('sidekick build contracts', () => {
  it('uses the building grid and design 77 caps', () => {
    expect([BLUEPRINT_GRID_M, BLUEPRINT_STEP_H_M]).toEqual([2, 1.5]);
    expect([BLUEPRINT_MAX_PARTS, BLUEPRINT_MAX_FOOTPRINT_M, BLUEPRINT_MAX_HEIGHT_M]).toEqual([
      512, 64, 32,
    ]);
    const full = { ...blueprint, footprintM: [64, 64], parts: Array(512).fill(part) };
    expect(isBlueprint(full)).toBe(true);
    expect(isBlueprint({ ...full, parts: [...full.parts, part] })).toBe(false);
    for (const footprintM of [[66, 2], [2, 66], [0, 2], [2], [2, 3]]) {
      expect(isBlueprint({ ...blueprint, footprintM })).toBe(false);
    }
  });

  it('rejects invalid versions, sparse arrays, non-data fields and malformed grid parts', () => {
    expect(isBlueprint(blueprint)).toBe(true);
    for (const patch of [{ v: 2 }, { parts: Array(1) }, { tags: [1] }, { source: 'code' }]) {
      expect(isBlueprint({ ...blueprint, ...patch })).toBe(false);
    }
    for (const patch of [
      { kind: 'unknown' },
      { s: 0.5 },
      { u: NaN },
      { h: 22 },
      { rot: 4 },
      { mat: -1 },
    ]) {
      expect(isBlueprint({ ...blueprint, parts: [{ ...part, ...patch }] })).toBe(false);
    }
  });

  it('narrows all phases and checks identity and progress', () => {
    const phases = [
      'waiting',
      'thinking',
      'building',
      'checking',
      'done',
      'partial',
      'failed',
      'stopped',
    ] as const;
    expectTypeOf<(typeof phases)[number]>().toEqualTypeOf<BuildJobPhase>();
    for (const phase of phases) {
      expect(isBuildJobPhase(phase)).toBe(true);
      expect(isBuildJob({ ...job, phase })).toBe(true);
    }
    for (const patch of [
      { taskId: '' },
      { phase: 'complete' },
      { partsPlaced: -1 },
      { stepsSkipped: 0.1 },
    ]) {
      expect(isBuildJob({ ...job, ...patch })).toBe(false);
    }
  });

  it('keeps requests local and sends only world edits to the sim', () => {
    expectTypeOf<SidekickBuildJobMessage['step']['kind']>().toEqualTypeOf<'place' | 'modify'>();
    expectTypeOf<SidekickJobStateMessage>().not.toHaveProperty('request');
    expectTypeOf<SidekickJobStopMessage['jobId']>().toEqualTypeOf<BuildJob['id']>();
  });

  it.each([
    ['taller', 21],
    ['shorter', 21],
    ['wider', 32],
  ] as const)('bounds %s by whole cells along its axis', (op, max) => {
    const step = { kind: 'modify', target: '@selected', op };
    expect(isBuildStep({ ...step, cells: max })).toBe(true);
    for (const cells of [0, 1.5, max + 1, 1_000_000_000]) {
      expect(isBuildStep({ ...step, cells })).toBe(false);
    }
  });

  it('checks streamed steps by discriminant', () => {
    const steps: BuildStep[] = [
      { kind: 'place', blueprint, at: '@target' },
      { kind: 'modify', target: '@selected', op: 'taller', cells: 1 },
      { kind: 'modify', target: '@selected', op: 'rotate', turns: 3 },
      { kind: 'modify', target: '@selected', op: 'swap_material', mat: 0 },
      { kind: 'modify', target: '@selected', op: 'remove_group', group: 'roof-slate' },
      { kind: 'layout_script', at: '@player', source: 'return {}' },
      { kind: 'save', tags: ['tower'] },
    ];
    for (const step of steps) expect(isBuildStep(step)).toBe(true);
    for (const step of [
      null,
      { kind: 'place', blueprint, at: 'over there' },
      { kind: 'modify', target: '@selected', op: 'taller' },
      { kind: 'modify', target: '@selected', op: 'rotate', turns: 4 },
      { kind: 'modify', target: '@target', op: 'taller', cells: 1 },
      { kind: 'save', tags: [false] },
      { kind: 'layout_script', at: '@player', source: 1 },
      { kind: 'eval' },
    ]) {
      expect(isBuildStep(step)).toBe(false);
    }
  });
});
