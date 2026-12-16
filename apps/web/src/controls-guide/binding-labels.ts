import {
  type Action,
  type BindingDeviceGroup,
  type Bindings,
  bindingDeviceGroup,
  classifyBindingDevice,
  defaultBindings,
  formatBindingCode,
} from '@arcward/input';

function codesInGroup(list: readonly string[], group: BindingDeviceGroup): string[] {
  const out: string[] = [];
  for (const code of list) {
    const dev = classifyBindingDevice(code);
    if (dev !== 'unknown' && bindingDeviceGroup(dev) === group) {
      out.push(code);
    }
  }
  return out;
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function customGroupDisplay(
  customBindings: Bindings | null | undefined,
  action: Action,
  group: BindingDeviceGroup,
): string | null {
  if (!customBindings) return null;
  const cur = codesInGroup(customBindings[action], group);
  const def = codesInGroup(defaultBindings[action], group);
  if (sameList(cur, def)) return null;
  return cur.length > 0 ? cur.map((c) => formatBindingCode(c)).join(' · ') : 'Unbound';
}

export function customMovementDisplay(customBindings: Bindings | null | undefined): string | null {
  if (!customBindings) return null;
  const dirs: readonly Action[] = ['moveForward', 'moveLeft', 'moveBack', 'moveRight'];
  let changed = false;
  const labels: string[] = [];
  for (const action of dirs) {
    const cur = codesInGroup(customBindings[action], 'pointer-key');
    const def = codesInGroup(defaultBindings[action], 'pointer-key');
    if (!sameList(cur, def)) changed = true;
    labels.push(cur[0] ? formatBindingCode(cur[0]) : '—');
  }
  return changed ? labels.join(' ') : null;
}
