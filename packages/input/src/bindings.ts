// Bindings: which physical keys and mouse buttons drive which action.
// Keys are named by KeyboardEvent.code (physical position), so WASD works on any layout.
// Mouse buttons are named 'Mouse0' (left), 'Mouse1' (middle), 'Mouse2' (right), and so on.
import { INPUT_BUTTONS } from '@arcward/core';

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
] as const;
export type Action = (typeof ACTIONS)[number];

/** Action to the codes bound to it. An action may have several codes; a code may drive several actions. */
export type Bindings = { readonly [A in Action]: readonly string[] };

/** M1 defaults (task `input`): WASD/arrows move, Shift run, Space jump, F fly, E survey, Esc release. */
export const defaultBindings: Bindings = {
  moveForward: ['KeyW', 'ArrowUp'],
  moveBack: ['KeyS', 'ArrowDown'],
  moveLeft: ['KeyA', 'ArrowLeft'],
  moveRight: ['KeyD', 'ArrowRight'],
  run: ['ShiftLeft', 'ShiftRight'],
  jump: ['Space'],
  flyToggle: ['KeyF'],
  survey: ['KeyE'],
  crouch: ['ControlLeft', 'KeyC'],
  releasePointer: ['Escape'],
};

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
};

/** The code for a mouse button, as used in bindings. */
export function mouseCode(button: number): string {
  return `Mouse${button}`;
}

/**
 * Bindings compiled for the hot path: code to a list of action indexes into ACTIONS.
 * Built once per setBindings, so events do one Map lookup and no allocation.
 */
export function compileBindings(b: Bindings): Map<string, number[]> {
  const out = new Map<string, number[]>();
  ACTIONS.forEach((action, i) => {
    for (const code of b[action] ?? []) {
      const list = out.get(code);
      if (list) {
        if (!list.includes(i)) list.push(i);
      } else out.set(code, [i]);
    }
  });
  return out;
}
