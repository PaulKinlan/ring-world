import { describe, expect, expectTypeOf, it } from 'vitest';
import type { CraftTelemetry } from './craft.ts';
import { parseFlags } from './flags.ts';
import {
  type AnyMessage,
  type DebugHop,
  type FrameCaptureRequest,
  type FrameCaptureResult,
  isEnvelope,
  isMessage,
  type MainToRender,
  type MainToSim,
  PROTOCOL_VERSION,
  type RenderInit,
  type RenderToMain,
  type ShaderDebugMode,
  type SimToMain,
} from './messages.ts';

describe('messages', () => {
  it('recognises the sidekick build job, stop and state messages (#7187)', () => {
    const address = { ownerId: 'owner-a', sidekick: 'sk-1' } as const;
    const job: Extract<MainToSim, { type: 'sidekickBuildJob' }> = {
      v: PROTOCOL_VERSION,
      type: 'sidekickBuildJob',
      job: { id: 'job-a', taskId: 'task-a', ...address },
      step: {
        kind: 'place',
        blueprint: {
          v: 1,
          parts: [{ kind: 'floor', s: 0, u: 0, h: 0, rot: 0 }],
          footprintM: [2, 2],
        },
        at: '@target',
      },
    };
    const stop: Extract<MainToSim, { type: 'sidekickJobStop' }> = {
      v: PROTOCOL_VERSION,
      type: 'sidekickJobStop',
      jobId: 'job-a',
      ...address,
    };
    const state: Extract<SimToMain, { type: 'sidekickJobState' }> = {
      v: PROTOCOL_VERSION,
      type: 'sidekickJobState',
      id: 'job-a',
      taskId: 'task-a',
      ...address,
      phase: 'building',
      partsPlaced: 1,
      stepsSkipped: 0,
    };
    for (const message of [job, stop, state]) {
      expect(isMessage(message)).toBe(true);
      expect(isMessage({ ...message, v: 2 })).toBe(false);
    }
    // Layout scripts stay in the sandbox and never reach the sim.
    const script: Extract<MainToSim, { type: 'sidekickBuildJob' }>['step'] = {
      // @ts-expect-error Only place and modify steps are sim messages.
      kind: 'layout_script',
      source: 'return []',
      at: '@target',
    };
    void script;
  });

  it('carries committed part deltas only on the sim reply, independently of cumulative progress', () => {
    type State = Extract<SimToMain, { type: 'sidekickJobState' }>;
    const job = { id: 'job', taskId: 'task', ownerId: 'owner', sidekick: 'drone' };
    const sphere = { ts0: 11, s: 1.25, u: 3, h: 4, radius: 1.5 };
    const state: State = {
      v: 1,
      type: 'sidekickJobState',
      ...job,
      phase: 'partial',
      partsPlaced: 9,
      stepsSkipped: 1,
      receipt: {
        ...job,
        ringKey: 'ring-a',
        parts: [{ partId: 81, ...sphere }],
        removedPartIds: [72],
      },
    };
    expect(structuredClone(state).receipt).toEqual(state.receipt);
    const removal: NonNullable<State['receipt']> = {
      ...job,
      ringKey: 'ring-a',
      parts: [],
      removedPartIds: [81],
    };
    expect(isMessage({ ...state, receipt: removal })).toBe(true);
    type Command = Extract<MainToSim, { type: 'sidekickBuildJob' }>;
    expectTypeOf<Command>().not.toHaveProperty('receipt');
    expectTypeOf<Command['job']>().not.toHaveProperty('receipt');
    expectTypeOf<Command['refineOf']>().toEqualTypeOf<
      { readonly jobId: string; readonly partIds: readonly number[] } | undefined
    >();
    expectTypeOf<Command['step']>().not.toHaveProperty('refineOf');
  });

  it('carries one ring-scoped solo repair or an explicit clear without a sky mask', () => {
    type Update = Extract<MainToRender, { type: 'setWaterHouseSite' }>;
    const pos = { ts0: 272725, s: 21.3333, u: -214435.11, h: 681.13 };
    const site = { faultId: 'ls-8', pos, completed: false };
    const update: Update = { v: 1, type: 'setWaterHouseSite', ringKey: 'ring-a', site };
    const clear: Update = { ...update, site: null };
    for (const message of [update, { ...update, site: { ...site, completed: true } }, clear]) {
      expect(isMessage(message)).toBe(true);
      expect(isMessage({ ...message, v: 2 })).toBe(false);
    }
    // @ts-expect-error Missing completion cannot mean either blocked or repaired.
    const incomplete: Update = { ...update, site: { faultId: 'ls-8', pos } };
    // @ts-expect-error The worker never receives a fault list.
    const list: Update = { ...update, site: [site] };
    // @ts-expect-error Even a clear must identify its owner ring.
    const unscoped: Update = { v: 1, type: 'setWaterHouseSite', site: null };
    void [incomplete, list, unscoped];
  });

  it('separates page world context from job bounds and transfers both views or neither', () => {
    type Setup = Extract<MainToRender, { type: 'setRing' }>;
    type Request = Extract<MainToRender, { type: 'captureSidekickBuild' }>;
    type Reply = Extract<RenderToMain, { type: 'sidekickBuildCapture' }>;
    const context: Setup['buildCaptureContext'] = { solo: true, pathname: '/' };
    const request: Request = {
      v: PROTOCOL_VERSION,
      type: 'captureSidekickBuild',
      id: 7,
      ringKey: 'ring-a',
      job: { id: 'job-a', phase: 'checking', partsPlaced: 1 },
      parts: [{ ts0: 123, s: 4, u: 5, h: 6, radius: 2 }],
    };
    const webps = [new ArrayBuffer(3), new ArrayBuffer(5)] as const;
    const reply: Reply = { v: 1, type: 'sidekickBuildCapture', id: request.id, webps };
    const denied: Reply = { ...reply, webps: null };
    for (const message of [request, reply, denied]) {
      expect(isMessage(message)).toBe(true);
      expect(isMessage({ ...message, v: 2 })).toBe(false);
    }
    expect(
      structuredClone(reply, { transfer: [...webps] }).webps?.map((b) => b.byteLength),
    ).toEqual([3, 5]);
    expect(webps.map((b) => b.byteLength)).toEqual([0, 0]);
    // @ts-expect-error A capture request cannot declare its own solo permission.
    const selfAuthorized: Request = { ...request, buildCaptureContext: context };
    // @ts-expect-error Never deliver a partial pair.
    const partial: Reply = { ...reply, webps: [new ArrayBuffer(1)] };
    void [selfAuthorized, partial];
  });

  it('recognises current-version messages only', () => {
    const m: SimToMain = { v: 1, type: 'survey', kind: 'arch', distanceM: 1.5e11 };
    expect(isMessage(m)).toBe(true);
    expect(isMessage({ v: 2, type: 'survey' })).toBe(false);
    expect(isMessage({ type: 'survey' })).toBe(false);
    expect(isMessage(null)).toBe(false);
    // The right envelope with a type no thread sends is not one of our messages.
    expect(isEnvelope({ v: 1, type: 'nope' })).toBe(true);
    expect(isMessage({ v: 1, type: 'nope' })).toBe(false);
    expect(isMessage({ v: 1, type: 'toString' })).toBe(false);
    // Worldgen jobs are payloads inside transport's job envelope, not messages of their own.
    expect(isMessage({ v: 1, type: 'genTile' })).toBe(false);
    expect(isMessage({ v: 1, type: 'genPlants' })).toBe(false);
    expect(isMessage({ v: 1, type: 'genTreeMesh' })).toBe(false);
    expect(isMessage({ v: 1, type: 'setRing', spec: {} })).toBe(true);

    // Every AnyMessage type passes isMessage.
    const allTypes: readonly AnyMessage['type'][] = [
      'init',
      'resize',
      'setRing',
      'setQuality',
      'setWaterHouseSite',
      'setShaderDebug',
      'probeShaderDebug',
      'shaderDebugProbe',
      'setCraftState',
      'setHullView',
      'captureFrame',
      'capturedFrame',
      'snapshot',
      'ready',
      'firstFrame',
      'fatal',
      'setTimeScale',
      'setTime',
      'setClockMode',
      'returnToNow',
      'teleport',
      'setMode',
      'setFlySpeed',
      'debugHop',
      'followPath',
      'clearWaypoint',
      'repairArtificialSegment',
      'exportCrashReplay',
      'setCraftTier',
      'setCraftOptions',
      'forecastMigrations',
      'hullWalk',
      'view',
      'survey',
      'pathDone',
      'discovery',
      'atlas',
      'artificialRepairs',
      'crashReplay',
      'craft',
      'migrationForecast',
      'hullWalkState',
      'obs',
    ];
    for (const type of allTypes) {
      expect(isMessage({ v: 1, type }), `type ${type}`).toBe(true);
    }
  });

  it('recognises setFlySpeed and all sim-relative debugHop variants', () => {
    const speedMsg: MainToSim = { v: PROTOCOL_VERSION, type: 'setFlySpeed', speedLog10: 3 };
    expect(isMessage(speedMsg)).toBe(true);

    const hops: readonly DebugHop[] = [
      { kind: 'ground' },
      { kind: 'offset', dh: 200 },
      { kind: 'offset', ds: 10_000, du: -50, dh: 5_000 },
      { kind: 'altitude', altM: 50_000 },
    ];
    for (const hop of hops) {
      const msg: Extract<MainToSim, { type: 'debugHop' }> = {
        v: PROTOCOL_VERSION,
        type: 'debugHop',
        ...hop,
      };
      expect(isMessage(msg), `debugHop ${hop.kind}`).toBe(true);

      // Verify discriminated narrowing works on extracted MainToSim<'debugHop'> (Channel.on shape).
      const label = (() => {
        switch (msg.kind) {
          case 'ground':
            return 'ground';
          case 'offset':
            return `offset:${msg.ds ?? 0},${msg.du ?? 0},${msg.dh ?? 0}`;
          case 'altitude':
            return `altitude:${msg.altM}`;
        }
      })();
      expect(label.startsWith(hop.kind)).toBe(true);
    }
  });

  it('recognises shader-debug mode and pixel-probe messages (#265)', () => {
    const modes: readonly ShaderDebugMode[] = ['split', 'depth', 'normals', 'distance'];
    for (const mode of modes) {
      const m: MainToRender = { v: PROTOCOL_VERSION, type: 'setShaderDebug', mode, splitX: 0.5 };
      expect(isMessage(m)).toBe(true);
    }
    const req: MainToRender = {
      v: PROTOCOL_VERSION,
      type: 'probeShaderDebug',
      normX: 0.5,
      normY: 0.5,
    };
    expect(isMessage(req)).toBe(true);
    const res: RenderToMain = {
      v: PROTOCOL_VERSION,
      type: 'shaderDebugProbe',
      normX: 0.5,
      normY: 0.5,
      depth: 0.25,
      distanceM: 0.2,
      worldPos: [0, 0, -0.2],
      normal: [0, 0, 1],
    };
    expect(isMessage(res)).toBe(true);
  });

  it('recognises optional artificial-light survey diagnostics and repair messages (#264)', () => {
    const surveyHit: SimToMain = {
      v: PROTOCOL_VERSION,
      type: 'survey',
      kind: 'sky',
      distanceM: 720,
      artificial: {
        segmentIndex: 3,
        segmentNumber: 4,
        fault: 'dead',
        conditionPct: 50,
        health: 0,
        offAxisM: 12.5,
        repaired: false,
      },
    };
    expect(isMessage(surveyHit)).toBe(true);

    const repairCmd: MainToSim = {
      v: PROTOCOL_VERSION,
      type: 'repairArtificialSegment',
      segmentIndex: 3,
    };
    const repairState: SimToMain = {
      v: PROTOCOL_VERSION,
      type: 'artificialRepairs',
      repairedMask: 1 << 3,
    };
    const renderRepairs: MainToRender = {
      v: PROTOCOL_VERSION,
      type: 'setArtificialRepairs',
      repairedMask: 1 << 3,
    };
    expect(isMessage(repairCmd)).toBe(true);
    expect(isMessage(repairState)).toBe(true);
    expect(isMessage(renderRepairs)).toBe(true);
  });

  it('recognises one-shot frame capture request and result messages (#251)', () => {
    const req: Extract<MainToRender, { type: 'captureFrame' }> = {
      v: PROTOCOL_VERSION,
      type: 'captureFrame',
      id: 1,
      scale: 2,
      maxDim: 4096,
    } satisfies { v: typeof PROTOCOL_VERSION; type: 'captureFrame' } & FrameCaptureRequest;
    expect(isMessage(req)).toBe(true);

    const ok: Extract<RenderToMain, { type: 'capturedFrame' }> = {
      v: PROTOCOL_VERSION,
      type: 'capturedFrame',
      id: 1,
      width: 2,
      height: 1,
      rgba: new ArrayBuffer(8),
    } satisfies { v: typeof PROTOCOL_VERSION; type: 'capturedFrame' } & FrameCaptureResult;
    expect(isMessage(ok)).toBe(true);

    const fail: RenderToMain = {
      v: PROTOCOL_VERSION,
      type: 'capturedFrame',
      id: 2,
      width: 0,
      height: 0,
      rgba: null,
      error: 'device lost',
    };
    expect(isMessage(fail)).toBe(true);
  });

  it('recognises crash replay export request and snapshot response messages (#181)', () => {
    const req: Extract<MainToSim, { type: 'exportCrashReplay' }> = {
      v: PROTOCOL_VERSION,
      type: 'exportCrashReplay',
      id: 7,
    };
    expect(isMessage(req)).toBe(true);

    const ok: Extract<SimToMain, { type: 'crashReplay' }> = {
      v: PROTOCOL_VERSION,
      type: 'crashReplay',
      id: 7,
      encoded: 'AQID',
      byteLength: 3,
    };
    expect(isMessage(ok)).toBe(true);

    const errResp: SimToMain = {
      v: PROTOCOL_VERSION,
      type: 'crashReplay',
      id: 8,
      encoded: '',
      byteLength: 0,
      error: 'crash-replay flag disabled',
    };
    expect(isMessage(errResp)).toBe(true);
  });

  it('recognises craft tier commands and telemetry messages (#331)', () => {
    const setTier: Extract<MainToSim, { type: 'setCraftTier' }> = {
      v: PROTOCOL_VERSION,
      type: 'setCraftTier',
      tier: 'flycycle',
    };
    expect(isMessage(setTier)).toBe(true);

    const setOpts: Extract<MainToSim, { type: 'setCraftOptions' }> = {
      v: PROTOCOL_VERSION,
      type: 'setCraftOptions',
      reducedMotion: true,
    };
    expect(isMessage(setOpts)).toBe(true);

    const telemetry: Extract<SimToMain, { type: 'craft' }> = {
      v: PROTOCOL_VERSION,
      type: 'craft',
      tier: 'flycycle',
      mounted: true,
      speedMps: 35,
      velS: 35,
      velU: 0,
      velH: 0,
      altAglM: 1.8,
      energy: 1,
      boostActive: false,
      overWater: false,
      grounded: true,
      airDensity: 1,
      effectiveG: 1,
      rollRad: 0.05,
      reducedMotion: true,
    } satisfies { v: typeof PROTOCOL_VERSION; type: 'craft' } & CraftTelemetry;
    expect(isMessage(telemetry)).toBe(true);

    const toRender: Extract<MainToRender, { type: 'setCraftState' }> = {
      ...telemetry,
      type: 'setCraftState',
    };
    expect(isMessage(toRender)).toBe(true);
  });

  it('allows a fly view to report the selected speed even while hovering (#7260)', () => {
    type View = Extract<SimToMain, { type: 'view' }>;
    const hover: View = {
      v: PROTOCOL_VERSION,
      type: 'view',
      pos: { ts0: 1, s: 2, u: 0, h: 10 },
      look: [0, 0],
      timeS: 42,
      mode: 'fly',
    };
    const selected: View = { ...hover, flySpeedLog10: Math.log10(25) };
    expect(isMessage(hover)).toBe(true);
    expect(isMessage(selected)).toBe(true);
    expect(hover.flySpeedLog10).toBeUndefined();
    expect(selected.flySpeedLog10).toBe(Math.log10(25));
  });

  it('supports optional droppedPack marker on SimToMain view messages (#5965)', () => {
    const viewWithPack: Extract<SimToMain, { type: 'view' }> = {
      v: PROTOCOL_VERSION,
      type: 'view',
      pos: { ts0: 1, s: 2, u: 0, h: 10 },
      look: [0, 0],
      timeS: 42,
      mode: 'walk',
      droppedPack: { pos: { ts0: 5, s: 12, u: -4, h: 18 } },
    };
    expect(isMessage(viewWithPack)).toBe(true);
  });

  it('supports additive renderer backend fields on RenderInit and RenderToMain ready (#7294)', () => {
    type Ready = Extract<RenderToMain, { type: 'ready' }>;
    const legacyReady: Ready = {
      v: PROTOCOL_VERSION,
      type: 'ready',
      adapter: { vendor: 'test' },
      features: [],
    };
    const fallbackReady: Ready = {
      ...legacyReady,
      backend: 'webgl2',
      fallbackReason: 'no-adapter',
    };
    expect(isMessage(legacyReady)).toBe(true);
    expect(isMessage(fallbackReady)).toBe(true);
    expect(legacyReady.backend).toBeUndefined();
    expect(fallbackReady.backend).toBe('webgl2');
    expect(fallbackReady.fallbackReason).toBe('no-adapter');

    // Verify RenderInit.backend accepts omitted and all preference values, rejecting invalid ones.
    const backendPref: RenderInit['backend'] = 'auto';
    const omittedPref: RenderInit['backend'] = undefined;
    expect(backendPref).toBe('auto');
    expect(omittedPref).toBeUndefined();
    // @ts-expect-error Invalid backend preference must be rejected at compile time.
    const invalidPref: RenderInit['backend'] = 'canvas2d';
    // @ts-expect-error Invalid fallbackReason must be rejected at compile time.
    const invalidReady: Ready = { ...legacyReady, fallbackReason: 'unknown-reason' };
    void [invalidPref, invalidReady];
  });
});

describe('flags', () => {
  it('parses ?flags= into a set, ignoring junk', () => {
    expect([...parseFlags('?flags=fly,Debug-Grid,,bad flag!&x=1')]).toEqual(['fly', 'debug-grid']);
    expect(parseFlags('').size).toBe(0);
  });
});
