import { describe, expect, it } from 'vitest';
import {
  emptyStickActions,
  mergeStickActions,
  readHat,
  shapeStickAxis,
  shapeThrottle,
  stickToActions,
} from './actions.ts';
import {
  applyStickOverride,
  DEFAULT_STICK_PROFILE,
  detectStick,
  guessStickProfile,
  knownSticks,
  type StickSnapshot,
  sanitizeStickOverride,
  stickVendorProduct,
} from './profile.ts';

// Gamepad snapshots in the shape Chrome gives for these devices: empty `mapping`, axes
// numbered by what the device declares them to be, a hat on axis 9 that reads about 1.29
// when centred. They are written from the devices' published layouts, not captured from
// hardware (no agent has a stick): see docs/log/2026-12-11-input-flight-stick.md.
const HAT_CENTRE = 9 / 7;
const btn = (pressed = false) => ({ pressed, value: pressed ? 1 : 0 });
const buttons = (n: number, ...down: number[]) =>
  Array.from({ length: n }, (_, i) => btn(down.includes(i)));

/** A twist stick with a throttle slider: X, Y, twist on 5, slider on 6, hat on 9. */
function extreme3d(over: Partial<Record<number, number>> = {}, down: number[] = []): StickSnapshot {
  const axes = [0, 0, 0, 0, 0, 0, 1, 0, 0, HAT_CENTRE];
  for (const [i, v] of Object.entries(over)) axes[Number(i)] = v as number;
  return {
    id: 'Logitech Extreme 3D (Vendor: 046d Product: c215)',
    mapping: '',
    connected: true,
    axes,
    buttons: buttons(12, ...down),
  };
}

const XBOX: StickSnapshot = {
  id: 'Xbox 360 Controller (XInput STANDARD GAMEPAD)',
  mapping: 'standard',
  connected: true,
  axes: [0, 0, 0, 0],
  buttons: buttons(17),
};

describe('detectStick', () => {
  it('knows a stick by its vendor and product, in Chrome and Firefox id forms', () => {
    const d = detectStick(extreme3d());
    expect(d).toMatchObject({ key: '046d:c215', name: 'Logitech Extreme 3D Pro', known: true });
    expect(d?.profile.kind).toBe('stick');
    const ff = detectStick({ ...extreme3d(), id: '046d-c215-Logitech Extreme 3D' });
    expect(ff?.known).toBe(true);
    expect(stickVendorProduct('T.16000M (Vendor: 044F Product: B10A)')).toBe('044f:b10a');
    expect(stickVendorProduct('no codes here')).toBe('');
    expect(stickVendorProduct(undefined)).toBe('');
  });

  it('leaves standard gamepads to the gamepad code', () => {
    expect(detectStick(XBOX)).toBeNull();
    // Even a known stick, if the browser has given it the standard mapping.
    expect(detectStick({ ...extreme3d(), mapping: 'standard' })).toBeNull();
  });

  it('takes an unknown device for a stick by its name', () => {
    const d = detectStick({
      id: 'VKB-Sim Gladiator NXT R (Vendor: 231d Product: 0200)',
      mapping: '',
      axes: [0, 0, 0, 0, 0, 0, 0, 0],
      buttons: buttons(32),
    });
    expect(d).toMatchObject({ key: '231d:0200', known: false, name: 'VKB-Sim Gladiator NXT R' });
    expect(d?.profile).toMatchObject({ kind: 'stick', yaw: { axis: 5 }, throttle: { axis: 6 } });
  });

  it('takes an unnamed device for a stick by its axes and trigger', () => {
    const generic = { id: 'USB Game Device', mapping: '', axes: [0, 0, 0, 0], buttons: buttons(8) };
    const d = detectStick(generic);
    expect(d).toMatchObject({ key: 'usb game device', known: false });
    expect(d?.profile).toMatchObject({ yaw: { axis: 2 }, throttle: { axis: 3 } });
    expect(detectStick({ ...generic, axes: [0, 0] })).toBeNull();
    expect(detectStick({ ...generic, buttons: [] })).toBeNull();
  });

  it('tells a throttle and a hotas apart from a stick', () => {
    const twcs = detectStick({
      id: 'TWCS Throttle (Vendor: 044f Product: b687)',
      mapping: '',
      axes: [0, 0, 1, 0, 0, 0, 0, 0],
      buttons: buttons(14),
    });
    expect(twcs?.profile).toMatchObject({ kind: 'throttle', roll: null, throttle: { axis: 2 } });
    const hotas = detectStick({
      id: 'T.Flight Hotas X (Vendor: 044f Product: b108)',
      mapping: '',
      axes: [0, 0, 1, 0, 0, 0, 0, 0, 0, HAT_CENTRE],
      buttons: buttons(12),
    });
    expect(hotas?.profile).toMatchObject({
      kind: 'hotas',
      throttle: { axis: 2 },
      yaw: { axis: 5 },
    });
    const other = detectStick({
      id: 'Some Throttle Quadrant',
      mapping: '',
      axes: [0, 0, 0],
      buttons: buttons(4),
    });
    expect(other?.profile).toMatchObject({ kind: 'throttle', roll: null, throttle: { axis: 2 } });
  });

  it('does not take wheels, arcade sticks or junk for a flight stick', () => {
    const wheel = {
      id: 'G29 Driving Force Racing Wheel',
      mapping: '',
      axes: [0, 0, 0, 0],
      buttons: buttons(20),
    };
    expect(detectStick(wheel)).toBeNull();
    expect(detectStick({ ...wheel, id: 'Hori Fight Stick' })).toBeNull();
    expect(detectStick(null)).toBeNull();
    expect(detectStick(undefined)).toBeNull();
    expect(detectStick({ ...extreme3d(), connected: false })).toBeNull();
    expect(detectStick({ id: 5 } as unknown as StickSnapshot)).toBeNull();
    const hostile = new Proxy({} as StickSnapshot, {
      get() {
        throw new Error('detached');
      },
    });
    expect(detectStick(hostile)).toBeNull();
  });

  it('lists the known devices', () => {
    expect(knownSticks().map((k) => k.key)).toContain('044f:b10a');
  });
});

describe('guessStickProfile', () => {
  it('maps by axis count', () => {
    expect(guessStickProfile(2)).toMatchObject({
      roll: { axis: 0 },
      pitch: { axis: 1 },
      yaw: null,
      throttle: null,
    });
    expect(guessStickProfile(3)).toMatchObject({ yaw: null, throttle: { axis: 2 } });
    expect(guessStickProfile(4)).toMatchObject({ yaw: { axis: 2 }, throttle: { axis: 3 } });
    expect(guessStickProfile(6)).toMatchObject({ yaw: { axis: 5 }, throttle: { axis: 2 } });
    expect(guessStickProfile(10)).toMatchObject({
      yaw: { axis: 5 },
      throttle: { axis: 6 },
      hatAxis: 9,
    });
    expect(guessStickProfile(7).hatAxis).toBeNull();
    expect(guessStickProfile(Number.NaN)).toMatchObject({ roll: null, pitch: null });
  });
});

describe('stickToActions', () => {
  const profile = DEFAULT_STICK_PROFILE;

  it('reads zero at the centre and anywhere inside the dead zone', () => {
    const a = stickToActions(extreme3d(), profile);
    expect(a).toMatchObject({ roll: 0, pitch: 0, yaw: 0, boost: false, hatX: 0, hatY: 0 });
    // A worn stick that rests a little off centre, and a noisy twist.
    const worn = stickToActions(extreme3d({ 0: 0.05, 1: -0.04, 5: 0.1 }), profile);
    expect(worn).toMatchObject({ roll: 0, pitch: 0, yaw: 0 });
  });

  it('reaches exactly 1 at full travel, with fine control near the centre', () => {
    expect(stickToActions(extreme3d({ 0: 1 }), profile).roll).toBe(1);
    expect(stickToActions(extreme3d({ 0: -1 }), profile).roll).toBe(-1);
    expect(stickToActions(extreme3d({ 1: 1 }), profile).pitch).toBe(1); // pulled back: nose up
    const half = stickToActions(extreme3d({ 0: 0.5 }), profile).roll;
    expect(half).toBeGreaterThan(0.2);
    expect(half).toBeLessThan(0.5);
    // No jump at the edge of the dead zone.
    expect(stickToActions(extreme3d({ 0: 0.0601 }), profile).roll).toBeLessThan(0.001);
  });

  it('maps a twist axis to yaw', () => {
    const right = stickToActions(extreme3d({ 5: 1 }), profile);
    expect(right).toMatchObject({ yaw: 1, roll: 0, pitch: 0 });
    expect(stickToActions(extreme3d({ 5: -0.6 }), profile).yaw).toBeLessThan(-0.2);
  });

  it('reads the throttle as an absolute lever: full forward is 1, and it stays put', () => {
    expect(stickToActions(extreme3d({ 6: -1 }), profile)).toMatchObject({
      throttle: 1,
      hasThrottle: true,
    });
    expect(stickToActions(extreme3d({ 6: 1 }), profile).throttle).toBe(0);
    // Halfway is half: no spring centre, no dead zone in the middle, no curve.
    expect(stickToActions(extreme3d({ 6: 0 }), profile).throttle).toBeCloseTo(0.5, 9);
    expect(stickToActions(extreme3d({ 6: -0.5 }), profile).throttle).toBeCloseTo(0.766, 3);
    // A lever that does not quite reach its ends still gives all and nothing.
    expect(stickToActions(extreme3d({ 6: -0.96 }), profile).throttle).toBe(1);
    expect(stickToActions(extreme3d({ 6: 0.96 }), profile).throttle).toBe(0);
  });

  it('reads the trigger, buttons and hat', () => {
    expect(stickToActions(extreme3d({}, [0]), profile).boost).toBe(true);
    expect(stickToActions(extreme3d({}, [4]), profile).ascend).toBe(true);
    expect(stickToActions(extreme3d({}, [2]), profile).descend).toBe(true);
    const up = stickToActions(extreme3d({ 9: -1 }), profile);
    expect(up).toMatchObject({ hatX: 0, hatY: 1, ascend: true, descend: false });
    const downRight = stickToActions(extreme3d({ 9: -1 + (3 * 2) / 7 }), profile);
    expect(downRight).toMatchObject({ hatX: 1, hatY: -1, descend: true });
    const analog = { ...extreme3d(), buttons: [{ value: 0.9 }] };
    expect(stickToActions(analog, profile).boost).toBe(true);
  });

  it('never gives NaN: missing and broken axes read as centred, and as no throttle', () => {
    const short: StickSnapshot = { id: 'x', mapping: '', axes: [Number.NaN, 0.5], buttons: [] };
    const a = stickToActions(short, profile);
    expect(a).toMatchObject({ roll: 0, yaw: 0, throttle: 0, hasThrottle: false, hatX: 0 });
    expect(a.pitch).toBeGreaterThan(0);
    expect(stickToActions(null, profile)).toEqual(emptyStickActions());
    expect(stickToActions({ ...extreme3d({ 0: 1 }), connected: false }, profile).roll).toBe(0);
  });

  it('writes into the object it is given and clears what was there', () => {
    const out = emptyStickActions();
    stickToActions(extreme3d({ 0: 1, 6: -1 }, [0]), profile, out);
    expect(out).toMatchObject({ roll: 1, throttle: 1, boost: true });
    expect(stickToActions(extreme3d(), profile, out)).toBe(out);
    expect(out).toMatchObject({ roll: 0, throttle: 0, boost: false, hasThrottle: true });
  });

  it('follows a throttle-only profile', () => {
    const twcs = guessStickProfile(8, 'throttle');
    const a = stickToActions({ id: 't', mapping: '', axes: [0.7, 0.7, -1], buttons: [] }, twcs);
    expect(a).toMatchObject({ roll: 0, pitch: 0, throttle: 1, hasThrottle: true });
  });
});

describe('shaping', () => {
  it('inverts and shapes one axis', () => {
    const map = { axis: 0, invert: true, deadZone: 0.1, curve: 1 };
    expect(shapeStickAxis(1, map)).toBe(-1);
    expect(shapeStickAxis(0.55, map)).toBeCloseTo(-0.5, 9);
    expect(shapeStickAxis(5, map)).toBe(-1);
    expect(shapeStickAxis(Number.NaN, map)).toBe(0);
    expect(shapeStickAxis(0.5, { axis: 0, invert: false, deadZone: 7, curve: -1 })).toBe(0.5);
  });

  it('inverts the throttle for levers that read the other way', () => {
    const map = { axis: 0, invert: true, endZone: 0 };
    expect(shapeThrottle(1, map)).toBe(1);
    expect(shapeThrottle(-1, map)).toBe(0);
    expect(shapeThrottle(Number.POSITIVE_INFINITY, map)).toBe(0);
  });

  it('decodes all eight hat positions and the centre', () => {
    const out = { hatX: 9, hatY: 9 };
    const at = (pos: number): [number, number] => {
      readHat(-1 + (pos * 2) / 7, out);
      return [out.hatX, out.hatY];
    };
    expect([0, 1, 2, 3, 4, 5, 6, 7].map(at)).toEqual([
      [0, 1],
      [1, 1],
      [1, 0],
      [1, -1],
      [0, -1],
      [-1, -1],
      [-1, 0],
      [-1, 1],
    ]);
    readHat(HAT_CENTRE, out);
    expect(out).toEqual({ hatX: 0, hatY: 0 });
    readHat(Number.NaN, out);
    expect(out).toEqual({ hatX: 0, hatY: 0 });
  });
});

describe('mergeStickActions', () => {
  it('flies a separate stick and throttle as one', () => {
    const stick = stickToActions(extreme3d({ 0: 1, 6: 1 }, [0]), {
      ...DEFAULT_STICK_PROFILE,
      throttle: null,
    });
    const lever = stickToActions(
      { id: 't', mapping: '', axes: [0, 0, -1], buttons: [] },
      guessStickProfile(3, 'throttle'),
    );
    const both = mergeStickActions(stick, lever);
    expect(both).toMatchObject({ roll: 1, throttle: 1, hasThrottle: true, boost: true });
  });

  it('does not double: two sticks hard over are still 1, two levers give the further', () => {
    const a = stickToActions(extreme3d({ 0: 1, 6: 0 }), DEFAULT_STICK_PROFILE);
    const b = stickToActions(extreme3d({ 0: 1, 6: -1 }), DEFAULT_STICK_PROFILE);
    expect(mergeStickActions(a, b)).toMatchObject({ roll: 1, throttle: 1 });
  });
});

describe('overrides', () => {
  it('changes only what the player changed', () => {
    const p = applyStickOverride(DEFAULT_STICK_PROFILE, {
      pitch: { invert: true },
      yaw: { axis: 2, deadZone: 0.2 },
      throttle: { invert: true },
      boost: [1],
    });
    expect(p.pitch).toEqual({ ...DEFAULT_STICK_PROFILE.pitch, invert: true });
    expect(p.yaw).toMatchObject({
      axis: 2,
      deadZone: 0.2,
      curve: DEFAULT_STICK_PROFILE.yaw?.curve,
    });
    expect(p.throttle).toMatchObject({ axis: 6, invert: true });
    expect(p.roll).toEqual(DEFAULT_STICK_PROFILE.roll);
    expect(p.boost).toEqual([1]);
    expect(stickToActions(extreme3d({ 1: 1 }), p).pitch).toBe(-1);
  });

  it('can remove and add an axis', () => {
    const none = applyStickOverride(DEFAULT_STICK_PROFILE, {
      yaw: null,
      throttle: null,
      hatAxis: null,
    });
    expect(none).toMatchObject({ yaw: null, throttle: null, hatAxis: null });
    const back = applyStickOverride(guessStickProfile(2), {
      yaw: { axis: 3 },
      throttle: { axis: 2 },
    });
    expect(back.yaw).toMatchObject({ axis: 3, invert: false });
    expect(back.throttle).toMatchObject({ axis: 2, invert: false });
  });

  it('ignores out-of-range and wrong-typed values, from storage or anywhere', () => {
    const bad = {
      roll: { axis: -1, deadZone: 5, curve: 0, invert: 'yes' },
      pitch: 'nope',
      yaw: { axis: 1.5 },
      throttle: { axis: 99, endZone: Number.NaN },
      hatAxis: 400,
      boost: [0, 0, -3, 2.5, 'x', 7],
      __proto__: { polluted: true },
    } as unknown;
    const p = applyStickOverride(DEFAULT_STICK_PROFILE, bad as never);
    expect(p.roll).toMatchObject({ axis: 0, deadZone: 0.9, curve: 0.25, invert: false });
    expect(p.pitch).toEqual(DEFAULT_STICK_PROFILE.pitch);
    expect(p.yaw?.axis).toBe(5);
    expect(p.throttle).toEqual(DEFAULT_STICK_PROFILE.throttle);
    expect(p.hatAxis).toBe(9);
    expect(p.boost).toEqual([0, 7]);
    expect(applyStickOverride(DEFAULT_STICK_PROFILE, null)).toBe(DEFAULT_STICK_PROFILE);
    expect(applyStickOverride(DEFAULT_STICK_PROFILE, [] as never)).toBe(DEFAULT_STICK_PROFILE);
  });

  it('round-trips through JSON and sanitize', () => {
    const o = {
      pitch: { invert: true },
      yaw: null,
      throttle: { axis: 2, invert: true },
      ascend: [3],
    };
    const back = sanitizeStickOverride(JSON.parse(JSON.stringify(o)));
    expect(back).toEqual(o);
    expect(sanitizeStickOverride('junk')).toEqual({});
    expect(
      sanitizeStickOverride({ roll: { axis: 'x' }, extra: 1, throttle: {}, hatAxis: null }),
    ).toEqual({
      hatAxis: null,
    });
  });
});
