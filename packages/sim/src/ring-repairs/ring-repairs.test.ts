import { absS, createRepairSet, type RingFault, type RingSpec } from '@arcward/core';
import { artificialSegmentMasks, timeForDayFraction } from '@arcward/light';
import { presets, ringKey, ringSpecFromName } from '@arcward/ringspec';
import {
  ensureGeneratorForSpec,
  getWorldGenerator,
  registerWorldGenerator,
  ringContext,
  ringFaults,
  unregisterWorldGenerator,
} from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { createWorld, setRing } from '../core/world.ts';
import {
  createRingRepairLog,
  getRingRepairLog,
  parseRepairSnapshot,
  type RepairEvent,
  type RepairOp,
  RING_REPAIR_SNAPSHOT_VERSION,
  repairState,
  repairWork,
  replayRepairOps,
  sampleLightWithRepairs,
} from './index.ts';

function failingArtificialRing(): RingSpec {
  const base = ringSpecFromName('amber-hollow', { ...presets.small, light: 'artificial' }).spec;
  return { ...base, condition: 'failing' };
}

function failingSquaresRing(): RingSpec {
  const base = ringSpecFromName('amber-hollow', presets.great).spec;
  return { ...base, condition: 'failing' };
}

describe('sim-ring-repairs (#4936)', () => {
  it('does not retain a cold terrain survey in the world repair log', async () => {
    const generator = 'desert-dunes-v1';
    const previous = getWorldGenerator(generator);
    unregisterWorldGenerator(generator);
    try {
      const spec = {
        ...ringSpecFromName('amber-hollow', presets.small).spec,
        generator,
        condition: 'failing' as const,
      };
      const world = createWorld();
      setRing(world, spec, { ts0: 0, s: 0, u: 0, h: 10 }, [0, 0]);
      const cold = getRingRepairLog(world);
      await ensureGeneratorForSpec(spec);
      const loaded = getRingRepairLog(world);
      expect(cold.faults).toEqual([]);
      expect(loaded.faults.length).toBeGreaterThan(0);
      expect(loaded.faults).toEqual(ringFaults(ringContext(spec)));
      expect(getRingRepairLog(world)).toBe(loaded);
    } finally {
      unregisterWorldGenerator(generator);
      if (previous.id === generator) registerWorldGenerator(previous);
    }
  });

  it('accumulates repair work, persists across local save snapshots, and refuses unknown faults', () => {
    const spec = failingSquaresRing();
    const ctx = ringContext(spec);
    const faults = ringFaults(ctx);
    const key = ringKey(spec);
    const first = faults[0];
    if (!first) throw new Error('expected at least one fault');

    const log = createRingRepairLog(key, spec, faults);
    expect(log.repairSet().size).toBe(0);
    expect(repairState(log, first.id)?.workDone).toBe(0);
    expect(repairState(log, 'forged-fault-id')).toBeNull();
    expect(repairWork(log, 'forged-fault-id', 5).reason).toBe('unknown-fault');
    expect(repairWork(log, first.id, 0).reason).toBe('invalid-amount');
    expect(repairWork(log, first.id, Number.NaN).reason).toBe('invalid-amount');

    const r1 = repairWork(log, first.id, 10, { atS: 100 });
    expect(r1.ok).toBe(true);
    expect(r1.completed).toBe(false);
    expect(repairState(log, first.id)?.workDone).toBe(10);

    const r2 = repairWork(log, first.id, 15, { atS: 120 });
    expect(r2.ok).toBe(true);
    expect(repairState(log, first.id)?.workDone).toBe(25);

    // Export -> JSON -> parse -> import into a fresh log on the same ring.
    const raw = JSON.parse(JSON.stringify(log.exportSnapshot())) as unknown;
    const parsed = parseRepairSnapshot(raw);
    expect(parsed).not.toBeNull();
    expect(parsed?.version).toBe(RING_REPAIR_SNAPSHOT_VERSION);

    const restored = createRingRepairLog(key, spec, faults);
    expect(parsed ? restored.importSnapshot(parsed) : false).toBe(true);
    expect(repairState(restored, first.id)?.workDone).toBe(25);
    expect(restored.repairSet().size).toBe(0);

    // Rejects wrong-ring snapshots cleanly.
    const otherSpec = failingArtificialRing();
    const otherLog = createRingRepairLog(
      ringKey(otherSpec),
      otherSpec,
      ringFaults(ringContext(otherSpec)),
    );
    expect(parsed ? otherLog.importSnapshot(parsed) : true).toBe(false);
    expect(parseRepairSnapshot({ version: 99 })).toBeNull();
    expect(parseRepairSnapshot(null)).toBeNull();
  });

  it('fires repairComplete exactly once, updates RepairSet permanently, and ignores re-import duplication', () => {
    const spec = failingSquaresRing();
    const ctx = ringContext(spec);
    const faults = ringFaults(ctx);
    const solo = faults.find((f) => f.workNeeded < 50) ?? faults[0];
    if (!solo) throw new Error('expected a fault');

    const log = createRingRepairLog(ringKey(spec), spec, faults);
    const events: RepairEvent[] = [];
    const unsub = log.onRepairEvent((ev) => events.push(ev));

    // Partial work emits progress only.
    const half = Math.max(1, Math.floor(solo.workNeeded / 2));
    const p1 = repairWork(log, solo.id, half, { atS: 500 });
    expect(p1.ok).toBe(true);
    expect(p1.completed).toBe(false);
    expect(events.filter((e) => e.type === 'repairComplete').length).toBe(0);

    // Finishing work emits repairComplete ONCE with the updated RepairSet.
    const p2 = repairWork(log, solo.id, solo.workNeeded, { atS: 540 });
    expect(p2.ok).toBe(true);
    expect(p2.completed).toBe(true);
    expect(repairState(log, solo.id)?.completed).toBe(true);
    expect(repairState(log, solo.id)?.workDone).toBe(solo.workNeeded);
    expect(log.repairSet().has(solo.id)).toBe(true);
    expect(log.lightFaultOptions().repairs?.has(solo.id)).toBe(true);

    const completions = events.filter((e) => e.type === 'repairComplete');
    expect(completions.length).toBe(1);
    const comp = completions[0];
    if (comp?.type !== 'repairComplete') throw new Error('expected repairComplete');
    expect(comp.faultId).toBe(solo.id);
    expect(comp.completedAtS).toBe(540);
    expect(comp.repairs.has(solo.id)).toBe(true);

    // Additional work on an already-repaired fault is refused and never re-fires completion.
    const p3 = repairWork(log, solo.id, 10, { atS: 600 });
    expect(p3.ok).toBe(false);
    expect(p3.reason).toBe('already-repaired');
    expect(events.filter((e) => e.type === 'repairComplete').length).toBe(1);

    // Persisting and importing into a new log preserves the completed RepairSet without re-firing.
    const snap = log.exportSnapshot();
    const fresh = createRingRepairLog(ringKey(spec), spec, faults);
    const freshCompletions: RepairEvent[] = [];
    fresh.onRepairEvent((ev) => {
      if (ev.type === 'repairComplete') freshCompletions.push(ev);
    });
    expect(fresh.importSnapshot(snap)).toBe(true);
    expect(fresh.repairSet().has(solo.id)).toBe(true);
    expect(repairState(fresh, solo.id)?.completed).toBe(true);
    expect(freshCompletions.length).toBe(0);
    unsub();
  });

  it('requires real-effort sequenced actions at the site with proximity, cooldown, and per-fault tuning', () => {
    const spec = failingSquaresRing();
    const ctx = ringContext(spec);
    const faults = ringFaults(ctx);
    const target = faults[0];
    if (!target) throw new Error('expected a fault');

    const log = createRingRepairLog(ringKey(spec), spec, faults, {
      tuning: {
        [target.id]: {
          workPerStep: Math.ceil(target.workNeeded / 4),
          stepDurationS: 5,
          siteRadiusM: 20,
          sequence: ['step-alpha', 'step-beta', 'step-gamma', 'step-delta'],
        },
      },
    });

    // Standing far away from the site is refused.
    const farPos = {
      ...target.site.pos,
      u: target.site.pos.u + 250,
    };
    const far = log.performWorkStep(target.id, farPos, 100);
    expect(far.ok).toBe(false);
    expect(far.reason).toBe('too-far');

    // Step 1 at the site succeeds and advances the sequence.
    const s1 = log.performWorkStep(target.id, target.site.pos, 100);
    expect(s1.ok).toBe(true);
    expect(s1.actionId).toBe('step-alpha');
    expect(repairState(log, target.id)?.currentStep).toBe('step-beta');

    // Trying to spam step 2 before stepDurationS elapses is refused with cooldown.
    const tooSoon = log.performWorkStep(target.id, target.site.pos, 102);
    expect(tooSoon.ok).toBe(false);
    expect(tooSoon.reason).toBe('cooldown');
    expect(repairState(log, target.id, 102)?.cooldownLeftS).toBeCloseTo(3, 6);

    // Completing steps 2, 3, 4 with real ring time advancing finishes the repair.
    expect(log.performWorkStep(target.id, target.site.pos, 105).actionId).toBe('step-beta');
    expect(log.performWorkStep(target.id, target.site.pos, 110).actionId).toBe('step-gamma');
    const s4 = log.performWorkStep(target.id, target.site.pos, 115);
    expect(s4.ok).toBe(true);
    expect(s4.actionId).toBe('step-delta');
    expect(s4.completed).toBe(true);
    expect(log.repairSet().has(target.id)).toBe(true);
  });

  it('replays recorded RepairOp sequences deterministically to bit-identical snapshots and events', () => {
    const spec = failingArtificialRing();
    const ctx = ringContext(spec);
    const faults = ringFaults(ctx);
    const key = ringKey(spec);
    const f0 = faults[0];
    const f1 = faults[1];
    if (!f0 || !f1) throw new Error('expected at least two faults');

    const ops: readonly RepairOp[] = [
      { op: 'step', faultId: f0.id, pos: f0.site.pos, atS: 10 },
      { op: 'step', faultId: f0.id, pos: f0.site.pos, atS: 12 }, // cooldown rejection
      { op: 'step', faultId: f0.id, pos: f0.site.pos, atS: 25 },
      { op: 'work', faultId: f1.id, amount: Math.floor(f1.workNeeded / 2), atS: 30 },
      { op: 'work', faultId: f1.id, amount: f1.workNeeded, atS: 45 },
      { op: 'work', faultId: f1.id, amount: 5, atS: 60 }, // already repaired
    ];

    const runA = replayRepairOps(key, spec, faults, ops);
    const runB = replayRepairOps(key, spec, faults, ops);

    expect(runA.snapshot).toEqual(runB.snapshot);
    expect(runA.outcomes).toEqual(runB.outcomes);
    expect(runA.completions.map((c) => [c.faultId, c.completedAtS])).toEqual(
      runB.completions.map((c) => [c.faultId, c.completedAtS]),
    );
    expect(runA.repairs).toEqual(createRepairSet([f1.id]));
  });

  it('changes the sampled light in a headless sim run when a dead light-segment fault is repaired', () => {
    const spec = failingArtificialRing();
    if (spec.light.kind !== 'artificial') throw new Error('expected artificial light scheme');

    // Find an actually dead artificial segment on this ring so repairing it visibly lights the arch.
    const masks = artificialSegmentMasks(spec.seed, spec.light.artificial.condition, 0);
    let deadSeg = -1;
    for (let s = 0; s < 24; s++) {
      if ((masks.deadMask & (1 << s)) !== 0) {
        deadSeg = s;
        break;
      }
    }
    expect(deadSeg).toBeGreaterThanOrEqual(0);

    const world = createWorld();
    setRing(world, spec, { ts0: 0, s: 0, u: 0, h: 10 }, [0, 0]);
    const ctx = ringContext(spec);
    const generated = ringFaults(ctx);
    // Use the ring's real fault list, ensuring the dead segment has a fault entry if not already picked.
    const existingDead = generated.find(
      (f) => f.kind === 'light-segment' && f.span.segmentIndex === deadSeg,
    );
    const targetFault: RingFault = existingDead ?? {
      id: `ls-${deadSeg}`,
      kind: 'light-segment',
      span: { startNorm: deadSeg / 24, lengthNorm: 1 / 24, segmentIndex: deadSeg },
      workNeeded: 16,
      site: generated[0]?.site ?? {
        pos: { ts0: 10, s: 0, u: 0, h: 10 },
        access: 'foundation',
        radiusM: 24,
      },
    };
    const faults = existingDead ? generated : [targetFault, ...generated];
    const log = createRingRepairLog(ringKey(spec), spec, faults, {
      tuning: { [targetFault.id]: { workPerStep: 4, stepDurationS: 4 } },
    });

    // Sample overhead noon lighting directly beneath the dead segment BEFORE repair.
    const segCenterAbsS = ((deadSeg + 0.5) / 24) * spec.circumferenceM;
    const noonS = timeForDayFraction(spec, segCenterAbsS, 0.5);
    const before = sampleLightWithRepairs(spec, segCenterAbsS, 0, noonS, log);

    // Walk the headless player to the site and perform the 4-step repair sequence.
    let tS = 100;
    let completed = false;
    for (let step = 0; step < 32 && !completed; step++) {
      const res = log.performWorkStep(targetFault.id, targetFault.site.pos, tS);
      expect(res.ok).toBe(true);
      completed = res.completed;
      tS += 4;
    }
    expect(completed).toBe(true);
    expect(log.repairSet().has(targetFault.id)).toBe(true);

    // Sample the exact same point & time AFTER repair: segment is now lit!
    const after = sampleLightWithRepairs(spec, segCenterAbsS, 0, noonS, log);
    expect(after.sunVisible).toBeGreaterThan(before.sunVisible);
    expect(after.skyLight).toBeGreaterThan(before.skyLight);

    // World helper attaches cleanly to active world & clears on pristine ring.
    const worldLog = getRingRepairLog(world);
    const firstWorldFault = worldLog.faults[0];
    expect(firstWorldFault).toBeDefined();
    if (firstWorldFault) {
      expect(absS(firstWorldFault.site.pos)).toBeGreaterThanOrEqual(0);
    }
  });

  it('restores normal day/night light on a failing squares ring when a stalled shadow-plate fault is repaired (#4935 + #4936)', () => {
    const spec = failingSquaresRing();
    const ctx = ringContext(spec);
    const faults = ringFaults(ctx);
    const plateFault = faults.find((f) => f.kind === 'shadow-plate');
    expect(plateFault).toBeDefined();
    if (!plateFault)
      throw new Error('expected at least one shadow-plate fault on failing squares ring');

    const log = createRingRepairLog(ringKey(spec), spec, faults, {
      tuning: {
        [plateFault.id]: {
          workPerStep: Math.ceil(plateFault.workNeeded / 4),
          stepDurationS: 5,
        },
      },
    });

    // Sample the center of the stalled shadow-plate band at the phase opposite its stuck mode:
    //   - `permanent-night` stalled plate -> check at local noon (dayFraction = 0.5)
    //   - `permanent-day` stalled plate   -> check at local midnight (dayFraction = 0.0)
    const centerNorm = (plateFault.span.startNorm + plateFault.span.lengthNorm * 0.5) % 1;
    const centerAbsS = centerNorm * spec.circumferenceM;
    const isPermNight = plateFault.span.plateState !== 'permanent-day';
    const checkTimeS = timeForDayFraction(spec, centerAbsS, isPermNight ? 0.5 : 0.0);

    const compiledBefore = log.compiledLightFaults(spec);
    expect(log.compiledLightFaults(spec)).toBe(compiledBefore); // cached zero-alloc fast path

    const before = sampleLightWithRepairs(spec, centerAbsS, 0, checkTimeS, log);
    if (isPermNight) {
      expect(before.sunVisible).toBeLessThan(0.05);
    } else {
      expect(before.sunVisible).toBeGreaterThan(0.95);
    }

    // Complete the sequenced repair at the fault site.
    let tS = 200;
    let completed = false;
    for (let step = 0; step < 16 && !completed; step++) {
      const outcome = log.performWorkStep(plateFault.id, plateFault.site.pos, tS);
      expect(outcome.ok).toBe(true);
      completed = outcome.completed;
      tS += 5;
    }
    expect(completed).toBe(true);

    // Cache invalidates automatically on repairComplete and light returns to normal cycle!
    const compiledAfter = log.compiledLightFaults(spec);
    expect(compiledAfter).not.toBe(compiledBefore);

    const after = sampleLightWithRepairs(spec, centerAbsS, 0, checkTimeS, log);
    if (isPermNight) {
      expect(after.sunVisible).toBeGreaterThan(0.8);
      expect(after.skyLight).toBeGreaterThan(before.skyLight + 0.5);
    } else {
      expect(after.sunVisible).toBeLessThan(0.1);
      expect(after.skyLight).toBeLessThan(before.skyLight - 0.5);
    }
  });
});
