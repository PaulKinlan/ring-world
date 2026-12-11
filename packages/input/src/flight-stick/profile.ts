// Flight stick and throttle profiles on the Gamepad path (task input-flight-stick,
// design 47). A flight stick shows up through the Gamepad API like a pad does, but with an
// empty `mapping`: the browser does not know which axis is which, so the game's pad code
// (standard mapping only) ignores it. This file recognises such a device and says which
// axis is roll, pitch, yaw twist and throttle, with dead zones and response curves.
//
// Axis numbers are Chrome's. Chrome numbers a non-standard device's axes by what the
// device declares each one to be (X is 0, Y 1, Z 2, Rx 3, Ry 4, Rz 5, slider 6, dial 7,
// wheel 8, hat switch 9), not by the order they appear, so a twist grip that reports as Rz
// is axis 5 on every stick. The known-device table and the fallback guess both rest on
// that. No real device has confirmed them yet (see the log): the per-device override
// below is how a player, or a tester with the hardware, corrects a wrong guess.

/** The parts of a `Gamepad` that are read. A real `Gamepad` fits; so does a recording. */
export interface StickSnapshot {
  readonly id: string;
  readonly mapping?: string;
  readonly connected?: boolean;
  readonly axes: ArrayLike<number>;
  readonly buttons: ArrayLike<
    { readonly pressed?: boolean; readonly value?: number } | null | undefined
  >;
}

/** A centred, sprung axis: roll, pitch or yaw. */
export interface StickAxis {
  /** Index into `Gamepad.axes`. */
  readonly axis: number;
  readonly invert: boolean;
  /** 0..0.9: travel around the centre that reads as zero. */
  readonly deadZone: number;
  /** Response exponent: 1 linear, above 1 finer near the centre. */
  readonly curve: number;
}

/** The throttle: an absolute lever that stays where it is put, not a spring. */
export interface StickThrottle {
  readonly axis: number;
  /**
   * False: the axis reads -1 with the lever fully forward, as most throttles and the
   * slider on most sticks do. True for the few that read +1 fully forward.
   */
  readonly invert: boolean;
  /** 0..0.4: travel at each end that reads as fully off or fully on. */
  readonly endZone: number;
}

export type StickKind = 'stick' | 'throttle' | 'hotas';

export interface StickProfile {
  readonly kind: StickKind;
  readonly roll: StickAxis | null;
  readonly pitch: StickAxis | null;
  readonly yaw: StickAxis | null;
  readonly throttle: StickThrottle | null;
  /** Axis the hat switch reports on (9 in Chrome), or null. */
  readonly hatAxis: number | null;
  /** Button indexes. Any one held counts. */
  readonly boost: readonly number[];
  readonly ascend: readonly number[];
  readonly descend: readonly number[];
}

/**
 * What a player changed for one device, as the bindings UI stores it: only the fields
 * that differ from the detected profile. `null` for yaw or throttle means "this device
 * has none".
 */
export interface StickOverride {
  readonly roll?: Partial<StickAxis>;
  readonly pitch?: Partial<StickAxis>;
  readonly yaw?: Partial<StickAxis> | null;
  readonly throttle?: Partial<StickThrottle> | null;
  readonly hatAxis?: number | null;
  readonly boost?: readonly number[];
  readonly ascend?: readonly number[];
  readonly descend?: readonly number[];
}

/** Overrides by device key (`StickDetection.key`), the shape to keep in storage. */
export type StickOverrides = { readonly [deviceKey: string]: StickOverride };

export interface StickDetection {
  /** Stable key for this model: 'vendor:product' in hex when the id gives it, else a name. */
  readonly key: string;
  /** A name to show: the known device's, or the id with the codes trimmed off. */
  readonly name: string;
  /** True when the device is in the known table. */
  readonly known: boolean;
  readonly profile: StickProfile;
}

export const STICK_DEAD_ZONE = 0.06;
export const STICK_CURVE = 1.6;
export const TWIST_DEAD_ZONE = 0.12;
export const TWIST_CURVE = 1.8;
export const THROTTLE_END_ZONE = 0.03;
export const MAX_STICK_AXIS = 31;
export const MAX_STICK_BUTTON = 63;

const sprung = (axis: number, deadZone = STICK_DEAD_ZONE, curve = STICK_CURVE): StickAxis => ({
  axis,
  invert: false,
  deadZone,
  curve,
});
const twist = (axis: number): StickAxis => sprung(axis, TWIST_DEAD_ZONE, TWIST_CURVE);
const lever = (axis: number): StickThrottle => ({
  axis,
  invert: false,
  endZone: THROTTLE_END_ZONE,
});

/** The default profile: a twist stick with a throttle slider, as Chrome numbers one. */
export const DEFAULT_STICK_PROFILE: StickProfile = {
  kind: 'stick',
  roll: sprung(0),
  pitch: sprung(1),
  yaw: twist(5),
  throttle: lever(6),
  hatAxis: 9,
  boost: [0],
  ascend: [4],
  descend: [2],
};

interface KnownStick {
  readonly name: string;
  readonly profile: StickProfile;
}

/** Known devices by USB 'vendor:product'. Small on purpose; the fallback covers the rest. */
const KNOWN_STICKS: ReadonlyMap<string, KnownStick> = new Map([
  ['046d:c215', { name: 'Logitech Extreme 3D Pro', profile: DEFAULT_STICK_PROFILE }],
  ['044f:b10a', { name: 'Thrustmaster T.16000M', profile: DEFAULT_STICK_PROFILE }],
  [
    '044f:b108',
    {
      name: 'Thrustmaster T.Flight Hotas X',
      // Stick and throttle in one: the big lever is Z, the twist Rz, the rocker a slider.
      profile: { ...DEFAULT_STICK_PROFILE, kind: 'hotas', throttle: lever(2) },
    },
  ],
  [
    '044f:b687',
    {
      name: 'Thrustmaster TWCS Throttle',
      // A throttle by itself: only the lever is mapped; its mini stick and paddles are not.
      profile: {
        kind: 'throttle',
        roll: null,
        pitch: null,
        yaw: null,
        throttle: lever(2),
        hatAxis: null,
        boost: [],
        ascend: [],
        descend: [],
      },
    },
  ],
]);

/** The known devices, for a help page or a test. */
export function knownSticks(): ReadonlyArray<{ key: string; name: string; kind: StickKind }> {
  return [...KNOWN_STICKS].map(([key, v]) => ({ key, name: v.name, kind: v.profile.kind }));
}

const CHROME_ID = /vendor:\s*([0-9a-f]{4})\s+product:\s*([0-9a-f]{4})/i;
const FIREFOX_ID = /^([0-9a-f]{4})-([0-9a-f]{4})-/i;
const STICK_WORDS =
  /stick|flight|hotas|throttle|t\.?\s?16000|warthog|gladiator|gunfighter|rudder|x5[256]\b|airbus|yoke/i;
const NOT_STICK_WORDS = /wheel|racing|pedal|guitar|drum|dance|arcade|fight\s?stick|fightstick/i;

/** 'vendor:product' in lower-case hex from a `Gamepad.id`, or '' when it carries none. */
export function stickVendorProduct(id: unknown): string {
  if (typeof id !== 'string') return '';
  const m = CHROME_ID.exec(id) ?? FIREFOX_ID.exec(id);
  return m ? `${(m[1] as string).toLowerCase()}:${(m[2] as string).toLowerCase()}` : '';
}

function displayName(id: string): string {
  const name = id
    .replace(/\(.*?vendor:.*?\)/i, '')
    .replace(FIREFOX_ID, '')
    .replace(/\s+/g, ' ')
    .trim();
  return name.slice(0, 60) || 'Flight stick';
}

const count = (list: unknown): number => {
  const n = (list as { length?: unknown } | null | undefined)?.length;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};

/** The fallback profile for an unknown device with `axes` axes, by how Chrome numbers them. */
export function guessStickProfile(axes: number, kind: StickKind = 'stick'): StickProfile {
  const n = Number.isFinite(axes) ? Math.max(0, Math.floor(axes)) : 0;
  if (kind === 'throttle') {
    return {
      kind,
      roll: null,
      pitch: null,
      yaw: null,
      // A lone throttle's lever is Z when it has one, else its first axis.
      throttle: lever(n > 2 ? 2 : 0),
      hatAxis: null,
      boost: [],
      ascend: [],
      descend: [],
    };
  }
  let yaw: StickAxis | null = null;
  let throttle: StickThrottle | null = null;
  if (n >= 7) {
    yaw = twist(5);
    throttle = lever(kind === 'hotas' ? 2 : 6);
  } else if (n === 6) {
    yaw = twist(5);
    throttle = lever(2);
  } else if (n >= 4) {
    // Packed in order with no gaps (some drivers do): twist third, throttle fourth.
    yaw = twist(2);
    throttle = lever(3);
  } else if (n === 3) {
    // Three axes: far more often stick plus throttle than stick plus twist.
    throttle = lever(2);
  }
  return {
    kind,
    roll: n >= 1 ? sprung(0) : null,
    pitch: n >= 2 ? sprung(1) : null,
    yaw,
    throttle,
    hatAxis: n >= 10 ? 9 : null,
    boost: [0],
    ascend: [4],
    descend: [2],
  };
}

/**
 * Recognises a flight stick or throttle among the gamepads. Returns null for anything
 * that is not one: a pad with the standard mapping (the game's pad code has it), a wheel,
 * a disconnected or empty entry. A known device gets its own profile; an unknown one is
 * taken for a stick when its name says so or when it has the axes of one, and gets the
 * fallback profile for its axis count.
 */
export function detectStick(gamepad: StickSnapshot | null | undefined): StickDetection | null {
  if (!gamepad || typeof gamepad !== 'object') return null;
  let id: unknown;
  let mapping: unknown;
  let axes = 0;
  let buttons = 0;
  try {
    if (gamepad.connected === false) return null;
    id = gamepad.id;
    mapping = gamepad.mapping;
    axes = count(gamepad.axes);
    buttons = count(gamepad.buttons);
  } catch {
    return null;
  }
  if (typeof id !== 'string') return null;
  if (mapping === 'standard' || mapping === 'xr-standard') return null;

  const vp = stickVendorProduct(id);
  const known = vp ? KNOWN_STICKS.get(vp) : undefined;
  if (known) return { key: vp, name: known.name, known: true, profile: known.profile };

  if (NOT_STICK_WORDS.test(id)) return null;
  const named = STICK_WORDS.test(id);
  // Unnamed: a stick has at least X, Y and one more axis, and a trigger.
  if (!named && (axes < 3 || buttons < 1)) return null;
  if (axes < 1) return null;
  const kind: StickKind = /hotas/i.test(id)
    ? 'hotas'
    : /throttle|quadrant/i.test(id) && !/stick/i.test(id)
      ? 'throttle'
      : 'stick';
  const name = displayName(id);
  return {
    key: vp || name.toLowerCase(),
    name,
    known: false,
    profile: guessStickProfile(axes, kind),
  };
}

// --- overrides ----------------------------------------------------------------------------

const clampNum = (v: unknown, lo: number, hi: number, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
const axisIndex = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_STICK_AXIS ? v : fallback;
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function mergeAxis(
  base: StickAxis | null,
  over: Partial<StickAxis> | null | undefined,
  fallback: StickAxis,
): StickAxis | null {
  if (over === null) return null;
  if (!isRecord(over)) return base;
  const from = base ?? fallback;
  return {
    axis: axisIndex(over.axis, from.axis),
    invert: typeof over.invert === 'boolean' ? over.invert : from.invert,
    deadZone: clampNum(over.deadZone, 0, 0.9, from.deadZone),
    curve: clampNum(over.curve, 0.25, 4, from.curve),
  };
}

function buttonList(raw: unknown, fallback: readonly number[]): readonly number[] {
  if (!Array.isArray(raw)) return fallback;
  const out: number[] = [];
  for (const v of raw) {
    if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_STICK_BUTTON) {
      if (!out.includes(v)) out.push(v);
    }
    if (out.length >= 8) break;
  }
  return out;
}

/**
 * The profile with a player's changes applied. Anything out of range in the override is
 * ignored, so a damaged or hand-edited stored value can never produce a bad profile.
 */
export function applyStickOverride(
  profile: StickProfile,
  override: StickOverride | null | undefined,
): StickProfile {
  if (!isRecord(override)) return profile;
  const o = override as StickOverride;
  let throttle = profile.throttle;
  if (o.throttle === null) throttle = null;
  else if (isRecord(o.throttle)) {
    const from = profile.throttle ?? DEFAULT_STICK_PROFILE.throttle ?? lever(6);
    throttle = {
      axis: axisIndex(o.throttle.axis, from.axis),
      invert: typeof o.throttle.invert === 'boolean' ? o.throttle.invert : from.invert,
      endZone: clampNum(o.throttle.endZone, 0, 0.4, from.endZone),
    };
  }
  return {
    kind: profile.kind,
    roll: mergeAxis(profile.roll, o.roll ?? undefined, sprung(0)),
    pitch: mergeAxis(profile.pitch, o.pitch ?? undefined, sprung(1)),
    yaw: mergeAxis(profile.yaw, o.yaw, twist(5)),
    throttle,
    hatAxis:
      o.hatAxis === null
        ? null
        : o.hatAxis === undefined
          ? profile.hatAxis
          : axisIndex(o.hatAxis, profile.hatAxis ?? 9),
    boost: buttonList(o.boost, profile.boost),
    ascend: buttonList(o.ascend, profile.ascend),
    descend: buttonList(o.descend, profile.descend),
  };
}

function cleanAxis(raw: unknown): Partial<StickAxis> | undefined {
  if (!isRecord(raw)) return undefined;
  const out: { axis?: number; invert?: boolean; deadZone?: number; curve?: number } = {};
  if (axisIndex(raw.axis, -1) >= 0) out.axis = raw.axis as number;
  if (typeof raw.invert === 'boolean') out.invert = raw.invert;
  if (typeof raw.deadZone === 'number' && Number.isFinite(raw.deadZone)) {
    out.deadZone = clampNum(raw.deadZone, 0, 0.9, 0);
  }
  if (typeof raw.curve === 'number' && Number.isFinite(raw.curve)) {
    out.curve = clampNum(raw.curve, 0.25, 4, 1);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Reads an override back from storage (parsed JSON of unknown shape): keeps only known,
 * in-range fields. Returns an empty object for anything else.
 */
export function sanitizeStickOverride(raw: unknown): StickOverride {
  if (!isRecord(raw)) return {};
  const out: {
    roll?: Partial<StickAxis>;
    pitch?: Partial<StickAxis>;
    yaw?: Partial<StickAxis> | null;
    throttle?: Partial<StickThrottle> | null;
    hatAxis?: number | null;
    boost?: readonly number[];
    ascend?: readonly number[];
    descend?: readonly number[];
  } = {};
  const roll = cleanAxis(raw.roll);
  if (roll) out.roll = roll;
  const pitch = cleanAxis(raw.pitch);
  if (pitch) out.pitch = pitch;
  if (raw.yaw === null) out.yaw = null;
  else {
    const yaw = cleanAxis(raw.yaw);
    if (yaw) out.yaw = yaw;
  }
  if (raw.throttle === null) out.throttle = null;
  else if (isRecord(raw.throttle)) {
    const t: { axis?: number; invert?: boolean; endZone?: number } = {};
    if (axisIndex(raw.throttle.axis, -1) >= 0) t.axis = raw.throttle.axis as number;
    if (typeof raw.throttle.invert === 'boolean') t.invert = raw.throttle.invert;
    if (typeof raw.throttle.endZone === 'number' && Number.isFinite(raw.throttle.endZone)) {
      t.endZone = clampNum(raw.throttle.endZone, 0, 0.4, 0);
    }
    if (Object.keys(t).length > 0) out.throttle = t;
  }
  if (raw.hatAxis === null) out.hatAxis = null;
  else if (axisIndex(raw.hatAxis, -1) >= 0) out.hatAxis = raw.hatAxis as number;
  for (const k of ['boost', 'ascend', 'descend'] as const) {
    if (Array.isArray(raw[k])) out[k] = buttonList(raw[k], []);
  }
  return out;
}
