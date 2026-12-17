// Lazy-loaded input bridge: keep capture and the keyboard presets off bare `/` preloads.
import { ACTIONS, type Action, type Bindings, startInput as capture } from '@arcward/input';
import { watchKeyboardPreset } from './a11y-settings/keyboard.ts';

export { defaultBindings } from '@arcward/input';

// Match the physical keys advertised by the Accessibility panel.
const presets: Record<'left-hand' | 'right-hand', Partial<Bindings>> = {
  'left-hand': {
    moveForward: ['KeyW'],
    moveLeft: ['KeyA'],
    moveBack: ['KeyS'],
    moveRight: ['KeyD'],
    lookLeft: ['KeyQ'],
    lookRight: ['KeyE'],
    lookUp: ['KeyR'],
    lookDown: ['KeyF'],
    run: ['ShiftLeft', 'ShiftRight'],
    survey: ['KeyG'],
  },
  'right-hand': {
    moveForward: ['KeyI', 'ArrowUp'],
    moveLeft: ['KeyJ', 'ArrowLeft'],
    moveBack: ['KeyK', 'ArrowDown'],
    moveRight: ['KeyL', 'ArrowRight'],
    lookLeft: ['KeyU'],
    lookRight: ['KeyO'],
    lookUp: ['KeyH'],
    lookDown: ['KeyN'],
    run: ['ShiftRight'],
    survey: ['KeyP'],
  },
};

export const startInput: typeof capture = (target, buffer, options) => {
  const input = capture(target, buffer, options);
  if (!target.ownerDocument) return input;
  let base = options.bindings;
  let basePriority: ReadonlySet<string> | undefined;
  let overlay: Partial<Bindings> | undefined;

  // The bindings editor owns the saved base. Replace only the preset's keyboard
  // slots, removing those codes from other actions (e.g. F must not also fly).
  function apply(): void {
    if (!overlay) {
      input.setBindings(base, basePriority);
      return;
    }
    const reserved = new Set(Object.values(overlay).flat());
    const effective: Record<Action, readonly string[]> = { ...base };
    for (const action of ACTIONS) {
      const keys = overlay[action];
      const keep = base[action].filter((code) =>
        keys ? code.startsWith('Pad') || code.startsWith('Mouse') : !reserved.has(code),
      );
      effective[action] = keys ? [...keys, ...keep] : keep;
    }
    // Do not swallow modifier events or interfere with ordinary arrow navigation.
    const priority = new Set(basePriority);
    for (const code of reserved) if (code.startsWith('Key')) priority.add(code);
    input.setBindings(effective, priority);
  }

  const unwatch = watchKeyboardPreset(target.ownerDocument, (preset) => {
    const next = preset === 'standard' ? undefined : presets[preset];
    if (next === overlay) return;
    overlay = next;
    apply();
  });
  return {
    ...input,
    setBindings(bindings, priority) {
      base = bindings;
      basePriority = priority;
      apply();
    },
    stop() {
      unwatch();
      input.stop();
    },
  };
};
