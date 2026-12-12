// Step 1 TDD tests for `?flags=ring-repairs` (`web-ring-repairs`, #4938, design 55):
// pristine rings show zero faults/pages/prompts; weathered & failing rings track repairs,
// persistence, waypoints, sky light restoration, and the overhead arch camera nudge.
import type { Condition, RingPos, RingSpec } from '@arcward/core';
import { presets, ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  computeOverheadArchLook,
  createRingRepairsController,
  formatDistanceM,
  formatFaultTitle,
  formatStepActionLabel,
  type RingRepairStorage,
  repairReasonText,
  repairSegmentIndices,
  storageKeyFor,
} from './model.ts';

function memoryStorage(): RingRepairStorage & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function makeSpec(
  condition: Condition,
  lightKind: 'artificial' | 'squares' | 'orbital' = 'artificial',
): RingSpec {
  const presetKey =
    lightKind === 'orbital' ? 'orbital' : lightKind === 'squares' ? 'great' : 'small';
  const base = ringSpecFromName('amber-hollow', { ...presets[presetKey], light: lightKind }).spec;
  return { ...base, condition };
}

function posNear(pos: RingPos, ds: number, du = 0, dh = 0, circumferenceM?: number): RingPos {
  if (!circumferenceM || circumferenceM <= 0) {
    return { ts0: pos.ts0, s: pos.s + ds, u: pos.u + du, h: pos.h + dh };
  }
  const abs = (((pos.ts0 * 64 + pos.s + ds) % circumferenceM) + circumferenceM) % circumferenceM;
  const ts0 = Math.floor(abs / 64);
  return { ts0, s: abs - ts0 * 64, u: pos.u + du, h: pos.h + dh };
}

describe('ring-repairs model (#4938)', () => {
  it('shows no faults, no prompt, and writes nothing on a pristine ring', () => {
    const storage = memoryStorage();
    const spec = makeSpec('pristine', 'artificial');
    const ctrl = createRingRepairsController(spec, { storage });
    const snap = ctrl.snapshot({ ts0: 10, s: 0, u: 0, h: 0 }, 0);

    expect(ctrl.hasFaults).toBe(false);
    expect(snap.isPristine).toBe(true);
    expect(snap.hasFaults).toBe(false);
    expect(snap.totalCount).toBe(0);
    expect(snap.repairedCount).toBe(0);
    expect(snap.rows).toEqual([]);
    expect(snap.sitePrompt).toBeNull();
    expect(ctrl.artificialMask()).toBe(0);
    expect(storage.map.size).toBe(0);

    ctrl.updateView({ ts0: 20, s: 5, u: 0, h: 0 }, 12);
    expect(ctrl.snapshot().sitePrompt).toBeNull();
    expect(storage.map.size).toBe(0);
  });

  it('exposes deterministic fault rows with access notes, scale, waypoints, and wrap-safe distances', () => {
    const spec = makeSpec('failing', 'artificial');
    const storage = memoryStorage();
    const ctrl = createRingRepairsController(spec, { storage });
    const snap = ctrl.snapshot({ ts0: 0, s: 0, u: 0, h: 0 }, 0);

    expect(snap.hasFaults).toBe(true);
    expect(snap.isPristine).toBe(false);
    expect(snap.totalCount).toBeGreaterThanOrEqual(4);
    expect(snap.repairedCount).toBe(0);
    for (const row of snap.rows) {
      expect(row.title.length).toBeGreaterThan(0);
      expect(
        row.scaleLabel === 'Solo' || row.scaleLabel === 'Party' || row.scaleLabel === 'Community',
      ).toBe(true);
      expect(row.accessNote.length).toBeGreaterThan(0);
      expect(row.workDone).toBe(0);
      expect(row.workNeeded).toBeGreaterThan(0);
      expect(row.completed).toBe(false);
      expect(Number.isFinite(row.distanceM)).toBe(true);
    }
    expect(formatDistanceM(42)).toBe('42 m');
    expect(formatDistanceM(2_400)).toBe('2.4 km');
    expect(formatStepActionLabel('isolate-bus')).toBe('Isolate bus');
  });

  it('shows a site work prompt only inside siteRadiusM and respects seam wrap + step cooldown', () => {
    const spec = makeSpec('weathered', 'artificial');
    const storage = memoryStorage();
    const ctrl = createRingRepairsController(spec, { storage });
    const firstFault = ctrl.details[0]?.fault;
    expect(firstFault).toBeDefined();
    if (!firstFault) return;

    // Outside radius -> no work prompt.
    const farPos = posNear(
      firstFault.site.pos,
      (firstFault.site.radiusM ?? 24) + 80,
      0,
      0,
      spec.circumferenceM,
    );
    ctrl.updateView(farPos, 0);
    expect(ctrl.snapshot().sitePrompt).toBeNull();
    const rejectedFar = ctrl.performWorkStep(firstFault.id, farPos, 0);
    expect(rejectedFar.ok).toBe(false);
    expect(rejectedFar.reason).toBe('too-far');

    // Inside radius -> active prompt + step progresses + cooldown enforced.
    const nearPos = posNear(firstFault.site.pos, -2, 1, 0, spec.circumferenceM);
    ctrl.updateView(nearPos, 10);
    const activePrompt = ctrl.snapshot().sitePrompt;
    expect(activePrompt).not.toBeNull();
    expect(activePrompt?.faultId).toBe(firstFault.id);
    expect(activePrompt?.cooldownLeftS).toBe(0);

    const step1 = ctrl.performWorkStep(firstFault.id, nearPos, 10);
    expect(step1.ok).toBe(true);
    expect(step1.workDone).toBeGreaterThan(0);

    const cooldownSnap = ctrl.snapshot(nearPos, 11);
    expect(cooldownSnap.sitePrompt?.cooldownLeftS).toBeGreaterThan(0);
    const rejectedCool = ctrl.performWorkStep(firstFault.id, nearPos, 11);
    expect(rejectedCool.ok).toBe(false);
    expect(rejectedCool.reason).toBe('cooldown');

    const title = formatFaultTitle(firstFault);
    expect(title.length).toBeGreaterThan(0);
    expect(repairReasonText('too-far')).toMatch(/site/i);
  });

  it('emits completion event, artificial segment mask, light improvement, persistence, and overhead arch look', () => {
    const spec = makeSpec('failing', 'artificial');
    const storage = memoryStorage();
    const ctrl = createRingRepairsController(spec, { storage });
    const lightSegDetail = ctrl.details.find((d) => d.fault.kind === 'light-segment');
    expect(lightSegDetail).toBeDefined();
    if (!lightSegDetail) return;

    const fault = lightSegDetail.fault;
    const sitePos = fault.site.pos;
    const beforeLight = ctrl.sampleLightAtFault(fault.id, 1_000);
    const events: string[] = [];
    let completedMask = 0;
    let completedSegs: readonly number[] = [];
    let completedLookTarget: readonly [number, number] | null = null;
    ctrl.onComplete((ev) => {
      events.push(ev.fault.id);
      completedMask = ev.artificialMask;
      completedSegs = ev.segmentIndices;
      completedLookTarget = computeOverheadArchLook(spec, sitePos, [0, 0], ev.fault);
    });

    ctrl.updateView(sitePos, 0);
    let t = 0;
    let guard = 0;
    while (!ctrl.snapshot().rows.find((r) => r.fault.id === fault.id)?.completed && guard < 200) {
      const outcome = ctrl.performWorkStep(fault.id, sitePos, t);
      expect(outcome.ok).toBe(true);
      const state = ctrl.snapshot().rows.find((r) => r.fault.id === fault.id);
      t += (state?.stepDurationS ?? 8) + 0.1;
      guard++;
    }

    expect(events).toEqual([fault.id]);
    const expectedSegs = repairSegmentIndices(fault);
    expect(completedSegs).toEqual(expectedSegs);
    for (const seg of expectedSegs) {
      expect((completedMask & (1 << seg)) !== 0).toBe(true);
    }
    expect(completedLookTarget).not.toBeNull();
    if (completedLookTarget) {
      expect(Number.isFinite(completedLookTarget[0])).toBe(true);
      expect(Number.isFinite(completedLookTarget[1])).toBe(true);
      // Camera look nudges clearly skyward toward the overhead arch / axial spine.
      expect(completedLookTarget[1]).toBeGreaterThan(0.55);
      expect(completedLookTarget[1]).toBeLessThan(Math.PI / 2);
    }

    // Light evaluation recovers sky/sun visibility once repaired (when scheme sample lies on dead arc).
    const afterLight = ctrl.sampleLightAtFault(fault.id, 1_000);
    expect(afterLight.skyLight).toBeGreaterThanOrEqual(beforeLight.skyLight);

    // Restores persisted repair state on reload under the exact registered key.
    const key = storageKeyFor(ringKey(spec));
    expect(storage.map.has(key)).toBe(true);
    const reloaded = createRingRepairsController(spec, { storage });
    const row = reloaded.snapshot(sitePos, t).rows.find((r) => r.fault.id === fault.id);
    expect(row?.completed).toBe(true);
    expect(reloaded.artificialMask()).toBe(completedMask);
  });

  it('recovers cleanly from corrupt or prototype-polluted saved snapshots', () => {
    const spec = makeSpec('weathered', 'squares');
    const storage = memoryStorage();
    const key = storageKeyFor(ringKey(spec));
    storage.setItem(
      key,
      '{"version":1,"ringKey":"other","repaired":[],"entries":[],"__proto__":{"polluted":true}}',
    );

    const ctrl = createRingRepairsController(spec, { storage });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(ctrl.snapshot({ ts0: 0, s: 0, u: 0, h: 0 }, 0).repairedCount).toBe(0);
  });
});
