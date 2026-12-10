// Bindings: which physical keys and mouse buttons drive which action.
// Keys are named by KeyboardEvent.code (physical position), so WASD works on any layout.
// Mouse buttons are named 'Mouse0' (left), 'Mouse1' (middle), 'Mouse2' (right), and so on.
// Gamepad buttons are named 'Pad0'..'Pad16' by their standard-mapping index (see PAD).
import { INPUT_BUTTONS } from '@arcward/core';
import { PAD, padCode } from './gamepad.ts';

/** Every action this package can drive. Axes first, then buttons, then local commands. */
export const ACTIONS = [
  'moveForward',
  'moveBack',
  'moveLeft',
  'moveRight',
  'run',
  'jump',
  'flyToggle',
  'survey',
  'crouch',
  'releasePointer',
  'speedUp',
  'speedDown',
  'lookUp',
  'lookDown',
  'lookLeft',
  'lookRight',
  'togglePointerLock',
  'holdReleasePointer',
] as const;
export type Action = (typeof ACTIONS)[number];

/** Action to the codes bound to it. An action may have several codes; a code may drive several actions. */
export type Bindings = { readonly [A in Action]: readonly string[] };

/**
 * M1 defaults (task `input`): WASD/arrows move, Shift run, Space jump, F fly, E survey,
 * Esc release, wheel or `[`/`]` (`-`/`=`) fly speed. Gamepad: left stick move, right stick
 * look, A jump, left stick click run, B crouch, X survey, Y fly, d-pad up/down fly speed.
 */
export const defaultBindings: Bindings = {
  moveForward: ['KeyW', 'ArrowUp'],
  moveBack: ['KeyS', 'ArrowDown'],
  moveLeft: ['KeyA', 'ArrowLeft'],
  moveRight: ['KeyD', 'ArrowRight'],
  run: ['ShiftLeft', 'ShiftRight', padCode(PAD.leftStick), padCode(PAD.rt)],
  jump: ['Space', padCode(PAD.a)],
  flyToggle: ['KeyF', padCode(PAD.y)],
  survey: ['KeyE', padCode(PAD.x)],
  crouch: ['ControlLeft', 'KeyC', padCode(PAD.b), padCode(PAD.lt)],
  releasePointer: ['Escape'],
  speedUp: ['BracketRight', 'Equal', padCode(PAD.up)],
  speedDown: ['BracketLeft', 'Minus', padCode(PAD.down)],
  lookUp: [],
  lookDown: [],
  lookLeft: [],
  lookRight: [],
  togglePointerLock: ['Tab'],
  holdReleasePointer: ['AltLeft', 'AltRight'],
};

/**
 * Keyboard-only preset (design 30, task `input-touch-and-drag-look`): the same as
 * `defaultBindings`, except the arrow keys turn the view instead of moving, so W A S D
 * plus the arrows explore everything with no mouse.
 */
export const keyboardLookBindings: Bindings = {
  ...defaultBindings,
  moveForward: ['KeyW'],
  moveBack: ['KeyS'],
  moveLeft: ['KeyA'],
  moveRight: ['KeyD'],
  lookUp: ['ArrowUp'],
  lookDown: ['ArrowDown'],
  lookLeft: ['ArrowLeft'],
  lookRight: ['ArrowRight'],
};

/** Buttons that on-screen controls can press, through `InputHandle.setVirtualAction`. */
export type VirtualAction = 'survey' | 'jump' | 'flyToggle' | 'crouch' | 'run';

/** The code each virtual action is pressed under, so it never cancels a held physical key. */
export const VIRTUAL_CODES: Readonly<Record<VirtualAction, string>> = {
  survey: 'VirtualSurvey',
  jump: 'VirtualJump',
  flyToggle: 'VirtualFlyToggle',
  crouch: 'VirtualCrouch',
  run: 'VirtualRun',
};

/** How far one speedUp/speedDown press moves wheelAccum: one ordinary wheel notch. */
export const SPEED_STEP = 100;

/** The snapshot button bit each button action sets. Axis and local actions set none. */
export const ACTION_BUTTON_BITS: Readonly<Record<Action, number>> = {
  moveForward: 0,
  moveBack: 0,
  moveLeft: 0,
  moveRight: 0,
  run: INPUT_BUTTONS.run,
  jump: INPUT_BUTTONS.jump,
  flyToggle: INPUT_BUTTONS.flyToggle,
  survey: INPUT_BUTTONS.survey,
  crouch: INPUT_BUTTONS.crouch,
  releasePointer: 0,
  speedUp: 0,
  speedDown: 0,
  lookUp: 0,
  lookDown: 0,
  lookLeft: 0,
  lookRight: 0,
  togglePointerLock: 0,
  holdReleasePointer: 0,
};

/** The code for a mouse button, as used in bindings. */
export function mouseCode(button: number): string {
  if (typeof button !== 'number' || !Number.isSafeInteger(button) || button < 0) return '';
  return `Mouse${button}`;
}

/**
 * Bindings compiled for the hot path: code to a list of action indexes into ACTIONS.
 * Built once per setBindings, so events do one Map lookup and no allocation.
 */
export function compileBindings(b: Bindings): Map<string, number[]> {
  const out = new Map<string, number[]>();
  const src = b && typeof b === 'object' && !Array.isArray(b) ? b : ({} as Bindings);
  ACTIONS.forEach((action, i) => {
    const virtual = Object.hasOwn(VIRTUAL_CODES, action)
      ? VIRTUAL_CODES[action as VirtualAction]
      : undefined;
    const raw = Object.hasOwn(src, action) ? src[action] : undefined;
    const bound = Array.isArray(raw) ? raw : [];
    const codes = virtual ? [...bound, virtual] : bound;
    for (const code of codes) {
      if (typeof code !== 'string' || code.length === 0) continue;
      const list = out.get(code);
      if (list) {
        if (!list.includes(i)) list.push(i);
      } else out.set(code, [i]);
    }
  });
  return out;
}
