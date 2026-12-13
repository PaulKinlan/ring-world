// Pure-TS benchmark suite for `@arcward/input` (`docs/tasks/bench-platform-packages-suite.md`).
// Covers action binding compilation & hot-path dispatch, zero-DOM `startInput` frame sampling,
// gamepad stick shaping, flight-stick HOTAS mapping, device-orientation quaternion math,
// wheel rate limiting, rebind resolution, warm-loop heap delta, and cold ESM parse cost.
import { emptyInputState, INPUT_SNAPSHOT_BYTES, readInput, snapshotViews } from '@arcward/core';
import { afterAll, describe, test } from 'vitest';
import { ACTIONS, compileBindings, defaultBindings } from './bindings.ts';
import { startInput } from './capture.ts';
import { emptyStickActions, mergeStickActions, stickToActions } from './flight-stick/actions.ts';
import { DEFAULT_STICK_PROFILE, detectStick, type StickSnapshot } from './flight-stick/profile.ts';
import { shapeStick } from './gamepad.ts';
import { orientationToQuat, type Quat, quatApproach, quatAttitude } from './orientation/quat.ts';
import { rebindAction } from './rebind.ts';
import { createWheelLimiter } from './wheel.ts';

interface WarmMetrics {
  readonly label: string;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly opsPerSec: number;
  readonly heapDeltaBytesPerOp: number;
}

type BuiltinFs = {
  readdirSync(
    path: string,
    opts: { withFileTypes: true },
  ): Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
  readFileSync(path: string, enc: 'utf8'): string;
};
type BuiltinPath = { join(...parts: string[]): string; dirname(p: string): string };
type BuiltinUrl = { fileURLToPath(url: string): string };
type BuiltinModule = {
  stripTypeScriptTypes?(code: string, opts?: { mode?: 'strip' | 'transform' }): string;
};
type BuiltinVm = {
  SourceTextModule?: new (code: string, opts?: { identifier?: string }) => unknown;
};
type NodeProcessLike = {
  memoryUsage?: () => { heapUsed: number };
  getBuiltinModule?: (id: string) => unknown;
};

const NODE_PROC = (globalThis as { process?: NodeProcessLike }).process;
const RUN_OPTS = { time: 160, warmupTime: 40 };
let checksumSink = 0;

function percentileSorted(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))] ?? 0;
}

function measureWarmLoop(
  label: string,
  batchSize: number,
  rounds: number,
  fn: (iter: number) => number,
): WarmMetrics {
  for (let i = 0; i < batchSize * 3; i++) checksumSink = (checksumSink + fn(i)) | 0;
  const samplesMs: number[] = [];
  const heapBefore = NODE_PROC?.memoryUsage?.().heapUsed ?? 0;
  let totalCalls = 0;
  for (let r = 0; r < rounds; r++) {
    const t0 = performance.now();
    for (let k = 0; k < batchSize; k++) {
      checksumSink = (checksumSink + fn(totalCalls++)) | 0;
    }
    samplesMs.push((performance.now() - t0) / batchSize);
  }
  const heapAfter = NODE_PROC?.memoryUsage?.().heapUsed ?? 0;
  const sorted = samplesMs.slice().sort((a, b) => a - b);
  const meanMs = samplesMs.reduce((a, b) => a + b, 0) / samplesMs.length;
  return {
    label,
    p50Ms: percentileSorted(sorted, 0.5),
    p95Ms: percentileSorted(sorted, 0.95),
    opsPerSec: meanMs > 0 ? 1000 / meanMs : 0,
    heapDeltaBytesPerOp: totalCalls > 0 ? (heapAfter - heapBefore) / totalCalls : 0,
  };
}

function measureColdEsmParse(): { files: number; jsBytes: number; parseMs: number | null } {
  const fs = NODE_PROC?.getBuiltinModule?.('node:fs') as BuiltinFs | undefined;
  const path = NODE_PROC?.getBuiltinModule?.('node:path') as BuiltinPath | undefined;
  const url = NODE_PROC?.getBuiltinModule?.('node:url') as BuiltinUrl | undefined;
  const mod = NODE_PROC?.getBuiltinModule?.('node:module') as BuiltinModule | undefined;
  const vm = NODE_PROC?.getBuiltinModule?.('node:vm') as BuiltinVm | undefined;
  if (!fs || !path || !url) return { files: 0, jsBytes: 0, parseMs: null };
  const srcDir = path.dirname(url.fileURLToPath(import.meta.url));
  const sources: Array<{ id: string; code: string }> = [];
  const walk = (dir: string): void => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name !== 'fixtures' && ent.name !== 'test-workers') walk(full);
      } else if (
        ent.isFile() &&
        ent.name.endsWith('.ts') &&
        !ent.name.endsWith('.test.ts') &&
        !ent.name.endsWith('.bench.ts')
      ) {
        const ts = fs.readFileSync(full, 'utf8');
        const js = mod?.stripTypeScriptTypes ? mod.stripTypeScriptTypes(ts, { mode: 'strip' }) : ts;
        sources.push({ id: `cold-parse://${full}`, code: js });
      }
    }
  };
  walk(srcDir);
  const jsBytes = sources.reduce((sum, s) => sum + s.code.length, 0);
  const STM = vm?.SourceTextModule;
  if (typeof STM !== 'function') return { files: sources.length, jsBytes, parseMs: null };
  const t0 = performance.now();
  for (let i = 0; i < sources.length; i++) {
    const s = sources[i] as { id: string; code: string };
    const m = new STM(s.code, { identifier: `${s.id}?cold=${i}` });
    if (m) checksumSink = (checksumSink + s.code.length) | 0;
  }
  return { files: sources.length, jsBytes, parseMs: performance.now() - t0 };
}

type Listener = (ev: Record<string, unknown>) => void;
class BenchEmitter {
  readonly listeners = new Map<string, Set<Listener>>();
  addEventListener(type: string, fn: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: Listener): void {
    this.listeners.get(type)?.delete(fn);
  }
  emit(type: string, ev: Record<string, unknown>): void {
    for (const fn of this.listeners.get(type) ?? []) fn(ev);
  }
}

const STUB_WIN = Object.assign(new BenchEmitter(), {
  navigator: { getGamepads: () => [] },
  requestAnimationFrame: () => 1,
  cancelAnimationFrame: () => {},
});
const STUB_DOC = Object.assign(new BenchEmitter(), {
  defaultView: STUB_WIN,
  visibilityState: 'visible',
  activeElement: null as unknown,
  pointerLockElement: undefined as unknown,
  exitPointerLock() {},
  querySelector: () => null,
});
const STUB_TARGET = Object.assign(new BenchEmitter(), {
  ownerDocument: STUB_DOC,
  style: { touchAction: 'auto' },
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
  contains: () => true,
  setPointerCapture() {},
  hasPointerCapture: () => false,
  releasePointerCapture() {},
});

const MOCK_GAMEPAD = {
  connected: true,
  id: 'Xbox Wireless Controller (STANDARD GAMEPAD)',
  index: 0,
  mapping: 'standard',
  axes: [0.42, -0.68, 0.31, -0.19],
  buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: i === 0, value: i === 0 ? 1 : 0 })),
} as unknown as Gamepad;

const INPUT_BUF = new ArrayBuffer(INPUT_SNAPSHOT_BYTES);
const INPUT_VIEWS = snapshotViews(INPUT_BUF);
const INPUT_READ_OUT = emptyInputState();
const INPUT_HANDLE = startInput(STUB_TARGET as unknown as HTMLElement, INPUT_BUF, {
  bindings: defaultBindings,
  lockOnClick: false,
  lookRequiresLock: false,
  gamepad: { autoPoll: false, getGamepads: () => [MOCK_GAMEPAD] },
});

const KEY_DOWN_W = { code: 'KeyW', repeat: false, target: STUB_TARGET, preventDefault() {} };
const KEY_UP_W = { code: 'KeyW', target: STUB_TARGET, preventDefault() {} };
const POINTER_MOVE = {
  pointerType: 'mouse',
  movementX: 4,
  movementY: -2,
  clientX: 640,
  clientY: 360,
  buttons: 0,
  target: STUB_TARGET,
  timeStamp: 16,
};

const COMPILED_BINDINGS = compileBindings(defaultBindings);
const HOT_CODES = ['KeyW', 'KeyD', 'Space', 'ShiftLeft', 'KeyF', 'Tab'] as const;
const STICK_OUT = { x: 0, y: 0 };

const FLIGHT_STICK: StickSnapshot = {
  id: 'Thrustmaster T.16000M (Vendor: 044f Product: b10a)',
  mapping: '',
  connected: true,
  axes: [0.35, -0.45, 0, 0, 0, 0.18, -0.4, 0, 0, 1.29],
  buttons: Array.from({ length: 16 }, (_, i) => ({
    pressed: i === 0,
    value: i === 0 ? 1 : 0,
  })),
};
const STICK_PROFILE = detectStick(FLIGHT_STICK)?.profile ?? DEFAULT_STICK_PROFILE;
const STICK_ACTIONS_A = emptyStickActions();
const STICK_ACTIONS_B = emptyStickActions();

const QUAT_WORK: Quat = [0, 0, 0, 1];
const QUAT_TARGET: Quat = [0.05, 0.12, -0.2, 0.97];
const ATTITUDE_OUT = { heading: 0, pitch: 0 };
const WHEEL_LIMITER = createWheelLimiter();

let eventTick = 100;

describe('@arcward/input pure-JS/TS suite', () => {
  test('binding compilation and rebind resolution', async ({ bench }) => {
    await bench.compare(
      bench('compileBindings (default 18-action table)', () => {
        const map = compileBindings(defaultBindings);
        checksumSink = (checksumSink + map.size) | 0;
      }),
      bench('rebindAction (conflict swap on moveForward)', () => {
        const res = rebindAction(defaultBindings, 'moveForward', 'KeyI', {
          mode: 'replace-device',
          conflictPolicy: 'swap',
        });
        checksumSink = (checksumSink + (res.ok ? res.swapped.length : 0)) | 0;
      }),
      bench('compiled Map code->action lookup batch (6 keys)', () => {
        let mask = 0;
        for (let i = 0; i < HOT_CODES.length; i++) {
          const hits = COMPILED_BINDINGS.get(HOT_CODES[i] as string);
          if (hits) mask |= 1 << (hits[0] ?? 0);
        }
        checksumSink = (checksumSink + mask + ACTIONS.length) | 0;
      }),
      RUN_OPTS,
    );
  });

  test('input snapshot capture dispatch (keyboard + look + gamepad poll)', async ({ bench }) => {
    await bench.compare(
      bench('startInput keydown+keyup + pointermove + seqlock read', () => {
        eventTick += 16;
        STUB_WIN.emit('keydown', KEY_DOWN_W);
        STUB_TARGET.emit('pointermove', { ...POINTER_MOVE, timeStamp: eventTick });
        STUB_WIN.emit('keyup', KEY_UP_W);
        readInput(INPUT_VIEWS, INPUT_READ_OUT);
        checksumSink =
          (checksumSink + (INPUT_READ_OUT.lookAccumX | 0) + INPUT_READ_OUT.buttons) | 0;
      }),
      bench('startInput gamepad poll + look frame step', () => {
        eventTick += 16;
        INPUT_HANDLE.addLook(2.5, -1.25, eventTick);
        INPUT_HANDLE.pollGamepads(eventTick);
        checksumSink = (checksumSink + (eventTick & 1023)) | 0;
      }),
      RUN_OPTS,
    );
  });

  test('analog stick curves, HOTAS flight stick, orientation quat & wheel', async ({ bench }) => {
    await bench.compare(
      bench('shapeStick radial deadzone + power curve', () => {
        shapeStick(0.47, -0.62, 0.15, 2, STICK_OUT);
        checksumSink = (checksumSink + ((STICK_OUT.x * 1000) | 0)) | 0;
      }),
      bench('stickToActions + mergeStickActions (HOTAS)', () => {
        stickToActions(FLIGHT_STICK, STICK_PROFILE, STICK_ACTIONS_A);
        mergeStickActions(STICK_ACTIONS_B, STICK_ACTIONS_A);
        checksumSink = (checksumSink + ((STICK_ACTIONS_B.throttle * 100) | 0)) | 0;
      }),
      bench('orientationToQuat + quatApproach + quatAttitude', () => {
        const q = orientationToQuat(135, 32, -8, 0, QUAT_WORK);
        if (q) {
          quatApproach(q, QUAT_TARGET, 0.25);
          quatAttitude(q, ATTITUDE_OUT);
          checksumSink = (checksumSink + ((ATTITUDE_OUT.heading * 1000) | 0)) | 0;
        }
      }),
      bench('createWheelLimiter.apply trackpad stream', () => {
        eventTick += 8;
        const delta = WHEEL_LIMITER.apply(-45, 0, eventTick);
        checksumSink = (checksumSink + (delta | 0)) | 0;
      }),
      RUN_OPTS,
    );
  });

  afterAll(() => {
    const summary: WarmMetrics[] = [
      measureWarmLoop('compile-bindings', 1000, 25, () => compileBindings(defaultBindings).size),
      measureWarmLoop('key-look-snapshot-frame', 500, 25, (iter) => {
        const t = 1000 + iter * 16;
        STUB_WIN.emit('keydown', KEY_DOWN_W);
        INPUT_HANDLE.addLook(2, -1, t);
        STUB_WIN.emit('keyup', KEY_UP_W);
        readInput(INPUT_VIEWS, INPUT_READ_OUT);
        return INPUT_READ_OUT.buttons + (INPUT_READ_OUT.lookAccumX | 0);
      }),
      measureWarmLoop('gamepad-poll-60hz', 500, 25, (iter) => {
        INPUT_HANDLE.pollGamepads(50_000 + iter * 16);
        return iter;
      }),
      measureWarmLoop('shapeStick-radial-curve', 2000, 25, (iter) => {
        shapeStick(((iter & 31) - 16) / 16, 0.5, 0.15, 2, STICK_OUT);
        return (STICK_OUT.x * 1000) | 0;
      }),
      measureWarmLoop('flight-stick-to-actions', 1000, 25, () => {
        return (stickToActions(FLIGHT_STICK, STICK_PROFILE, STICK_ACTIONS_A).roll * 1000) | 0;
      }),
      measureWarmLoop('orientation-quat-attitude', 2000, 25, (iter) => {
        const q = orientationToQuat((iter % 360) - 180, 28, -5, 0, QUAT_WORK);
        if (!q) return 0;
        quatApproach(q, QUAT_TARGET, 0.25);
        return (quatAttitude(q, ATTITUDE_OUT).heading * 1000) | 0;
      }),
    ];
    INPUT_HANDLE.stop();
    const cold = measureColdEsmParse();
    console.log(
      `[bench:platform:input] ${JSON.stringify({ checksumSink, coldParse: cold, summary })}`,
    );
  });
});
