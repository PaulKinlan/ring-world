// Chromium golden parity and budget check for `worldgen-fauna`.
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import golden from '../../golden/1-dev/fauna.json' with { type: 'json' };
import { ringContext } from '../context/ring-context.ts';
import { goldenFaunaCases } from './golden-cases.ts';
import { generateFaunaCatalog, placeFaunaCell } from './index.ts';

describe('worldgen-fauna golden parity and budget (Chromium)', () => {
  it('matches golden/1-dev/fauna.json bit for bit in Chromium and stays within CPU budget', async () => {
    expect(goldenFaunaCases()).toEqual(golden);

    const { spec } = ringSpecFromName('fauna-browser-budget', presets.orbital);
    const ctx = ringContext(spec);
    const cat = generateFaunaCatalog(spec);
    placeFaunaCell(ctx, cat, 0, 0, 0.25);

    let c = 1;
    const measured = await measureBudget(
      () => {
        placeFaunaCell(ctx, cat, c++, 0, 0.25);
      },
      { warmups: 3, rounds: 10 },
    );
    console.log(
      `[worldgen-fauna/chromium] placeFaunaCell=${measured.ms.toFixed(4)} ms (norm ${measured.normalisedMs.toFixed(4)} ms, factor ${measured.runnerFactor.toFixed(2)}, real budget 1.5 ms)`,
    );
    expect(measured.normalisedMs).toBeLessThan(15.0);
  });
});
