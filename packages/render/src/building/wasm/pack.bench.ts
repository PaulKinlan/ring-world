import { expect, test } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  createBuildingPackScratch,
  generateProceduralSettlementBatch,
  packBuildingBatchInto,
} from '../batch.ts';
import { setBuildingWasmDisabled } from '../wasm.ts';

const RING = debugRing();
const CAM = { ts0: 0, s: 100, u: 0, h: 2.5 };

let sink = 0;

test('building/pack (TS vs WASM) across 128, 1024, 4096, 8192', async ({ bench }) => {
  const cases = [
    { label: 'n=128 (all-vis)', count: 128, radiusM: 360, drawDistM: 450 },
    { label: 'n=1024 (all-vis)', count: 1024, radiusM: 360, drawDistM: 450 },
    { label: 'n=4096 (all-vis)', count: 4096, radiusM: 360, drawDistM: 450 },
    { label: 'n=8192 (half-culled)', count: 8192, radiusM: 650, drawDistM: 450 },
  ] as const;

  const prepared = cases.map((c) => {
    const batch = generateProceduralSettlementBatch(RING, 'bench-bld', CAM, c.count, c.radiusM);
    const scratch = createBuildingPackScratch(4096);
    setBuildingWasmDisabled(true);
    const visTs = packBuildingBatchInto(batch, CAM, RING.circumferenceM, scratch, c.drawDistM);
    setBuildingWasmDisabled(false);
    const visWasm = packBuildingBatchInto(batch, CAM, RING.circumferenceM, scratch, c.drawDistM);
    expect(visWasm).toBe(visTs);
    return { ...c, batch, scratch, visWasm };
  });

  const entries = prepared.flatMap((p) => [
    bench(`${p.label} (TS)`, () => {
      setBuildingWasmDisabled(true);
      sink += packBuildingBatchInto(p.batch, CAM, RING.circumferenceM, p.scratch, p.drawDistM);
    }),
    bench(`${p.label} (WASM)`, () => {
      setBuildingWasmDisabled(false);
      sink += packBuildingBatchInto(p.batch, CAM, RING.circumferenceM, p.scratch, p.drawDistM);
    }),
  ]);

  await bench.compare(...entries);
  expect(sink).toBeGreaterThanOrEqual(0);
});
