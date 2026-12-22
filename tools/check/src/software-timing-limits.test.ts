import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { stripNonCode } from './determinism.ts';
import {
  checkSoftwareTimingLimits,
  checkSoftwareTimingLimitsInStripped,
} from './software-timing-limits.ts';

const gate = (src: string) => checkSoftwareTimingLimitsInStripped('x.test.ts', stripNonCode(src));

describe('software-timing-limits: one Rule-9 cap on every adapter', () => {
  it('flags a larger limit picked by a software-adapter flag', () => {
    expect(gate('expect(m.normalisedMs).toBeLessThan(isSoftware ? 50.0 : 5.0);')).toHaveLength(1);
    expect(gate('const capMs = isSw ? 50 : 2.5;\nexpect(ms).toBeLessThan(capMs);')).toHaveLength(1);
    expect(gate('const budgetCapMs = isSoftwareAdapter ? 80 : 12;')).toHaveLength(1);
    expect(gate('expect(perFrameMs).toBeLessThan(software ? 25.0 : 2.0);')).toHaveLength(1);
    expect(gate('expect(frameRawMs).toBeLessThan(tier.software ? 200 : 12);')).toHaveLength(1);
    expect(gate('const budgetMs = sw ? 80 : 12;')).toHaveLength(1);
  });

  it('allows sizes and frame counts picked by the flag, single caps, comments and strings', () => {
    expect(gate('const width = isSoftware ? 320 : 1920;')).toEqual([]);
    expect(gate('const totalFrames = isSoftware ? 6 : 24;')).toEqual([]);
    expect(gate('const warmups = software ? 1 : 4;')).toEqual([]);
    expect(gate('const hA = tier.software ? 36 : 72;')).toEqual([]);
    expect(gate('expect(shift).toBeGreaterThan(tier.software ? 0.75 : 1.0);')).toEqual([]);
    expect(gate('expect(m.normalisedMs).toBeLessThan(5.0);')).toEqual([]);
    expect(gate('// toBeLessThan(isSoftware ? 50 : 5)')).toEqual([]);
    expect(gate("const s = 'capMs = isSw ? 50 : 5';")).toEqual([]);
  });

  it('passes on the live repository', () => {
    expect(checkSoftwareTimingLimits(resolve(import.meta.dirname, '../../..'))).toEqual([]);
  });
});
