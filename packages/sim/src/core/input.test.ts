// Issue #242: discrete InputSnapshot press counters (jumpPresses, flyTogglePresses, surveyPresses).
import { emptyInputState, INPUT_BUTTONS, type InputState } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { system as flySystem } from '../fly/system.ts';
import { createFlatGround, EYE_HEIGHT_M } from '../player/capsule.ts';
import { getPlayerState, system as playerSystem, setPlayerGround } from '../player/system.ts';
import { system as surveySystem } from '../survey/system.ts';
import { discretePressCount } from './input.ts';
import { copyInput, stepWorld } from './sim.ts';
import type { TickInput } from './types.ts';
import { createWorld, setRing } from './world.ts';

const input = (over: Partial<InputState> = {}): InputState => ({ ...emptyInputState(), ...over });

const tickInput = (prev: Partial<InputState>, cur: Partial<InputState>): TickInput => ({
  prev: input(prev),
  cur: input(cur),
  primed: true,
});

describe('copyInput', () => {
  it('copies jumpPresses, flyTogglePresses, and surveyPresses', () => {
    const src = input({
      buttons: INPUT_BUTTONS.run,
      timeMs: 42,
      moveX: 0.5,
      moveY: -0.25,
      lookAccumX: 12,
      lookAccumY: -8,
      wheelAccum: 100,
      jumpPresses: 3,
      flyTogglePresses: 7,
      surveyPresses: 0xffff_ffff,
    });
    const dst = emptyInputState();
    copyInput(src, dst);
    expect(dst).toEqual(src);
  });
});

describe('discretePressCount', () => {
  it('reads wrapping uint32 counter deltas without requiring buttons to remain high', () => {
    expect(
      discretePressCount(
        tickInput({ jumpPresses: 0 }, { jumpPresses: 1 }),
        INPUT_BUTTONS.jump,
        'jumpPresses',
      ),
    ).toBe(1);
    expect(
      discretePressCount(
        tickInput({ flyTogglePresses: 4 }, { flyTogglePresses: 7 }),
        INPUT_BUTTONS.flyToggle,
        'flyTogglePresses',
      ),
    ).toBe(3);
    expect(
      discretePressCount(
        tickInput({ surveyPresses: 0xffff_ffff }, { surveyPresses: 1 }),
        INPUT_BUTTONS.survey,
        'surveyPresses',
      ),
    ).toBe(2);
  });

  it('does not double-count when both counter and button rise on the same tick, and stays zero while held', () => {
    expect(
      discretePressCount(
        tickInput({ buttons: 0, jumpPresses: 0 }, { buttons: INPUT_BUTTONS.jump, jumpPresses: 1 }),
        INPUT_BUTTONS.jump,
        'jumpPresses',
      ),
    ).toBe(1);
    expect(
      discretePressCount(
        tickInput(
          { buttons: INPUT_BUTTONS.jump, jumpPresses: 1 },
          { buttons: INPUT_BUTTONS.jump, jumpPresses: 1 },
        ),
        INPUT_BUTTONS.jump,
        'jumpPresses',
      ),
    ).toBe(0);
  });

  it('detects a release-and-repress between ticks even when the bit is held on both ticks', () => {
    expect(
      discretePressCount(
        tickInput(
          { buttons: INPUT_BUTTONS.jump, jumpPresses: 1 },
          { buttons: INPUT_BUTTONS.jump, jumpPresses: 2 },
        ),
        INPUT_BUTTONS.jump,
        'jumpPresses',
      ),
    ).toBe(1);
  });

  it('falls back to the buttons rising edge when counters are unchanged', () => {
    expect(
      discretePressCount(
        tickInput({ buttons: 0 }, { buttons: INPUT_BUTTONS.survey }),
        INPUT_BUTTONS.survey,
        'surveyPresses',
      ),
    ).toBe(1);
    expect(
      discretePressCount(
        tickInput({ buttons: INPUT_BUTTONS.survey }, { buttons: INPUT_BUTTONS.survey }),
        INPUT_BUTTONS.survey,
        'surveyPresses',
      ),
    ).toBe(0);
  });
});

describe('sim systems consuming discrete press counters', () => {
  const { spec } = ringSpecFromName('discrete-press-counters', presets.orbital);

  it('triggers a walk jump on a sub-tick jumpPresses tap with buttons === 0', () => {
    const w = createWorld();
    setRing(w, spec, { ts0: 0, s: 0, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    setPlayerGround(w, createFlatGround(spec.circumferenceM, 0));
    const consumed = { x: 0, y: 0 };

    // Prime and settle on flat ground.
    stepWorld(w, [playerSystem], input(), consumed);
    stepWorld(w, [playerSystem], input(), consumed);
    expect(getPlayerState(w)?.grounded).toBe(true);

    // Released before the tick fired: buttons is 0, counter advanced 0 -> 1.
    stepWorld(w, [playerSystem], input({ buttons: 0, jumpPresses: 1 }), consumed);
    const after = getPlayerState(w);
    expect(after?.grounded).toBe(false);
    expect(after?.velH).toBeGreaterThan(0);
  });

  it('does not ascend in fly mode when jumpPresses increments with buttons already released', () => {
    const w = createWorld(['fly']);
    setRing(w, spec, { ts0: 0, s: 0, u: 0, h: 100 }, [0, 0]);
    const consumed = { x: 0, y: 0 };

    stepWorld(w, [flySystem], input(), consumed);
    stepWorld(w, [flySystem], input({ buttons: 0, jumpPresses: 1 }), consumed);
    expect(w.view.pos.h).toBe(100);
  });

  it('applies odd/even parity for flyTogglePresses within one tick', () => {
    const w = createWorld();
    setRing(w, spec, { ts0: 0, s: 0, u: 0, h: 10 }, [0, 0]);
    const consumed = { x: 0, y: 0 };

    stepWorld(w, [flySystem], input(), consumed);
    expect(w.view.mode).toBe('walk');

    // Sub-tick single press flips walk -> fly.
    stepWorld(w, [flySystem], input({ flyTogglePresses: 1 }), consumed);
    expect(w.view.mode).toBe('fly');

    // Same-tick double press flips fly -> walk -> fly.
    stepWorld(w, [flySystem], input({ flyTogglePresses: 3 }), consumed);
    expect(w.view.mode).toBe('fly');

    // Same-tick triple press flips fly -> walk.
    stepWorld(w, [flySystem], input({ flyTogglePresses: 6 }), consumed);
    expect(w.view.mode).toBe('walk');
  });

  it('emits one survey message per tick for one or more sub-tick surveyPresses taps', () => {
    const w = createWorld(['fly']);
    setRing(w, spec, { ts0: 10, s: 0, u: 0, h: 5000 }, [0, Math.PI / 4]);
    const consumed = { x: 0, y: 0 };

    stepWorld(w, [surveySystem], input(), consumed);
    expect(w.outbox).toHaveLength(0);

    stepWorld(w, [surveySystem], input({ surveyPresses: 1 }), consumed);
    expect(w.outbox).toHaveLength(1);

    // Multiple taps at the identical tick view emit one survey message.
    w.outbox.length = 0;
    stepWorld(w, [surveySystem], input({ surveyPresses: 3 }), consumed);
    expect(w.outbox).toHaveLength(1);

    // No further advance emits nothing.
    w.outbox.length = 0;
    stepWorld(w, [surveySystem], input({ surveyPresses: 3 }), consumed);
    expect(w.outbox).toHaveLength(0);
  });
});
