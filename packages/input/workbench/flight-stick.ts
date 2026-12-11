// Workbench for task input-flight-stick (design 47): every connected game device, its raw
// axes and buttons, whether it is taken for a flight stick, and the actions its profile
// gives. Open /wb/input/flight-stick.html (`pnpm dev`).
// Dev builds expose `globalThis.__stickWorkbench` so a test can read the mapped actions.
import {
  detectStick,
  emptyStickActions,
  type StickActions,
  type StickDetection,
  stickToActions,
} from '../src/index.ts';

const statusEl = document.getElementById('status') as HTMLElement;
const devicesEl = document.getElementById('devices') as HTMLElement;

interface Card {
  readonly key: string;
  readonly root: HTMLElement;
  readonly detection: StickDetection | null;
  readonly raw: Array<{ fill: HTMLElement; value: HTMLElement }>;
  readonly mapped: Map<string, { fill: HTMLElement; value: HTMLElement }>;
  readonly buttons: HTMLElement[];
  readonly flags: HTMLElement;
  readonly actions: StickActions;
}
const cards = new Map<number, Card>();

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text = '',
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function row(label: string, kind: 'raw' | 'action', centred: boolean) {
  const r = el('div', 'row');
  const bar = el('div', `bar ${kind === 'action' ? 'action' : ''} ${centred ? 'centred' : ''}`);
  const fill = el('i');
  bar.append(fill);
  const value = el('span', '', '0.00');
  r.append(el('span', '', label), bar, value);
  return { r, fill, value };
}

/** Draws -1..1 from the centre, or 0..1 from the left. */
function setBar(
  target: { fill: HTMLElement; value: HTMLElement },
  v: number,
  centred: boolean,
): void {
  const c = Math.min(1, Math.max(centred ? -1 : 0, Number.isFinite(v) ? v : 0));
  if (centred) {
    target.fill.style.left = `${c < 0 ? 50 + c * 50 : 50}%`;
    target.fill.style.width = `${Math.abs(c) * 50}%`;
  } else {
    target.fill.style.left = '0';
    target.fill.style.width = `${c * 100}%`;
  }
  target.value.textContent = Number.isFinite(v) ? v.toFixed(2) : 'n/a';
}

function axisLabel(i: number, d: StickDetection | null): string {
  const p = d?.profile;
  const role =
    p?.roll?.axis === i
      ? 'roll'
      : p?.pitch?.axis === i
        ? 'pitch'
        : p?.yaw?.axis === i
          ? 'yaw'
          : p?.throttle?.axis === i
            ? 'throttle'
            : p?.hatAxis === i
              ? 'hat'
              : '';
  return role ? `axis ${i} (${role})` : `axis ${i}`;
}

function build(pad: Gamepad): Card {
  const detection = detectStick(pad);
  const root = el('section', 'device');
  root.dataset.stick = String(detection !== null);
  root.append(el('h2', '', detection ? detection.name : pad.id));
  root.append(
    el(
      'p',
      'meta',
      detection
        ? `${detection.profile.kind}, ${detection.known ? 'known device' : 'unknown device, layout guessed'} (${detection.key}). ` +
            `${pad.axes.length} axes, ${pad.buttons.length} buttons. Browser id: ${pad.id}`
        : `Not taken for a flight stick (mapping "${pad.mapping || 'none'}", ${pad.axes.length} axes, ${pad.buttons.length} buttons).`,
    ),
  );
  const cols = el('div', 'cols');
  const rawCol = el('div');
  const mapCol = el('div');
  const raw = Array.from(pad.axes, (_, i) => {
    const { r, fill, value } = row(axisLabel(i, detection), 'raw', true);
    rawCol.append(r);
    return { fill, value };
  });
  const mapped = new Map<string, { fill: HTMLElement; value: HTMLElement }>();
  if (detection) {
    for (const name of ['roll', 'pitch', 'yaw', 'throttle'] as const) {
      const { r, fill, value } = row(name, 'action', name !== 'throttle');
      mapCol.append(r);
      mapped.set(name, { fill, value });
    }
  }
  cols.append(rawCol, mapCol);
  const buttonsEl = el('div', 'buttons');
  const buttons = Array.from(pad.buttons, (_, i) => {
    const b = el('b', '', String(i));
    buttonsEl.append(b);
    return b;
  });
  const flags = el('div', 'flags');
  root.append(cols, buttonsEl, flags);
  devicesEl.append(root);
  return {
    key: pad.id,
    root,
    detection,
    raw,
    mapped,
    buttons,
    flags,
    actions: emptyStickActions(),
  };
}

function frame(): void {
  const pads = navigator.getGamepads?.() ?? [];
  const seen = new Set<number>();
  let sticks = 0;
  for (const pad of pads) {
    if (!pad?.connected) continue;
    seen.add(pad.index);
    let card = cards.get(pad.index);
    if (card && (card.key !== pad.id || card.raw.length !== pad.axes.length)) {
      card.root.remove();
      card = undefined;
    }
    if (!card) {
      card = build(pad);
      cards.set(pad.index, card);
    }
    pad.axes.forEach((v, i) => {
      const target = card.raw[i];
      if (target) setBar(target, v, true);
    });
    pad.buttons.forEach((b, i) => {
      card.buttons[i]?.classList.toggle('down', b.pressed);
    });
    if (card.detection) {
      sticks++;
      const a = stickToActions(pad, card.detection.profile, card.actions);
      for (const name of ['roll', 'pitch', 'yaw'] as const) {
        const target = card.mapped.get(name);
        if (target) setBar(target, a[name], true);
      }
      const t = card.mapped.get('throttle');
      if (t) {
        setBar(t, a.throttle, false);
        if (!a.hasThrottle) t.value.textContent = 'none';
      }
      const on = [
        a.boost ? 'boost' : '',
        a.ascend ? 'ascend' : '',
        a.descend ? 'descend' : '',
        a.hatX || a.hatY ? `hat ${a.hatX},${a.hatY}` : '',
      ].filter(Boolean);
      card.flags.textContent = on.length ? `Held: ${on.join(', ')}` : 'Held: nothing';
    }
  }
  for (const [index, card] of cards) {
    if (!seen.has(index)) {
      card.root.remove();
      cards.delete(index);
    }
  }
  statusEl.textContent =
    seen.size === 0
      ? 'Waiting for a device. Press a button on it.'
      : `${seen.size} device${seen.size === 1 ? '' : 's'}, ${sticks} taken for a flight stick or throttle.`;
  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);
(globalThis as { __stickWorkbench?: unknown }).__stickWorkbench = {
  devices: () =>
    [...cards.values()].map((c) => ({
      name: c.detection?.name ?? c.key,
      stick: c.detection !== null,
      known: c.detection?.known ?? false,
      actions: { ...c.actions },
    })),
};
