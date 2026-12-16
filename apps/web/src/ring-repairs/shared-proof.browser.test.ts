import {
  absS,
  floorMod,
  fromAbsS,
  type MainToRender,
  type MainToSim,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describeRingFaults, ringContext } from '@arcward/worldgen';
import { afterEach, describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import type { App } from '../app.ts';
import { attachRingRepairs } from './boot.ts';
import {
  createSharedProofClient,
  createSharedRepairAuthority,
  type SharedRepairAuthority,
  type SharedWorkAck,
  WATER_HOUSE_SHARED_AUDIT,
} from './shared-proof.ts';
import { WATER_HOUSE_DOOR_OFFSET_S, WATER_HOUSE_FAULT_ID } from './water-house.ts';

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

function sillWeirV2Spec(): RingSpec {
  return ringSpecFromName(
    'sill-weir',
    { ringClass: 'small' },
    { terrainVersion: 2, classAtmosphere: true },
  ).spec;
}

function doorwayPosFor(spec: RingSpec): RingPos {
  const detail = describeRingFaults(ringContext(spec)).find(
    (d) => d.fault.id === WATER_HOUSE_FAULT_ID,
  );
  if (!detail) throw new Error('missing ls-8');
  const p = detail.fault.site.pos;
  return fromAbsS(
    floorMod(absS(p) + WATER_HOUSE_DOOR_OFFSET_S + 2, spec.circumferenceM),
    spec.circumferenceM,
    p.u,
    p.h,
  );
}

function mountTwoClientProofPanel(
  authority: SharedRepairAuthority,
  spec: RingSpec,
  doorPos: RingPos,
) {
  const clientA = createSharedProofClient(authority, spec, 'client-a', 'default', doorPos);
  const clientB = createSharedProofClient(authority, spec, 'client-b', 'atmo-hifi', doorPos);
  const spectatorC = createSharedProofClient(authority, spec, 'spectator-c', 'atmo-hifi', doorPos);

  const root = document.createElement('section');
  root.dataset.role = 'water-house-shared-proof';

  let opSeq = 0;
  const makeScreen = (
    name: string,
    client: ReturnType<typeof createSharedProofClient>,
    allowWork: boolean,
  ) => {
    const box = document.createElement('div');
    box.dataset.client = name;
    const status = document.createElement('p');
    status.dataset.role = 'screen-status';
    const latency = document.createElement('p');
    latency.dataset.role = 'screen-latency';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = `Work (${name})`;
    btn.disabled = !allowWork;
    let lastAck: SharedWorkAck | null = null;
    const sync = () => {
      const s = client.snapshot();
      status.textContent = `${name}:${client.atmospherePref}:${s.stepsCompleted}/${s.workDone}:${s.waterHouseInletOpen ? 'open' : 'blocked'}:seq${s.seq}`;
      latency.textContent =
        client.lastAckLatencyMs !== null ? `${client.lastAckLatencyMs.toFixed(2)}ms` : 'idle';
    };
    btn.addEventListener('click', () => {
      opSeq++;
      lastAck = client.contributeNextStep(doorPos, `${name}-op-${opSeq}`);
      sync();
    });
    box.append(status, latency, btn);
    sync();
    return { box, btn, status, sync, getLastAck: () => lastAck };
  };

  const screenA = makeScreen('client-a', clientA, true);
  const screenB = makeScreen('client-b', clientB, true);
  const screenC = makeScreen('spectator-c', spectatorC, false);
  root.append(screenA.box, screenB.box, screenC.box);
  document.body.append(root);
  return { root, clientA, clientB, spectatorC, screenA, screenB, screenC };
}

describe('water-house shared-world proof browser suite (#6500)', () => {
  it('keeps /w/ shared routes and flags-off gated with zero DOM/network leakage', () => {
    const spec = sillWeirV2Spec();
    const renderSent: MainToRender[] = [];
    const simSent: MainToSim[] = [];
    const app = {
      flags: ['hero-landmarks', 'ring-repairs'],
      spec,
      address: { shared: true },
      render: { send: (m: MainToRender) => void renderSent.push(m) },
      sim: {
        send: (m: MainToSim) => void simSent.push(m),
        on: () => () => {},
      },
      readLiveView: () => ({ pos: doorwayPosFor(spec), look: [Math.PI, 0] }),
      readCurrentView: () => ({ pos: doorwayPosFor(spec), look: [Math.PI, 0], timeS: 0 }),
    } as unknown as App;

    const handle = attachRingRepairs(app, { storage: null });
    cleanups.push(() => handle.stop());
    expect(WATER_HOUSE_SHARED_AUDIT.verdict).toBe('NO-GO');
    expect(document.querySelector('.aw-water-house')).toBeNull();
    expect(renderSent.some((m) => m.type === 'setWaterHouseSite')).toBe(false);
    expect(simSent).toHaveLength(0);
  });

  it('proves simultaneous A+B DOM convergence, spectator read-only isolation, region boundary persistence, and reload agreement', async () => {
    const spec = sillWeirV2Spec();
    const doorPos = doorwayPosFor(spec);
    const authority = createSharedRepairAuthority(spec);
    authority.registerActor('client-a', 'contributor');
    authority.registerActor('client-b', 'contributor');
    authority.registerActor('spectator-c', 'spectator');

    const ui = mountTwoClientProofPanel(authority, spec, doorPos);
    cleanups.push(() => ui.root.remove());

    await userEvent.click(ui.screenA.btn);
    ui.screenB.sync();
    expect(ui.screenA.status.textContent).toBe('client-a:default:1/4:blocked:seq1');
    // Stale client B reloads cleanly from authority, completes steps 2..3, A completes step 4.
    ui.clientB.reload();
    await userEvent.click(ui.screenB.btn);
    await userEvent.click(ui.screenB.btn);
    ui.clientA.reload();
    await userEvent.click(ui.screenA.btn);

    ui.clientB.reload();
    ui.spectatorC.reload();
    ui.screenA.sync();
    ui.screenB.sync();
    ui.screenC.sync();

    expect(ui.screenA.status.textContent).toBe('client-a:default:4/15:open:seq4');
    expect(ui.screenB.status.textContent).toBe('client-b:atmo-hifi:4/15:open:seq4');
    expect(ui.screenC.status.textContent).toBe('spectator-c:atmo-hifi:4/15:open:seq4');
    expect(ui.screenC.btn.disabled).toBe(true);
    expect(ui.clientA.lastAckLatencyMs ?? 999).toBeLessThan(50);

    // Region boundary traversal preserves shared open state and ringKey isolation stays clean.
    const nextReg = ui.clientB.moveToRegionOffset(2_200);
    expect(nextReg).not.toEqual(ui.clientA.regionCoord);
    ui.screenB.sync();
    expect(ui.screenB.status.textContent).toContain(':open:seq4');
    expect(authority.readSnapshot(ringKey(spec)).completed).toBe(true);
  });
});
