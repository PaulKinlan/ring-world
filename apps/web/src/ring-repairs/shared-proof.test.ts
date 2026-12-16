import { absS, floorMod, fromAbsS, type RingPos, type RingSpec } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describeRingFaults, ringContext } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import {
  createSharedProofClient,
  createSharedRepairAuthority,
  probeLegacyRepairSpecMismatch,
  WATER_HOUSE_SHARED_AUDIT,
} from './shared-proof.ts';
import {
  isWaterHouseEligibleEnv,
  WATER_HOUSE_DOOR_OFFSET_S,
  WATER_HOUSE_FAULT_ID,
} from './water-house.ts';

function sillWeirV2Spec(): RingSpec {
  return ringSpecFromName(
    'sill-weir',
    { ringClass: 'small' },
    { terrainVersion: 2, classAtmosphere: true },
  ).spec;
}

function amberHollowV2Spec(): RingSpec {
  return ringSpecFromName(
    'amber-hollow',
    { ringClass: 'small' },
    { terrainVersion: 2, classAtmosphere: true },
  ).spec;
}

function doorwayPosFor(spec: RingSpec): { readonly sitePos: RingPos; readonly doorPos: RingPos } {
  const detail = describeRingFaults(ringContext(spec)).find(
    (d) => d.fault.id === WATER_HOUSE_FAULT_ID,
  );
  if (!detail) throw new Error('missing ls-8');
  const sitePos = detail.fault.site.pos;
  const circ = spec.circumferenceM;
  const doorPos = fromAbsS(
    floorMod(absS(sitePos) + WATER_HOUSE_DOOR_OFFSET_S + 2, circ),
    circ,
    sitePos.u,
    sitePos.h,
  );
  return { sitePos, doorPos };
}

describe('water-house shared-world authority & two-client proof (#6500)', () => {
  it('publishes an explicit NO-GO verdict for /w/, preserves strict /w/ gating, and links prerequisite issues', () => {
    expect(WATER_HOUSE_SHARED_AUDIT.verdict).toBe('NO-GO');
    expect(WATER_HOUSE_SHARED_AUDIT.gatedOnSharedPaths).toBe(true);
    expect(WATER_HOUSE_SHARED_AUDIT.prerequisiteIssues).toEqual(['#6766', '#6767', '#6768']);
    expect(WATER_HOUSE_SHARED_AUDIT.gaps.length).toBeGreaterThanOrEqual(5);

    // /w/ remains strictly gated and bare / / flags off stay ineligible.
    expect(
      isWaterHouseEligibleEnv({
        flags: ['hero-landmarks', 'ring-repairs'],
        shared: true,
        pathname: '/w/sill-weir',
      }),
    ).toBe(false);
    expect(
      isWaterHouseEligibleEnv({
        flags: [],
        shared: false,
        pathname: '/',
      }),
    ).toBe(false);
  });

  it('proves collector resolveRingFaultCatalog drops V2 terrainVersion & classAtmosphere without x-arcward-ring-spec', () => {
    const check = probeLegacyRepairSpecMismatch();
    expect(check.canonicalV2Key).toBe('1-dev:d1257431e23b586d:31e89f3b6ec5d7af');
    expect(check.legacyResolvedKey).not.toBe(check.canonicalV2Key);
    expect(check.mismatch).toBe(true);
    expect(check.specHeaderPresent).toBe(true);
    expect(check.headerNameUsed).toBe(true);
  });

  it('verifies A+B simultaneous race, duplicate clientOpId retry, offline reconnect, reload, spectator/unauth, region boundary, atmosphere parity, and cross-ring isolation', () => {
    const spec = sillWeirV2Spec();
    const otherSpec = amberHollowV2Spec();
    const { sitePos, doorPos } = doorwayPosFor(spec);
    const farPos = fromAbsS(
      floorMod(absS(sitePos) + 2_500, spec.circumferenceM),
      spec.circumferenceM,
      sitePos.u,
      sitePos.h,
    );

    const authority = createSharedRepairAuthority(spec);
    expect(authority.isEligibleOnSharedRoute()).toBe(false);
    authority.registerActor('client-a', 'contributor');
    authority.registerActor('client-b', 'contributor');
    authority.registerActor('spectator-c', 'spectator');

    const clientA = createSharedProofClient(authority, spec, 'client-a', 'default', doorPos);
    const clientB = createSharedProofClient(authority, spec, 'client-b', 'atmo-hifi', doorPos);
    const spectatorC = createSharedProofClient(
      authority,
      spec,
      'spectator-c',
      'atmo-hifi',
      doorPos,
    );
    const visitorD = createSharedProofClient(authority, spec, 'visitor-d', 'default', doorPos);

    // 1. Unauthorized visitor & read-only spectator refused cleanly (403).
    expect(visitorD.contributeNextStep(doorPos, 'v-1', 0)).toMatchObject({
      ok: false,
      status: 403,
      code: 'forbidden_visitor',
    });
    expect(spectatorC.contributeNextStep(doorPos, 's-1', 0)).toMatchObject({
      ok: false,
      status: 403,
      code: 'read_only_spectator',
    });

    // 2. Inside stone walls & far away refused cleanly (422).
    expect(clientA.contributeNextStep(sitePos, 'a-wall', 0)).toMatchObject({
      ok: false,
      status: 422,
      code: 'too_far_or_inside_walls',
    });
    expect(clientA.contributeNextStep(farPos, 'a-far', 0)).toMatchObject({
      ok: false,
      status: 422,
      code: 'too_far_or_inside_walls',
    });

    // 3. Step 0 by A, duplicate retry of op-a0 (offline reconnect simulation) -> idempotent ack.
    const a0 = clientA.contributeNextStep(doorPos, 'op-a0');
    expect(a0).toMatchObject({
      ok: true,
      deduplicated: false,
      workDone: 4,
      stepsCompleted: 1,
      completed: false,
      seq: 1,
    });
    const a0Dup = clientA.contributeNextStep(doorPos, 'op-a0', 0);
    expect(a0Dup).toMatchObject({
      ok: true,
      deduplicated: true,
      workDone: 4,
      stepsCompleted: 1,
      seq: 1,
    });

    // 4. Stale Client B submits step 0 without refreshing -> rejected (422 invalid_step), reloads -> contributes step 1 & step 2 cleanly.
    expect(clientB.contributeNextStep(doorPos, 'op-b-stale', 0)).toMatchObject({
      ok: false,
      status: 422,
      code: 'invalid_step',
    });
    clientB.reload();
    expect(clientB.snapshot().stepsCompleted).toBe(1);
    expect(clientB.contributeNextStep(doorPos, 'op-b1')).toMatchObject({
      ok: true,
      workDone: 8,
      stepsCompleted: 2,
      completed: false,
      seq: 2,
    });
    expect(clientB.contributeNextStep(doorPos, 'op-b2')).toMatchObject({
      ok: true,
      workDone: 12,
      stepsCompleted: 3,
      completed: false,
      seq: 3,
    });

    // 5. Simultaneous completion race between A and B on step 3 -> strictly ONE logical repair!
    clientA.reload();
    const raceA = clientA.contributeNextStep(doorPos, 'op-a3');
    const raceB = clientB.contributeNextStep(doorPos, 'op-b3');
    expect(raceA).toMatchObject({
      ok: true,
      workDone: 15,
      stepsCompleted: 4,
      completed: true,
      justCompleted: true,
      seq: 4,
    });
    expect(raceB).toMatchObject({
      ok: false,
      status: 409,
      code: 'already_repaired',
      completed: true,
      seq: 4,
    });
    expect(clientA.lastAckLatencyMs).not.toBeNull();
    expect(clientA.lastAckLatencyMs ?? 999).toBeLessThan(50);

    // 6. Spectator C and reloaded clients A & B agree on durable repaired state across region boundaries & atmosphere prefs.
    spectatorC.reload();
    const reloadedA = createSharedProofClient(authority, spec, 'client-a', 'default', doorPos);
    const reloadedB = createSharedProofClient(authority, spec, 'client-b', 'atmo-hifi', doorPos);
    expect(spectatorC.snapshot()).toMatchObject({
      completed: true,
      waterHouseInletOpen: true,
      skySegmentIndex: 8,
      seq: 4,
    });
    expect(reloadedA.snapshot()).toEqual(reloadedB.snapshot());

    const startRegion = reloadedB.regionCoord;
    const crossedRegion = reloadedB.moveToRegionOffset(2_100);
    expect(crossedRegion.rs).not.toBe(startRegion.rs);
    expect(reloadedB.snapshot().completed).toBe(true);
    expect(reloadedB.snapshot().waterHouseInletOpen).toBe(true);

    // 7. Zero cross-ring leakage onto a different ring.
    expect(authority.readSnapshot(ringKey(otherSpec)).completed).toBe(false);
    expect(authority.readSnapshot(ringKey(otherSpec)).workDone).toBe(0);
  });
});
