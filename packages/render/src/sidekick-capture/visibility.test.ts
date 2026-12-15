import { describe, expect, it } from 'vitest';
import { ExplorerAvatarsPass } from '../avatars/pass.ts';
import {
  buildBuildingBatchFromItems,
  createBuildingPackScratch,
  packBuildingBatchInto,
} from '../building/batch.ts';
import { BuildingPass } from '../building/pass.ts';
import { SignalCairnsPass } from '../signal-cairns/pass.ts';
import { WorldMarkingsPass } from '../world-markings/pass.ts';
import { hideOtherAuthors } from './visibility.ts';

describe('shared-world capture visibility', () => {
  it('filters all mounted instances, preserving only trusted local rows, then restores', () => {
    const passes = [
      new BuildingPass(),
      new ExplorerAvatarsPass(),
      new SignalCairnsPass(),
      new WorldMarkingsPass(),
      new WorldMarkingsPass(),
    ];
    const items = [{ ownedByLocal: false }, {}, { ownedByLocal: true }];
    const restore = hideOtherAuthors(passes);
    for (const pass of passes) expect(pass.authoredVisibility.visible(items)).toEqual([items[2]]);
    restore();
    for (const pass of passes) expect(pass.authoredVisibility.visible(items)).toBe(items);
  });

  it('rejects any mounted authored pass lacking a filter without partially hiding the scene', () => {
    const pass = new SignalCairnsPass();
    expect(() => hideOtherAuthors([pass, { name: 'building' }])).toThrow(/building/);
    expect(pass.authoredVisibility.onlyLocal).toBe(false);
  });

  it('filters packed builds including ghosts before capacity limits and excludes unknown rows', () => {
    const part = { kind: 'stone-wall' as const, s: 2, u: 0, h: 0, yawRad: 0 };
    const batch = buildBuildingBatchFromItems('debug-ring', [
      part,
      { ...part, ownedByLocal: false, preview: 1 },
      { ...part, ownedByLocal: true, s: 5 },
    ]);
    const scratch = createBuildingPackScratch(1);
    const cam = { ts0: 0, s: 0, u: 0, h: 0 };
    expect(packBuildingBatchInto(batch, cam, 1000, scratch, 100, null, true)).toBe(1);
    expect(scratch.instanceData[0]).toBe(5);
    expect(packBuildingBatchInto(batch, cam, 1000, scratch)).toBe(1);
    expect(scratch.instanceData[0]).toBe(2);
  });
});
