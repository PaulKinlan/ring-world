import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import {
  discoverJobHandlers,
  discoverLazyJobHandlers,
  registerJobHandlers,
  type WorldgenJobHandler,
} from '../worker.ts';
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

  it('keeps Tile-0/early handlers eager and maintains 1:1 kind parity with discoverJobHandlers (#6433)', async () => {
    const eager = discoverJobHandlers();
    const lazy = discoverLazyJobHandlers();
    expect([...lazy.keys()].sort()).toEqual([...eager.keys()].sort());

    const { spec } = ringSpecFromName('lazy-parity', presets.small);
    const ctx = ringContext(spec);
    const tileHandler = lazy.get('genTile') as WorldgenJobHandler;
    const tileOut = tileHandler.handle(ctx, {
      kind: 'genTile',
      ringKey: ctx.ringKey,
      key: { level: 3, ts: 2, tu: -1 },
    });
    expect(tileOut instanceof Promise).toBe(false);

    const waterHandler = lazy.get('genWaterNetwork') as WorldgenJobHandler;
    const waterOut = waterHandler.handle(ctx, {
      kind: 'genWaterNetwork',
      ringKey: ctx.ringKey,
      provinceId: 4,
    });
    expect(waterOut instanceof Promise).toBe(false);

    const plantsHandler = lazy.get('genPlants') as WorldgenJobHandler;
    const plantsOut = await plantsHandler.handle(ctx, {
      kind: 'genPlants',
      ringKey: ctx.ringKey,
      key: { level: 2, ts: 0, tu: 0 },
    });
    expect(plantsOut.result.kind).toBe('plants');

    const featuresHandler = lazy.get('genSectorFeatures') as WorldgenJobHandler;
    const featuresOut = await featuresHandler.handle(ctx, {
      kind: 'genSectorFeatures',
      ringKey: ctx.ringKey,
      i: 0,
      j: 0,
    });
    expect(featuresOut.result.kind).toBe('sectorFeatures');

    const groveHandler = lazy.get('genGrovePlants') as WorldgenJobHandler;
    const groveOut = await groveHandler.handle(ctx, {
      kind: 'genGrovePlants',
      ringKey: ctx.ringKey,
      key: { level: 2, ts: 0, tu: 0 },
      plantings: [],
      timeS: 0,
    });
    expect(groveOut.result.kind).toBe('plants');

    const treeHandler = lazy.get('genTreeMesh') as WorldgenJobHandler;
    const treeOut = await treeHandler.handle(ctx, {
      kind: 'genTreeMesh',
      ringKey: ctx.ringKey,
      species: 0,
      variant: 0,
    });
    expect(treeOut.result.kind).toBe('treeMesh');

    const telescopeHandler = lazy.get('genTelescopePatch') as WorldgenJobHandler;
    const telescopeOut = await telescopeHandler.handle(ctx, {
      kind: 'genTelescopePatch',
      ringKey: ctx.ringKey,
      centre: { ts0: 0, s: 0, u: 0 },
      widthM: 256,
      timeS: 0,
    } as never);
    expect((telescopeOut.result as { kind: string }).kind).toBe('telescopePatch');
  });

  it('deduplicates concurrent lazy handler loads, caches resolved modules, and recovers after transient load failure (#6433)', async () => {
    const { spec } = ringSpecFromName('lazy-dedup', presets.small);
    const ctx = ringContext(spec);
    let loadCalls = 0;
    let shouldFail = true;
    let resolveLoad!: () => void;
    const gate = new Promise<void>((resolve) => {
      resolveLoad = resolve;
    });

    const registry = discoverLazyJobHandlers([
      [
        'genPlants',
        async () => {
          loadCalls++;
          if (shouldFail) {
            throw new Error('transient chunk fetch failure');
          }
          await gate;
          return {
            jobHandler: {
              kind: 'genPlants',
              handle() {
                return {
                  result: {
                    kind: 'plants',
                    data: { instances: new Float32Array(0), count: 0 },
                  },
                } as never;
              },
            },
          };
        },
      ],
    ]);

    const handler = registry.get('genPlants') as WorldgenJobHandler;
    await expect(
      handler.handle(ctx, {
        kind: 'genPlants',
        ringKey: ctx.ringKey,
        key: { level: 3, ts: 0, tu: 0 },
      }),
    ).rejects.toThrow(/transient chunk fetch failure/);
    expect(loadCalls).toBe(1);

    shouldFail = false;
    const p1 = handler.handle(ctx, {
      kind: 'genPlants',
      ringKey: ctx.ringKey,
      key: { level: 3, ts: 1, tu: 0 },
    });
    const p2 = handler.handle(ctx, {
      kind: 'genPlants',
      ringKey: ctx.ringKey,
      key: { level: 3, ts: 2, tu: 0 },
    });
    resolveLoad();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.result.kind).toBe('plants');
    expect(r2.result.kind).toBe('plants');
    expect(loadCalls).toBe(2);

    // Subsequent calls execute directly on the cached handler without re-invoking load().
    const r3 = handler.handle(ctx, {
      kind: 'genPlants',
      ringKey: ctx.ringKey,
      key: { level: 3, ts: 3, tu: 0 },
    });
    expect(r3 instanceof Promise).toBe(false);
    expect(loadCalls).toBe(2);
  });
});
