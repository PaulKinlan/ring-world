import { emptyInputState, INPUT_BUTTONS } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import {
  CRASH_REPLAY_MAX_DECODE_CHARS,
  type CrashReplayAnchor,
  type CrashReplayTrace,
  captureCrashReplayAnchor,
  createWorld,
  decodeCrashReplay,
  encodeCrashReplay,
  InputRingBuffer,
  type LookConsumed,
  REPLAY_LOOK_QUANT,
  REPLAY_MOVE_QUANT,
  REPLAY_WHEEL_QUANT,
  replayCrashTrace,
  type System,
  setMode,
  setRing,
  stepWorld,
} from '@arcward/sim';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { attachCrashReplay, CRASH_REPLAY_PILL_CSS, CRASH_REPLAY_PILL_STYLE_ID } from './boot.ts';
import {
  createCrashReplayPlayer,
  parseReplayParam,
  type QuantizedReplayInput,
  REPLAY_QUERY_PARAM,
  type ReplayPlaybackSummary,
} from './playback.ts';

function makeTestSystems(): readonly System[] {
  return [
    {
      name: 'test-step',
      order: 1,
      tick(world, dtS) {
        world.clock.timeS += dtS * world.clock.scale;
        const { cur, prev } = world.input;
        world.view.pos.s += cur.moveY * dtS * 5;
        world.view.pos.u += cur.moveX * dtS * 5;
        if ((cur.buttons & INPUT_BUTTONS.run) !== 0) {
          world.view.pos.h += dtS;
        }
        world.view.yaw += (cur.lookAccumX - prev.lookAccumX) * 0.002;
        world.view.pitch += (cur.lookAccumY - prev.lookAccumY) * 0.002;
        world.fly.speedLog10 += (cur.wheelAccum - prev.wheelAccum) * 0.05;
      },
    },
  ];
}

function makeEncodedSampleTrace(): { encoded: string; trace: CrashReplayTrace } {
  const spec = ringSpecFromName('amber-hollow', { ringClass: 'small' }).spec;
  const world = createWorld();
  setRing(world, spec, { ts0: 0, s: 120, u: 12, h: 42 }, [0.25, 0.1]);
  setMode(world, 'fly');
  const consumed: LookConsumed = { x: 0, y: 0 };
  const ring = new InputRingBuffer();
  ring.reset(captureCrashReplayAnchor(world, consumed));

  const systems = makeTestSystems();
  const inp = emptyInputState();
  for (let i = 0; i < 6; i++) {
    inp.buttons = i % 2 === 0 ? INPUT_BUTTONS.run : INPUT_BUTTONS.flyToggle;
    inp.moveX = (i - 2) * 0.25;
    inp.moveY = 0.5;
    const dx = i * 1.5;
    const dy = -0.25 * (i + 1);
    const dw = i === 3 ? 2.0 : 0;
    inp.lookAccumX += dx;
    inp.lookAccumY += dy;
    inp.wheelAccum += dw;
    if (i === 1) inp.jumpPresses++;
    if (i === 2) inp.flyTogglePresses++;
    if (i === 4) inp.surveyPresses++;
    stepWorld(world, systems, inp, consumed);
    ring.record(world, inp, dx, dy, dw, { mode: i >= 3 ? 'walk' : 'fly', flySpeed: 1.5 });
  }

  const trace = ring.snapshot();
  return { encoded: encodeCrashReplay(trace), trace };
}

describe('crash-replay/playback (#5454)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('exports REPLAY_QUERY_PARAM and strictly validates parseReplayParam', () => {
    expect(REPLAY_QUERY_PARAM).toBe('replay');
    expect(parseReplayParam('?flags=crash-replay&replay=QVJBUkFC_1-2')).toBe('QVJBUkFC_1-2');
    expect(parseReplayParam('replay=abc')).toBe('abc');
    expect(parseReplayParam('?flags=crash-replay')).toBeNull();
    expect(parseReplayParam('?replay=')).toBeNull();
    expect(parseReplayParam('?replay=bad+char/with=pad')).toBeNull();
    expect(parseReplayParam(`?replay=${'A'.repeat(CRASH_REPLAY_MAX_DECODE_CHARS + 1)}`)).toBeNull();
  });

  it('deterministically steps quantized ticks matching replayCrashTrace with zero allocation per tick', () => {
    const { encoded } = makeEncodedSampleTrace();
    const decoded = decodeCrashReplay(encoded);
    const expected = replayCrashTrace(decoded, () => makeTestSystems());

    const anchors: CrashReplayAnchor[] = [];
    const seenInputRefs: QuantizedReplayInput[] = [];
    const snapshots: Array<{
      buttons: number;
      moveX: number;
      moveY: number;
      dLookX: number;
      dLookY: number;
      dWheel: number;
      dJumpPresses: number;
      dFlyTogglePresses: number;
      dSurveyPresses: number;
      dtS: number;
      mode: string | undefined;
      flySpeed: number | undefined;
    }> = [];
    const summaries: ReplayPlaybackSummary[] = [];

    // Reconstruct world locally from onAnchor + onTick and verify bit-identical parity with replayCrashTrace.
    const localWorld = createWorld();
    const localConsumed: LookConsumed = { x: 0, y: 0 };
    const localInput = emptyInputState();
    const localSystems = makeTestSystems();

    const player = createCrashReplayPlayer(encoded, {
      onAnchor(anchor) {
        anchors.push(anchor);
        setRing(localWorld, anchor.spec, anchor.spawn, [anchor.look[0], anchor.look[1]]);
        setMode(localWorld, anchor.mode);
        localWorld.tick = anchor.worldTick;
        localConsumed.x = anchor.consumedX;
        localConsumed.y = anchor.consumedY;
        localInput.buttons = anchor.initialButtons ?? 0;
        localInput.lookAccumX = localConsumed.x;
        localInput.lookAccumY = localConsumed.y;
        localWorld.input.primed = true;
      },
      onTick(input, tickIndex, totalTicks) {
        seenInputRefs.push(input);
        expect(tickIndex).toBe(snapshots.length);
        expect(totalTicks).toBe(decoded.ticks.length);
        snapshots.push({
          buttons: input.buttons,
          moveX: input.moveX,
          moveY: input.moveY,
          dLookX: input.dLookX,
          dLookY: input.dLookY,
          dWheel: input.dWheel,
          dJumpPresses: input.dJumpPresses,
          dFlyTogglePresses: input.dFlyTogglePresses,
          dSurveyPresses: input.dSurveyPresses,
          dtS: input.dtS,
          mode: input.mode,
          flySpeed: input.flySpeed,
        });
        if (input.mode) setMode(localWorld, input.mode);
        localInput.buttons = input.buttons;
        localInput.moveX = input.moveX;
        localInput.moveY = input.moveY;
        localInput.lookAccumX += input.dLookX;
        localInput.lookAccumY += input.dLookY;
        localInput.wheelAccum += input.dWheel;
        localInput.jumpPresses = (localInput.jumpPresses + input.dJumpPresses) >>> 0;
        localInput.flyTogglePresses = (localInput.flyTogglePresses + input.dFlyTogglePresses) >>> 0;
        localInput.surveyPresses = (localInput.surveyPresses + input.dSurveyPresses) >>> 0;
        stepWorld(localWorld, localSystems, localInput, localConsumed, input.dtS);
      },
      onComplete(summary) {
        summaries.push(summary);
      },
    });

    while (player.stepOnce()) {
      // Step all ticks deterministically.
    }

    expect(anchors).toHaveLength(1);
    expect(snapshots).toHaveLength(decoded.ticks.length);
    for (let i = 0; i < decoded.ticks.length; i++) {
      expect(seenInputRefs[i]).toBe(seenInputRefs[0]); // Zero per-tick input allocation
      const raw = decoded.ticks[i];
      if (!raw) throw new Error('missing tick');
      expect(snapshots[i]?.moveX).toBeCloseTo(raw.moveX / REPLAY_MOVE_QUANT, 12);
      expect(snapshots[i]?.moveY).toBeCloseTo(raw.moveY / REPLAY_MOVE_QUANT, 12);
      expect(snapshots[i]?.dLookX).toBeCloseTo(raw.dLookX / REPLAY_LOOK_QUANT, 12);
      expect(snapshots[i]?.dLookY).toBeCloseTo(raw.dLookY / REPLAY_LOOK_QUANT, 12);
      expect(snapshots[i]?.dWheel).toBeCloseTo(raw.dWheel / REPLAY_WHEEL_QUANT, 12);
    }
    expect(localWorld.view.pos).toEqual(expected.finalPos);
    expect([localWorld.view.yaw, localWorld.view.pitch]).toEqual(expected.finalLook);
    expect(summaries).toEqual([
      {
        totalTicks: decoded.ticks.length,
        ticksPlayed: decoded.ticks.length,
        completed: true,
        status: 'completed',
      },
    ]);
  });

  it('supports play/pause/stop timer lifecycle with zero callbacks after pause or stop and reports decode errors', () => {
    vi.useFakeTimers();
    const { encoded } = makeEncodedSampleTrace();
    const ticksSeen: number[] = [];
    const completes: ReplayPlaybackSummary[] = [];

    const player = createCrashReplayPlayer(encoded, {
      tickHz: 60,
      onTick(_input, idx) {
        ticksSeen.push(idx);
      },
      onComplete(summary) {
        completes.push(summary);
      },
    });

    player.play();
    expect(player.state().status).toBe('playing');
    vi.advanceTimersByTime(40);
    const atPause = ticksSeen.length;
    expect(atPause).toBeGreaterThanOrEqual(2);
    expect(atPause).toBeLessThan(6);

    player.pause();
    expect(player.state().status).toBe('paused');
    vi.advanceTimersByTime(500);
    expect(ticksSeen).toHaveLength(atPause);

    player.play();
    vi.advanceTimersByTime(500);
    expect(ticksSeen).toHaveLength(6);
    expect(completes).toHaveLength(1);
    expect(player.state().status).toBe('completed');

    // stop() prevents any later steps or timers.
    const stoppedPlayer = createCrashReplayPlayer(encoded, {
      onTick() {
        ticksSeen.push(999);
      },
    });
    stoppedPlayer.play();
    stoppedPlayer.stop();
    expect(stoppedPlayer.state().status).toBe('stopped');
    vi.advanceTimersByTime(500);
    expect(stoppedPlayer.stepOnce()).toBe(false);
    expect(ticksSeen).toHaveLength(6);

    // Malformed and oversized traces fail via onError cleanly.
    const errors: Error[] = [];
    const bad = createCrashReplayPlayer('not_a_valid_replay_payload', {
      onTick() {},
      onError(err) {
        errors.push(err);
      },
    });
    expect(bad.state().status).toBe('error');
    expect(bad.stepOnce()).toBe(false);
    expect(errors).toHaveLength(1);
  });

  describe('attachCrashReplay ?replay= boot integration (#5454)', () => {
    interface FakeNode {
      tagName: string;
      id: string;
      className: string;
      textContent: string;
      type: string;
      disabled: boolean;
      attributes: Record<string, string>;
      children: FakeNode[];
      parentNode: FakeNode | null;
      listeners: Record<string, Array<() => void>>;
      setAttribute(name: string, val: string): void;
      addEventListener(type: string, fn: () => void): void;
      removeEventListener(type: string, fn: () => void): void;
      appendChild(child: FakeNode): FakeNode;
      removeChild(child: FakeNode): FakeNode;
      remove(): void;
      click(): void;
    }

    function makeFakeNode(tag: string): FakeNode {
      return {
        tagName: tag.toUpperCase(),
        id: '',
        className: '',
        textContent: '',
        type: '',
        disabled: false,
        attributes: {},
        children: [],
        parentNode: null,
        listeners: {},
        setAttribute(name, val) {
          this.attributes[name] = val;
        },
        addEventListener(type, fn) {
          const list = this.listeners[type] ?? [];
          list.push(fn);
          this.listeners[type] = list;
        },
        removeEventListener(type, fn) {
          this.listeners[type] = (this.listeners[type] ?? []).filter((x) => x !== fn);
        },
        appendChild(child) {
          child.parentNode = this;
          this.children.push(child);
          return child;
        },
        removeChild(child) {
          this.children = this.children.filter((x) => x !== child);
          child.parentNode = null;
          return child;
        },
        remove() {
          this.parentNode?.removeChild(this);
        },
        click() {
          for (const fn of [...(this.listeners.click ?? [])]) fn();
        },
      };
    }

    function makeFakeDoc() {
      const head = makeFakeNode('head');
      const body = makeFakeNode('body');
      const findById = (root: FakeNode, id: string): FakeNode | null => {
        if (root.id === id) return root;
        for (const c of root.children) {
          const hit = findById(c, id);
          if (hit) return hit;
        }
        return null;
      };
      return {
        head,
        body,
        documentElement: head,
        activeElement: null,
        querySelector: () => null,
        createElement: (tag: string) => makeFakeNode(tag),
        getElementById: (id: string) => findById(head, id) ?? findById(body, id),
      } as unknown as Document & { head: FakeNode; body: FakeNode };
    }

    function makeStubApp(opts: { dev?: boolean; started?: Promise<boolean> }) {
      const sent: unknown[] = [];
      const moves: Array<[number, number]> = [];
      const looks: Array<[number, number]> = [];
      const speeds: number[] = [];
      const app = {
        dev: opts.dev ?? false,
        started: opts.started,
        adjustSpeed(n: number) {
          speeds.push(n);
        },
        input: {
          setExternalMove(x: number, y: number) {
            moves.push([x, y]);
          },
          addLook(dx: number, dy: number) {
            looks.push([dx, dy]);
          },
          adjustSpeed(n: number) {
            speeds.push(n);
          },
        },
        sim: {
          send(msg: unknown) {
            sent.push(msg);
          },
          on: () => () => {},
        },
      } as unknown as App;
      return { app, sent, moves, looks, speeds };
    }

    it('boots playback on localhost after app.started, wires anchor + inputs + accessible pill, and cleans up', async () => {
      vi.useFakeTimers();
      const { encoded } = makeEncodedSampleTrace();
      let resolveStart!: (ok: boolean) => void;
      const started = new Promise<boolean>((r) => {
        resolveStart = r;
      });
      const stub = makeStubApp({ dev: false, started });
      const doc = makeFakeDoc();
      const ctrl = attachCrashReplay(stub.app, {
        hostname: 'localhost',
        search: `?flags=crash-replay&replay=${encoded}`,
        doc,
        tickHz: 60,
        target: new EventTarget(),
      });

      expect(ctrl.player).toBeDefined();
      expect(ctrl.player?.state().status).toBe('idle');
      expect(doc.getElementById(CRASH_REPLAY_PILL_STYLE_ID)?.textContent).toBe(
        CRASH_REPLAY_PILL_CSS,
      );
      expect(CRASH_REPLAY_PILL_CSS).toContain('var(--aw-z-hud-pill, 15)');
      expect(CRASH_REPLAY_PILL_CSS).toContain('.aw-clean');
      expect(CRASH_REPLAY_PILL_CSS).toContain('prefers-reduced-motion');
      expect(CRASH_REPLAY_PILL_CSS).toContain('forced-colors');
      expect(CRASH_REPLAY_PILL_CSS).toContain('min-width: 44px; min-height: 44px;');

      const pill = doc.body.children[0];
      expect(pill).toBeDefined();
      if (!pill) return;
      expect(pill.className).toBe('aw-crash-replay-bar');
      expect(pill.attributes.role).toBe('status');

      resolveStart(true);
      await Promise.resolve();
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(20);

      expect(stub.sent.map((m) => (m as { type: string }).type)).toContain('setRing');
      expect(stub.sent.map((m) => (m as { type: string }).type)).toContain('setMode');
      expect(stub.sent.map((m) => (m as { type: string }).type)).toContain('setFlySpeed');
      expect(stub.sent.map((m) => (m as { type: string }).type)).toContain('setTime');
      expect(stub.moves.length).toBeGreaterThan(0);

      const toggleBtn = pill.children[1];
      const dismissBtn = pill.children[2];
      expect(toggleBtn).toBeDefined();
      expect(dismissBtn).toBeDefined();
      if (!toggleBtn || !dismissBtn) return;
      toggleBtn.click();
      expect(ctrl.player?.state().status).toBe('paused');
      expect(toggleBtn.textContent).toBe('Play');
      expect(stub.moves[stub.moves.length - 1]).toEqual([0, 0]);

      toggleBtn.click();
      expect(ctrl.player?.state().status).toBe('playing');
      await vi.advanceTimersByTimeAsync(120);

      expect(ctrl.player?.state().status).toBe('completed');
      expect(stub.looks.length).toBeGreaterThan(0);
      expect(stub.speeds.length).toBeGreaterThan(0);
      expect(toggleBtn.disabled).toBe(true);

      dismissBtn.click();
      expect(doc.body.children).toHaveLength(0);
      expect(doc.getElementById(CRASH_REPLAY_PILL_STYLE_ID)).toBeNull();
      ctrl.stop();
    });

    it('suppresses ?replay= playback on production arcward.app when dev is false', () => {
      const { encoded } = makeEncodedSampleTrace();
      const stub = makeStubApp({ dev: false });
      const doc = makeFakeDoc();
      const ctrl = attachCrashReplay(stub.app, {
        hostname: 'arcward.app',
        search: `?flags=crash-replay&replay=${encoded}`,
        doc,
        target: new EventTarget(),
      });
      expect(ctrl.player).toBeUndefined();
      expect(stub.sent).toEqual([]);
      expect(doc.body.children).toHaveLength(0);
      ctrl.stop();
    });

    it('surfaces invalid ?replay= payload in status pill without crashing and removes DOM on stop()', () => {
      const stub = makeStubApp({ dev: true });
      const doc = makeFakeDoc();
      const ctrl = attachCrashReplay(stub.app, {
        hostname: 'localhost',
        search: '?replay=not_a_valid_trace_payload',
        doc,
        target: new EventTarget(),
      });
      expect(ctrl.player?.state().status).toBe('error');
      const pill = doc.body.children[0];
      expect(pill?.children[0]?.textContent).toContain('Replay error:');
      ctrl.stop();
      expect(doc.body.children).toHaveLength(0);
      expect(doc.getElementById(CRASH_REPLAY_PILL_STYLE_ID)).toBeNull();
    });
  });
});
