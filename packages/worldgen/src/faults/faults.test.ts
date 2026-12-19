import { absS, type Condition, isRingFault, type RingSpec } from '@arcward/core';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { worldGeneratorStore } from '../generators/dispatch.ts';
import { ensureGeneratorForSpec } from '../generators/lazy.ts';
import { generateRingHistory } from '../lore/history.ts';
import {
  createSectorDanger,
  sectorDangerAt,
  survivalProfileOf,
} from '../survival-profile/profile.ts';
import {
  classifyFaultScale,
  describeRingFaults,
  MAX_RING_FAULTS,
  ringFaults,
  verifyFaultSiteReachable,
} from './index.ts';

function withCondition(spec: RingSpec, condition: Condition): RingSpec {
  return { ...spec, condition };
}

describe('worldgen-ring-faults (#4934)', () => {
  it('is strictly deterministic across repeated calls and distinct RingContext instances', () => {
    const spec = withCondition(ringSpecFromName('amber-hollow', presets.small).spec, 'failing');
    const a = ringFaults(ringContext(spec));
    const b = ringFaults(ringContext(spec));
    const c = ringFaults(ringContext(spec));

    expect(a.length).toBeGreaterThanOrEqual(4);
    expect(a).toEqual(b);
    expect(b).toEqual(c);

    // Mutating returned array does not corrupt internal WeakMap cache.
    const ctx = ringContext(spec);
    const first = ringFaults(ctx);
    const savedLen = first.length;
    first.pop();
    expect(ringFaults(ctx).length).toBe(savedLen);
  });

  it('produces zero faults on pristine rings and increasing counts across weathered, failing, wrecked', () => {
    const base = ringSpecFromName('amber-hollow', presets.great).spec;
    const pristine = ringFaults(ringContext(withCondition(base, 'pristine')));
    const weathered = ringFaults(ringContext(withCondition(base, 'weathered')));
    const failing = ringFaults(ringContext(withCondition(base, 'failing')));
    const wrecked = ringFaults(ringContext(withCondition(base, 'wrecked')));

    expect(pristine).toEqual([]);
    expect(weathered.length).toBeGreaterThanOrEqual(2);
    expect(failing.length).toBeGreaterThan(weathered.length);
    expect(wrecked.length).toBeGreaterThan(failing.length);
    expect(wrecked.length).toBeLessThanOrEqual(MAX_RING_FAULTS);
  });

  it('matches fault kinds strictly to the ring day scheme (no shadow-plate faults without plates)', () => {
    const squaresSpec = withCondition(
      ringSpecFromName('amber-hollow', { ...presets.great, light: 'squares' }).spec,
      'failing',
    );
    const orbitalSpec = withCondition(
      ringSpecFromName('amber-hollow', { ...presets.orbital, light: 'orbital' }).spec,
      'failing',
    );
    const artificialSpec = withCondition(
      ringSpecFromName('amber-hollow', { ...presets.small, light: 'artificial' }).spec,
      'failing',
    );

    const squaresFaults = ringFaults(ringContext(squaresSpec));
    const orbitalFaults = ringFaults(ringContext(orbitalSpec));
    const artificialFaults = ringFaults(ringContext(artificialSpec));

    expect(squaresFaults.some((f) => f.kind === 'shadow-plate')).toBe(true);
    expect(squaresFaults.every((f) => f.kind !== 'light-segment')).toBe(true);
    // Failing shadow-plate rings expose both permanent-day and permanent-night stalled plates.
    const plateStates = new Set(
      squaresFaults.filter((f) => f.kind === 'shadow-plate').map((f) => f.span.plateState),
    );
    expect(plateStates.has('permanent-day')).toBe(true);
    expect(plateStates.has('permanent-night')).toBe(true);

    // Orbital ring has neither shadow plates nor artificial light segments.
    expect(orbitalFaults.length).toBeGreaterThanOrEqual(4);
    expect(orbitalFaults.every((f) => f.kind === 'transit-line')).toBe(true);

    // Artificial ring has light-segment faults and zero shadow-plate faults.
    expect(artificialFaults.some((f) => f.kind === 'light-segment')).toBe(true);
    expect(artificialFaults.every((f) => f.kind !== 'shadow-plate')).toBe(true);
  });

  it('spreads workNeeded from one-person (solo) to party and community scale on failing rings', () => {
    for (const [name, key] of [
      ['amber-hollow', 'small'],
      ['amber-hollow', 'great'],
      ['amber-hollow', 'orbital'],
      ['pale-span', 'bishop'],
    ] as const) {
      const overrides = presets[key];
      const spec = withCondition(ringSpecFromName(name, overrides).spec, 'failing');
      const faults = ringFaults(ringContext(spec));
      const scales = new Set(faults.map((f) => classifyFaultScale(f.workNeeded)));
      expect(scales.has('solo'), `${name}/${key} missing solo fault`).toBe(true);
      expect(scales.has('party'), `${name}/${key} missing party fault`).toBe(true);
      expect(scales.has('community'), `${name}/${key} missing community fault`).toBe(true);

      const minWork = Math.min(...faults.map((f) => f.workNeeded));
      const maxWork = Math.max(...faults.map((f) => f.workNeeded));
      expect(maxWork).toBeGreaterThanOrEqual(minWork * 10);
    }
  });

  it('links generated faults coherently to lore history failure events and valid core contracts', () => {
    const spec = withCondition(ringSpecFromName('amber-hollow', presets.great).spec, 'failing');
    const ctx = ringContext(spec);
    const history = generateRingHistory(spec);
    const historyIds = new Set(history.events.map((e) => e.id));
    const details = describeRingFaults(ctx);
    const faults = ringFaults(ctx);

    expect(details.length).toBe(faults.length);
    const seenIds = new Set<string>();
    for (let i = 0; i < details.length; i++) {
      const d = details[i];
      const f = faults[i];
      if (!d || !f) throw new Error('expected matching fault detail entry');
      expect(d.fault).toEqual(f);
      expect(isRingFault(f)).toBe(true);
      expect(seenIds.has(f.id)).toBe(false);
      seenIds.add(f.id);
      if (d.historyEventId !== null) {
        expect(historyIds.has(d.historyEventId)).toBe(true);
      }
    }
    expect(details.some((d) => d.historyEventId === 'ev-plate-stall')).toBe(true);
  });

  it('retries cold fault and danger surveys on the same cylinder after terrain loads (#7257)', async () => {
    const spec = withCondition(
      ringSpecFromName('island-repair', cylinderPresets.islandThree).spec,
      'failing',
    );
    const id = 'oneill-habitat-v1';
    const previous = worldGeneratorStore.get(id);
    worldGeneratorStore.delete(id);
    try {
      const ctx = ringContext(spec);
      const cold = ringFaults(ctx);
      survivalProfileOf(spec);
      await ensureGeneratorForSpec(spec);
      const fresh = { ...spec };
      const expected = describeRingFaults(ringContext(fresh));
      expect(expected.length).toBeGreaterThan(0);
      expect(describeRingFaults(ctx)).toEqual(expected);
      expect(cold).toEqual([]);
      for (const { fault } of expected) {
        expect(verifyFaultSiteReachable(ctx, fault).reachable).toBe(true);
        const { pos } = fault.site;
        const danger = (ring: RingSpec) =>
          sectorDangerAt(ring, absS(pos), pos.u, createSectorDanger());
        expect(danger(spec)).toEqual(danger(fresh));
      }
    } finally {
      if (previous) worldGeneratorStore.set(id, previous);
      else worldGeneratorStore.delete(id);
    }
  });

  it('places every repair site where it can be reached, walking each route in generator terms', async () => {
    const cases: readonly { label: string; spec: RingSpec }[] = [
      {
        label: 'default first ring (amber-hollow small, failing)',
        spec: withCondition(ringSpecFromName('amber-hollow', presets.small).spec, 'failing'),
      },
      {
        label: 'great shadow-squares failing',
        spec: withCondition(ringSpecFromName('amber-hollow', presets.great).spec, 'failing'),
      },
      {
        label: 'orbital failing',
        spec: withCondition(ringSpecFromName('amber-hollow', presets.orbital).spec, 'failing'),
      },
      {
        label: 'bishop wrecked',
        spec: withCondition(ringSpecFromName('amber-hollow', presets.bishop).spec, 'wrecked'),
      },
      {
        label: 'tuned high-ocean failing',
        spec: withCondition(
          ringSpecFromName('amber-hollow', { ...presets.tuned, oceanFraction: 0.9 }).spec,
          'failing',
        ),
      },
      {
        label: 'closed O’Neill Option A failing',
        spec: withCondition(
          ringSpecFromName('island-repair', cylinderPresets.islandThree).spec,
          'failing',
        ),
      },
      {
        label: 'closed O’Neill Option B banded failing',
        spec: withCondition(
          ringSpecFromName('banded-repair', cylinderPresets.islandThreeBanded).spec,
          'failing',
        ),
      },
    ];

    for (const c of cases) {
      await ensureGeneratorForSpec(c.spec);
      const ctx = ringContext(c.spec);
      const faults = ringFaults(ctx);
      expect(faults.length, `${c.label} should have faults`).toBeGreaterThan(0);

      for (const fault of faults) {
        expect(isRingFault(fault), `${c.label} ${fault.id} contract`).toBe(true);
        // Closed cylinders never use rim-wall sites (they have end caps instead of rim walls).
        if (c.spec.ends === 'caps') {
          expect(fault.site.access, `${c.label} ${fault.id}`).not.toBe('rim');
        }
        const check = verifyFaultSiteReachable(ctx, fault);
        expect(
          check.reachable,
          `${c.label} fault ${fault.id} (${fault.kind}/${fault.site.access}): ${check.reason ?? 'unreachable'}`,
        ).toBe(true);
        expect(check.steps).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it('keeps shadow-plate indices and artificial light-segment spans strictly disjoint', () => {
    const sqCtx = ringContext(
      withCondition(ringSpecFromName('amber-hollow', presets.great).spec, 'wrecked'),
    );
    const plates = ringFaults(sqCtx).filter((f) => f.kind === 'shadow-plate');
    const plateSet = new Set(plates.map((f) => f.span.plateIndex));
    expect(plateSet.size).toBe(plates.length);

    const artCtx = ringContext(
      withCondition(
        ringSpecFromName('amber-hollow', { ...presets.small, light: 'artificial' }).spec,
        'wrecked',
      ),
    );
    const segs = ringFaults(artCtx).filter((f) => f.kind === 'light-segment');
    const claimed = new Set<number>();
    for (const f of segs) {
      const start = f.span.segmentIndex;
      expect(start).toBeDefined();
      if (start === undefined) continue;
      const width = Math.round(f.span.lengthNorm * 24);
      for (let k = 0; k < width; k++) {
        const seg = (start + k) % 24;
        expect(claimed.has(seg)).toBe(false);
        claimed.add(seg);
      }
    }
  });

  it('rejects unreachable tampered sites (under foundation, outside rim, solid cave rock, Option B window)', async () => {
    const spec = withCondition(ringSpecFromName('amber-hollow', presets.great).spec, 'failing');
    const ctx = ringContext(spec);
    const sample = ringFaults(ctx)[0];
    if (!sample) throw new Error('expected at least one fault');

    // Below indestructible foundation shell
    expect(
      verifyFaultSiteReachable(ctx, {
        ...sample,
        site: { ...sample.site, pos: { ...sample.site.pos, h: -50_000 } },
      }).reachable,
    ).toBe(false);

    // Outside ring width
    expect(
      verifyFaultSiteReachable(ctx, {
        ...sample,
        site: { ...sample.site, pos: { ...sample.site.pos, u: ctx.halfWidthM + 100 } },
      }).reachable,
    ).toBe(false);

    // Cave site moved far from any entrance into solid rock
    expect(
      verifyFaultSiteReachable(ctx, {
        ...sample,
        site: {
          pos: { ts0: 10, s: 0, u: 0, h: -100 },
          access: 'cave',
          radiusM: 20,
        },
      }).reachable,
    ).toBe(false);

    // Rim site on a closed O'Neill cylinder (no open rim walls)
    const cylSpec = withCondition(
      ringSpecFromName('banded-repair', cylinderPresets.islandThreeBanded).spec,
      'failing',
    );
    await ensureGeneratorForSpec(cylSpec);
    const cylCtx = ringContext(cylSpec);
    const cylFault = ringFaults(cylCtx)[0];
    if (!cylFault) throw new Error('expected at least one cylinder fault');
    expect(
      verifyFaultSiteReachable(cylCtx, {
        ...cylFault,
        site: { ...cylFault.site, access: 'rim' },
      }).reachable,
    ).toBe(false);

    // Site inside an Option B glass window strip (band 1 of 6 sits at sNorm = 0.25)
    const windowTs0 = Math.floor(cylCtx.tilesAround0 * 0.25);
    expect(
      verifyFaultSiteReachable(cylCtx, {
        ...cylFault,
        site: {
          pos: { ts0: windowTs0, s: 0, u: 0, h: 10 },
          access: 'surface',
          radiusM: 20,
        },
      }).reachable,
    ).toBe(false);
  });
});
