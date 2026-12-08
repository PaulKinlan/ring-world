// STAND-IN for startSimWorker in @arcward/sim (task sim-core, #26) until it merges. Speaks
// the real protocol: a 30 Hz tick that turns the input snapshot into a simple fly camera,
// writes the view snapshot every tick and posts `view` twice a second.
import {
  emptyInputState,
  emptyViewState,
  INPUT_SNAPSHOT_BYTES,
  type MainToSim,
  normalisePos,
  type RingPos,
  type RingSpec,
  readInput,
  type SimToMain,
  VIEW_MODE,
  VIEW_SNAPSHOT_BYTES,
  type WorkerScope,
  writeView,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { Channel, SnapshotReader, SnapshotWriter } from '@arcward/transport';
import { asPort, startWorkerObs } from './worker-common.ts';

const TICK_S = 1 / 30;
const VIEW_EVERY_TICKS = 15;
const LOOK_RAD_PER_PX = 0.002;
const SPEED_MPS = 20;

export function startSimWorker(scope: WorkerScope): void {
  const main = new Channel<MainToSim, SimToMain>(asPort(scope));
  main.on('init', (init) => {
    startWorkerObs(scope, 'sim', init.obs);
    const writer = new SnapshotWriter(init.snapshots.view ?? new ArrayBuffer(VIEW_SNAPSHOT_BYTES), {
      name: 'view',
      ports: [init.snapshotPort],
    });
    const input = new SnapshotReader(init.snapshots.input, {
      name: 'input',
      bytes: INPUT_SNAPSHOT_BYTES,
    });
    if (!input.shared) main.on('snapshot', (m) => input.receive(m));

    const v = emptyViewState();
    const inp = emptyInputState();
    let spec: RingSpec | undefined;
    let pos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    let mode: 'walk' | 'fly' = 'walk';
    let timeScale = 1;
    const tickHist = obs.hist('sim.tick');

    main.on('setRing', (m) => {
      spec = m.spec;
      pos = { ...m.spawn, h: m.altM ?? 1.7 };
      v.yaw = m.look[0];
      v.pitch = m.look[1];
    });
    main.on('setTime', (m) => {
      v.timeS = m.timeS;
    });
    main.on('setTimeScale', (m) => {
      timeScale = m.x;
    });
    main.on('setMode', (m) => {
      mode = m.mode;
    });
    main.on('teleport', (m) => {
      pos = { ...m.pos };
      v.yaw = m.look[0];
      v.pitch = m.look[1];
    });

    setInterval(() => {
      if (!spec) return;
      const t0 = performance.now();
      input.read(readInput, inp);
      v.yaw += (inp.lookAccumX - v.lookConsumedX) * LOOK_RAD_PER_PX;
      v.pitch -= (inp.lookAccumY - v.lookConsumedY) * LOOK_RAD_PER_PX;
      v.pitch = Math.max(-1.5, Math.min(1.5, v.pitch));
      v.lookConsumedX = inp.lookAccumX;
      v.lookConsumedY = inp.lookAccumY;
      v.prevTs0 = pos.ts0;
      v.prevS = pos.s;
      v.prevU = pos.u;
      v.prevH = pos.h;
      const fwd = inp.moveY * SPEED_MPS * TICK_S;
      const side = inp.moveX * SPEED_MPS * TICK_S;
      pos = normalisePos(
        {
          ts0: pos.ts0,
          s: pos.s + fwd * Math.cos(v.yaw) - side * Math.sin(v.yaw),
          u: pos.u + fwd * Math.sin(v.yaw) + side * Math.cos(v.yaw),
          h: pos.h,
        },
        spec.circumferenceM,
      );
      v.tick++;
      v.timeS += TICK_S * timeScale;
      v.ts0 = pos.ts0;
      v.s = pos.s;
      v.u = pos.u;
      v.h = pos.h;
      v.mode = VIEW_MODE[mode];
      v.tickTimeMs = performance.now();
      writer.write(writeView, v);
      if (v.tick % VIEW_EVERY_TICKS === 0) {
        main.send({
          v: 1,
          type: 'view',
          pos: { ...pos },
          look: [v.yaw, v.pitch],
          timeS: v.timeS,
          mode,
        });
      }
      tickHist.add(performance.now() - t0);
    }, TICK_S * 1000);

    main.send({ v: 1, type: 'ready' });
  });
}
