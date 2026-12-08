import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { discoverJobHandlers, registerJobHandlers, type WorldgenJobHandler } from '../worker.ts';
import { generateTile } from './tile.ts';

describe('worldgen job handler registry', () => {
  it('discovers terrain/job.ts via import.meta.glob and serves genTile identically to generateTile', () => {
    const handlers = discoverJobHandlers();
    expect(handlers.has('genTile')).toBe(true);

    const { spec } = ringSpecFromName('worker-reg', presets.small);
    const ctx = ringContext(spec);
    const handler = handlers.get('genTile') as WorldgenJobHandler;
    const key = { level: 3, ts: 2, tu: -1 };
    const out = handler.handle(ctx, { kind: 'genTile', ringKey: ctx.ringKey, key });
    if (out instanceof Promise) throw new Error('expected sync tile handler');
    expect(out.result.kind).toBe('tile');
    if (out.result.kind !== 'tile') throw new Error('unreachable');

    const direct = generateTile(ctx, key);
    expect(out.result.data.heights).toEqual(direct.heights);
    expect(out.result.data.material).toEqual(direct.material);
    const d = out.result.data;
    // This tile holds water, so its water arrays are transferred too, not copied.
    expect(d.waterSurface && d.waterFlow && d.waterKind).toBeTruthy();
    expect(d.waterKind).toEqual(direct.waterKind);
    expect(out.transfer).toHaveLength(5);
    for (const b of [d.heights, d.material, d.waterSurface, d.waterFlow, d.waterKind])
      expect(out.transfer.includes((b as ArrayBufferView).buffer)).toBe(true);
  });

  it('registers handlers at arbitrary depths, supports default exports, and rejects duplicates', () => {
    const fakeOverview: WorldgenJobHandler = {
      kind: 'genOverview',
      handle() {
        throw new Error('stub');
      },
    };
    const fakeTile: WorldgenJobHandler = {
      kind: 'genTile',
      handle() {
        throw new Error('stub');
      },
    };
    const reg = registerJobHandlers({
      './overview/job.ts': { default: fakeOverview },
      './terrain/job.ts': { jobHandler: fakeTile },
    });
    expect([...reg.keys()].sort()).toEqual(['genOverview', 'genTile']);

    expect(() =>
      registerJobHandlers({
        './a/job.ts': { jobHandler: fakeTile },
        './b/job.ts': { jobHandler: fakeTile },
      }),
    ).toThrow(/duplicate/);

    expect(() => registerJobHandlers({ './bad/job.ts': {} })).toThrow(/does not export/);
  });
});
