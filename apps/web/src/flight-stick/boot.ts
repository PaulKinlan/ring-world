// ?flags=flight-stick (task web-flight-stick, design 47, idea W7): a connected flight
// stick or throttle flies the Flycycle and the Ship, and the controls guide (?) gains a
// "Flight stick" section with live axis bars, an axis chooser and invert toggles.
//
// Nothing runs until a stick is there: the browser's `gamepadconnected` event (or a stick
// already present at start) begins a per-frame read, which ends when the last stick goes.
// The stick feeds the same input every device does (see mapping.ts), and only while a
// Flycycle or Ship is being flown, so it never moves the player on foot.
import {
  applyStickOverride,
  detectStick,
  emptyStickActions,
  type InputHandle,
  mergeStickActions,
  type StickActions,
  type StickDetection,
  type StickOverride,
  type StickOverrides,
  type StickProfile,
  type StickSnapshot,
  sanitizeStickOverride,
  stickToActions,
  type VirtualAction,
} from '@arcward/input';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { readLatestCraftTelemetry } from '../craft/bridge.ts';
import { emptyStickFlightInput, stickFlightInput } from './mapping.ts';
import { loadStickOverrides, saveStickOverrides } from './store.ts';
import { acquireFlightStickStyle } from './style.ts';

/** The controls guide's dialog (apps/web/src/controls-guide). */
const GUIDE_DIALOG_SELECTOR = 'dialog.aw-cg-dialog';
const ROLES = ['roll', 'pitch', 'yaw', 'throttle'] as const;
type Role = (typeof ROLES)[number];
const ROLE_LABEL: Readonly<Record<Role, string>> = {
  roll: 'Left / right',
  pitch: 'Nose',
  yaw: 'Twist',
  throttle: 'Throttle',
};

export interface FlightStickDevice {
  readonly key: string;
  readonly name: string;
  readonly known: boolean;
  readonly profile: StickProfile;
}

export interface FlightStickController {
  /** Sticks and throttles connected now. */
  readonly devices: readonly FlightStickDevice[];
  /** True while the stick is feeding the game (a stick is there and a craft is flown). */
  readonly flying: boolean;
  /** The section shown in the controls guide. */
  readonly section: HTMLElement;
  /** Reads the sticks once. Runs by itself each frame while one is connected. */
  poll(timeMs?: number): void;
  stop(): void;
}

export interface AttachFlightStickOptions {
  doc?: Document;
  win?: Window;
  /** Default `navigator.getGamepads`. */
  getGamepads?: () => ArrayLike<StickSnapshot | null>;
  /** Where overrides are kept. Default localStorage; null for none. */
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  /** Read each frame while a stick is connected. Default true; tests call `poll`. */
  autoPoll?: boolean;
  /** True while a Flycycle or Ship is being flown. Default: the craft telemetry. */
  isFlying?: () => boolean;
}

interface Row {
  readonly fill: HTMLElement;
  readonly value: HTMLElement;
  readonly select: HTMLSelectElement;
  readonly invert: HTMLInputElement;
}

interface Held {
  readonly index: number;
  readonly id: string;
  readonly axes: number;
  readonly detection: StickDetection;
  profile: StickProfile;
  readonly actions: StickActions;
  rows?: Map<Role, Row>;
  reset?: HTMLButtonElement;
}

type AppLike = Pick<App, 'input'>;

export function attachFlightStick(
  app: AppLike,
  options: AttachFlightStickOptions = {},
): FlightStickController {
  const doc = options.doc ?? document;
  const win = options.win ?? window;
  const getGamepads =
    options.getGamepads ??
    ((): ArrayLike<StickSnapshot | null> => {
      try {
        return typeof navigator.getGamepads === 'function' ? navigator.getGamepads() : [];
      } catch {
        return [];
      }
    });
  const isFlying =
    options.isFlying ??
    ((): boolean => {
      const t = readLatestCraftTelemetry(app as App);
      return Boolean(t?.mounted) && (t?.tier === 'flycycle' || t?.tier === 'ship');
    });
  const autoPoll = options.autoPoll !== false;
  const releaseStyle = acquireFlightStickStyle(doc);

  let overrides: Record<string, StickOverride> = { ...loadStickOverrides(options.storage) };
  const held = new Map<number, Held>();
  const merged = emptyStickActions();
  const flight = emptyStickFlightInput();
  const reported = new Set<string>();
  const pressed: Record<'run' | 'jump' | 'crouch', boolean> = {
    run: false,
    jump: false,
    crouch: false,
  };
  let stopped = false;
  let flying = false;
  let raf = 0;
  let lastMs = -1;

  // --- the section in the controls guide ---------------------------------------------------
  const section = doc.createElement('section');
  section.className = 'aw-fs-section';
  section.setAttribute('data-group', 'flight-stick');
  const heading = doc.createElement('h3');
  heading.textContent = 'Flight stick';
  const status = doc.createElement('p');
  status.className = 'aw-fs-status';
  status.setAttribute('role', 'status');
  const list = doc.createElement('div');
  const hint = doc.createElement('p');
  hint.className = 'aw-fs-hint';
  hint.textContent =
    'On a Flycycle or Ship: the throttle lever sets forward speed, twist turns, the stick slides sideways (or turns, with no twist) and raises or lowers the nose, the trigger boosts, and the hat climbs and descends. The keyboard still works alongside.';
  section.append(heading, status, list, hint);

  const guideDialog = (): HTMLDialogElement | null =>
    doc.querySelector<HTMLDialogElement>(GUIDE_DIALOG_SELECTOR);
  const placeSection = (): void => {
    const dlg = guideDialog();
    if (dlg && section.parentElement !== dlg) dlg.append(section);
  };
  const guideOpen = (): boolean => section.isConnected && guideDialog()?.open === true;

  const setOverride = (h: Held, change: (o: Record<string, unknown>) => void): void => {
    const next: Record<string, unknown> = { ...(overrides[h.detection.key] ?? {}) };
    change(next);
    // Keep only what is valid, exactly as it would be read back from storage.
    overrides = { ...overrides, [h.detection.key]: sanitizeStickOverride(next) };
    saveStickOverrides(overrides as StickOverrides, options.storage);
    h.profile = applyStickOverride(h.detection.profile, overrides[h.detection.key]);
    syncRows(h);
  };

  const syncRows = (h: Held): void => {
    if (!h.rows) return;
    for (const role of ROLES) {
      const row = h.rows.get(role);
      if (!row) continue;
      const map = h.profile[role];
      row.select.value = map ? String(map.axis) : '';
      row.invert.checked = map?.invert === true;
      row.invert.disabled = !map;
    }
    if (h.reset) h.reset.hidden = overrides[h.detection.key] === undefined;
  };

  const buildDevice = (h: Held): HTMLElement => {
    const box = doc.createElement('div');
    box.className = 'aw-fs-device';
    box.setAttribute('data-device', h.detection.key);
    const name = doc.createElement('span');
    name.className = 'aw-fs-name';
    name.textContent = h.detection.name;
    const meta = doc.createElement('span');
    meta.className = 'aw-fs-meta';
    meta.textContent = h.detection.known
      ? `Recognised ${h.detection.profile.kind}. ${h.axes} axes.`
      : `Not a model we know, so the layout is a guess from its ${h.axes} axes. If a bar moves with the wrong control, pick the right axis.`;
    box.append(name, meta);
    h.rows = new Map();
    for (const role of ROLES) {
      const row = doc.createElement('div');
      row.className = 'aw-fs-row';
      row.setAttribute('data-role', role);
      const label = doc.createElement('span');
      label.textContent = ROLE_LABEL[role];
      const bar = doc.createElement('div');
      bar.className = 'aw-fs-bar';
      bar.setAttribute('data-centred', String(role !== 'throttle'));
      const fill = doc.createElement('i');
      bar.append(fill);
      const value = doc.createElement('span');
      value.className = 'aw-fs-value';
      const select = doc.createElement('select');
      select.setAttribute('aria-label', `${ROLE_LABEL[role]}: which axis of ${h.detection.name}`);
      if (role === 'yaw' || role === 'throttle') {
        const none = doc.createElement('option');
        none.value = '';
        none.textContent = 'None';
        select.append(none);
      }
      for (let i = 0; i < h.axes; i++) {
        const opt = doc.createElement('option');
        opt.value = String(i);
        opt.textContent = `Axis ${i}`;
        select.append(opt);
      }
      select.addEventListener('change', () => {
        if (stopped) return;
        const axis = select.value === '' ? null : Number(select.value);
        setOverride(h, (o) => {
          const prev = (o[role] ?? {}) as Record<string, unknown>;
          o[role] = axis === null ? null : { ...prev, axis };
        });
        obs.event('flight-stick.remap', { role, known: h.detection.known });
      });
      const invertLabel = doc.createElement('label');
      const invert = doc.createElement('input');
      invert.type = 'checkbox';
      invert.setAttribute(
        'aria-label',
        `Invert ${ROLE_LABEL[role].toLowerCase()} on ${h.detection.name}`,
      );
      invert.addEventListener('change', () => {
        if (stopped) return;
        const map = h.profile[role];
        if (!map) return;
        setOverride(h, (o) => {
          const prev = (o[role] ?? {}) as Record<string, unknown>;
          o[role] = { ...prev, axis: map.axis, invert: invert.checked };
        });
        obs.event('flight-stick.invert', { role, on: invert.checked });
      });
      invertLabel.append(invert, doc.createTextNode('Invert'));
      row.append(label, bar, value, select, invertLabel);
      box.append(row);
      h.rows.set(role, { fill, value, select, invert });
    }
    const reset = doc.createElement('button');
    reset.type = 'button';
    reset.className = 'aw-fs-reset';
    reset.textContent = 'Reset this stick';
    reset.addEventListener('click', () => {
      if (stopped) return;
      const { [h.detection.key]: _gone, ...rest } = overrides;
      overrides = rest;
      saveStickOverrides(overrides as StickOverrides, options.storage);
      h.profile = h.detection.profile;
      syncRows(h);
    });
    h.reset = reset;
    box.append(reset);
    syncRows(h);
    return box;
  };

  const renderList = (): void => {
    list.replaceChildren(...[...held.values()].map(buildDevice));
    status.textContent =
      held.size === 0
        ? 'No flight stick found. Plug one in and press any button on it: browsers hide game devices until then.'
        : flying
          ? 'Flying from the stick.'
          : 'Stick ready. It takes over when you are on a Flycycle or Ship.';
  };

  const drawBars = (h: Held): void => {
    if (!h.rows) return;
    for (const role of ROLES) {
      const row = h.rows.get(role);
      if (!row) continue;
      if (role === 'throttle') {
        const t = h.actions.hasThrottle ? h.actions.throttle : 0;
        row.fill.style.left = '0';
        row.fill.style.width = `${t * 100}%`;
        row.value.textContent = h.actions.hasThrottle ? `${Math.round(t * 100)}%` : 'none';
      } else {
        const v = h.actions[role];
        row.fill.style.left = `${v < 0 ? 50 + v * 50 : 50}%`;
        row.fill.style.width = `${Math.abs(v) * 50}%`;
        row.value.textContent = h.profile[role] ? v.toFixed(2) : 'none';
      }
    }
  };

  // --- feeding the game ---------------------------------------------------------------------
  const press = (
    input: InputHandle,
    action: VirtualAction & keyof typeof pressed,
    down: boolean,
    t: number,
  ): void => {
    if (pressed[action] === down) return;
    pressed[action] = down;
    input.setVirtualAction(action, down, t);
  };

  const letGo = (t: number): void => {
    const input = app.input;
    if (input) {
      input.setExternalMove(0, 0, t);
      press(input, 'run', false, t);
      press(input, 'jump', false, t);
      press(input, 'crouch', false, t);
    } else {
      pressed.run = pressed.jump = pressed.crouch = false;
    }
    if (flying) {
      flying = false;
      if (held.size > 0 || section.isConnected) renderList();
    }
  };

  const scan = (): boolean => {
    let pads: ArrayLike<StickSnapshot | null>;
    try {
      pads = getGamepads() ?? [];
    } catch {
      pads = [];
    }
    let changed = false;
    const seen = new Set<number>();
    const n = Math.min(typeof pads.length === 'number' ? pads.length : 0, 16);
    for (let i = 0; i < n; i++) {
      const pad = pads[i];
      if (!pad) continue;
      const have = held.get(i);
      if (have && have.id === pad.id && have.axes === pad.axes.length && pad.connected !== false) {
        seen.add(i);
        stickToActions(pad, have.profile, have.actions);
        continue;
      }
      const detection = detectStick(pad);
      if (!detection) continue;
      seen.add(i);
      const h: Held = {
        index: i,
        id: pad.id,
        axes: pad.axes.length,
        detection,
        profile: applyStickOverride(detection.profile, overrides[detection.key]),
        actions: emptyStickActions(),
      };
      stickToActions(pad, h.profile, h.actions);
      held.set(i, h);
      changed = true;
      if (!reported.has(detection.key)) {
        reported.add(detection.key);
        obs.event('flight-stick.connected', {
          kind: detection.profile.kind,
          known: detection.known,
          axes: h.axes,
          ...(detection.known ? { model: detection.key } : {}),
        });
      }
    }
    for (const index of [...held.keys()]) {
      if (!seen.has(index)) {
        held.delete(index);
        changed = true;
      }
    }
    return changed;
  };

  const poll = (timeMs = performance.now()): void => {
    if (stopped) return;
    const t = Number.isFinite(timeMs) ? timeMs : performance.now();
    const changed = scan();
    if (changed) renderList();
    if (held.size === 0) {
      letGo(t);
      lastMs = -1;
      return;
    }
    const dtMs = lastMs < 0 ? 0 : t - lastMs;
    lastMs = t;

    Object.assign(merged, emptyStickActions());
    let hasYaw = false;
    for (const h of held.values()) {
      mergeStickActions(merged, h.actions);
      if (h.profile.yaw) hasYaw = true;
    }
    const open = guideOpen();
    if (open) for (const h of held.values()) drawBars(h);

    const input = app.input;
    // A dialog over the game (this guide included) or a hidden page: hands off.
    const active =
      input !== undefined &&
      doc.visibilityState !== 'hidden' &&
      doc.querySelector('dialog[open]') === null &&
      isFlying();
    if (!active || !input) {
      letGo(t);
      return;
    }
    stickFlightInput(merged, { hasYaw, dtMs }, flight);
    input.setExternalMove(flight.moveX, flight.moveY, t);
    if (flight.lookDx !== 0 || flight.lookDy !== 0) input.addLook(flight.lookDx, flight.lookDy, t);
    press(input, 'run', flight.boost, t);
    press(input, 'jump', flight.ascend, t);
    press(input, 'crouch', flight.descend, t);
    if (!flying) {
      flying = true;
      renderList();
      obs.event('flight-stick.flying', { devices: held.size });
    }
  };

  const frame = (t: number): void => {
    raf = 0;
    if (stopped) return;
    poll(t);
    if (held.size > 0) raf = win.requestAnimationFrame(frame);
  };
  const wake = (): void => {
    if (stopped) return;
    if (!autoPoll) return;
    if (raf === 0) raf = win.requestAnimationFrame(frame);
  };
  const onDisconnect = (): void => {
    if (!stopped && raf === 0) poll();
  };
  win.addEventListener('gamepadconnected', wake);
  win.addEventListener('gamepaddisconnected', onDisconnect);

  // The guide's dialog is made when the player first opens the guide: join it then.
  const observer =
    typeof MutationObserver === 'function'
      ? new MutationObserver(() => {
          if (!stopped) placeSection();
        })
      : undefined;
  observer?.observe(doc.body, { childList: true });
  placeSection();
  renderList();
  // A stick already pressed before the page loaded is listed straight away.
  if (scan()) {
    renderList();
    wake();
  }

  return {
    get devices() {
      return [...held.values()].map((h) => ({
        key: h.detection.key,
        name: h.detection.name,
        known: h.detection.known,
        profile: h.profile,
      }));
    },
    get flying() {
      return flying;
    },
    section,
    poll,
    stop() {
      if (stopped) return;
      letGo(performance.now());
      stopped = true;
      if (raf !== 0) win.cancelAnimationFrame(raf);
      raf = 0;
      win.removeEventListener('gamepadconnected', wake);
      win.removeEventListener('gamepaddisconnected', onDisconnect);
      observer?.disconnect();
      held.clear();
      section.remove();
      releaseStyle();
    },
  };
}
