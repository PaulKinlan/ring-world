// Compact RLE + sparse-bitmask binary base64url codec for crash replays (<= 3,584 B cap, #181).
import type { Condition, LightScheme, RingSpec } from '@arcward/core';
import type { ViewMode } from '../core/types.ts';
import {
  CRASH_REPLAY_FORMAT_VERSION,
  CRASH_REPLAY_MAX_DECODE_CHARS,
  CRASH_REPLAY_MAX_ENCODED_BYTES,
  type CrashReplayAnchor,
  type CrashReplayTick,
  type CrashReplayTrace,
} from './types.ts';
import { tryEncodeCrashReplayWasm } from './wasm.ts';

const MAGIC_0 = 0x41; // 'A'
const MAGIC_1 = 0x52; // 'R'
const MAX_RAW_BYTES = Math.floor((CRASH_REPLAY_MAX_ENCODED_BYTES * 3) / 4); // 2,688 raw bytes -> 3,584 base64url chars
const MAX_RLE_RUN = 128;

const TICK_BIT_BUTTONS = 1 << 0;
const TICK_BIT_MOVE = 1 << 1;
const TICK_BIT_LOOK = 1 << 2;
const TICK_BIT_WHEEL = 1 << 3;
const TICK_BIT_PRESSES = 1 << 4;
const TICK_BIT_DT = 1 << 5;
const TICK_BIT_MARKERS = 1 << 6;
const TICK_BIT_RLE = 1 << 7;

const PRESS_BIT_JUMP = 1 << 0;
const PRESS_BIT_FLY = 1 << 1;
const PRESS_BIT_SURVEY = 1 << 2;

const MARKER_BIT_MODE = 1 << 0;
const MARKER_BIT_MODE_FLY = 1 << 1;
const MARKER_BIT_FLY_SPEED = 1 << 2;

const CONDITIONS: readonly Condition[] = ['pristine', 'weathered', 'failing', 'wrecked'];

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64_DECODE = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_DECODE[B64_ALPHABET.charCodeAt(i)] = i;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

class ByteWriter {
  #buf: Uint8Array;
  #view: DataView;
  #len = 0;

  constructor(initial = 512) {
    this.#buf = new Uint8Array(initial);
    this.#view = new DataView(this.#buf.buffer);
  }

  get length(): number {
    return this.#len;
  }

  #grow(extra: number): void {
    const need = this.#len + extra;
    if (need <= this.#buf.length) return;
    let nextCap = this.#buf.length * 2;
    while (nextCap < need) nextCap *= 2;
    const next = new Uint8Array(nextCap);
    next.set(this.#buf.subarray(0, this.#len));
    this.#buf = next;
    this.#view = new DataView(this.#buf.buffer);
  }

  u8(v: number): void {
    this.#grow(1);
    this.#buf[this.#len++] = v & 0xff;
  }

  i8(v: number): void {
    this.#grow(1);
    this.#view.setInt8(this.#len++, v);
  }

  u16(v: number): void {
    this.#grow(2);
    this.#view.setUint16(this.#len, v & 0xffff, true);
    this.#len += 2;
  }

  u32(v: number): void {
    this.#grow(4);
    this.#view.setUint32(this.#len, v >>> 0, true);
    this.#len += 4;
  }

  u64(v: bigint): void {
    this.#grow(8);
    this.#view.setBigUint64(this.#len, BigInt.asUintN(64, v), true);
    this.#len += 8;
  }

  f32(v: number): void {
    this.#grow(4);
    this.#view.setFloat32(this.#len, v, true);
    this.#len += 4;
  }

  f64(v: number): void {
    this.#grow(8);
    this.#view.setFloat64(this.#len, v, true);
    this.#len += 8;
  }

  varUint(v: number): void {
    let n = v >>> 0;
    while (n >= 0x80) {
      this.u8((n & 0x7f) | 0x80);
      n >>>= 7;
    }
    this.u8(n);
  }

  varSint(v: number): void {
    const s = v | 0;
    const zigzag = ((s << 1) ^ (s >> 31)) >>> 0;
    this.varUint(zigzag);
  }

  str(s: string): void {
    const bytes = textEncoder.encode(s);
    this.varUint(bytes.length);
    this.#grow(bytes.length);
    this.#buf.set(bytes, this.#len);
    this.#len += bytes.length;
  }

  bytes(src: Uint8Array): void {
    this.#grow(src.length);
    this.#buf.set(src, this.#len);
    this.#len += src.length;
  }

  finish(): Uint8Array {
    return this.#buf.subarray(0, this.#len);
  }
}

class ByteReader {
  readonly #buf: Uint8Array;
  readonly #view: DataView;
  #off = 0;

  constructor(buf: Uint8Array) {
    this.#buf = buf;
    this.#view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  get remaining(): number {
    return this.#buf.length - this.#off;
  }

  #ensure(n: number): void {
    if (n < 0 || this.#off + n > this.#buf.length) {
      throw new Error('truncated crash replay payload');
    }
  }

  u8(): number {
    this.#ensure(1);
    return this.#buf[this.#off++] as number;
  }

  i8(): number {
    this.#ensure(1);
    const v = this.#view.getInt8(this.#off);
    this.#off += 1;
    return v;
  }

  u16(): number {
    this.#ensure(2);
    const v = this.#view.getUint16(this.#off, true);
    this.#off += 2;
    return v;
  }

  u32(): number {
    this.#ensure(4);
    const v = this.#view.getUint32(this.#off, true);
    this.#off += 4;
    return v;
  }

  u64(): bigint {
    this.#ensure(8);
    const v = this.#view.getBigUint64(this.#off, true);
    this.#off += 8;
    return v;
  }

  f32(): number {
    this.#ensure(4);
    const v = this.#view.getFloat32(this.#off, true);
    this.#off += 4;
    return v;
  }

  f64(): number {
    this.#ensure(8);
    const v = this.#view.getFloat64(this.#off, true);
    this.#off += 8;
    return v;
  }

  finiteF64(label: string): number {
    const v = this.f64();
    if (!Number.isFinite(v)) {
      throw new Error(`non-finite ${label} in crash replay payload`);
    }
    return v;
  }

  posF64(label: string): number {
    const v = this.finiteF64(label);
    if (!(v > 0)) {
      throw new Error(`non-positive ${label} in crash replay payload`);
    }
    return v;
  }

  varUint(): number {
    let result = 0;
    let shift = 0;
    for (let i = 0; i < 5; i++) {
      const b = this.u8();
      if (i === 4 && b > 0x0f) {
        throw new Error('varint overflow in crash replay payload');
      }
      result |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) return result >>> 0;
      shift += 7;
    }
    throw new Error('varint overflow in crash replay payload');
  }

  varSint(): number {
    const z = this.varUint();
    return (z >>> 1) ^ -(z & 1);
  }

  str(): string {
    const len = this.varUint();
    if (len > 4_096) {
      throw new RangeError(`crash replay string length ${len} exceeds 4096-byte limit`);
    }
    this.#ensure(len);
    const slice = this.#buf.subarray(this.#off, this.#off + len);
    this.#off += len;
    return textDecoder.decode(slice);
  }
}

function encodeBase64Url(bytes: Uint8Array): string {
  const len = bytes.length;
  let out = '';
  let i = 0;
  for (; i + 2 < len; i += 3) {
    const n =
      ((bytes[i] as number) << 16) | ((bytes[i + 1] as number) << 8) | (bytes[i + 2] as number);
    out +=
      B64_ALPHABET.charAt((n >>> 18) & 63) +
      B64_ALPHABET.charAt((n >>> 12) & 63) +
      B64_ALPHABET.charAt((n >>> 6) & 63) +
      B64_ALPHABET.charAt(n & 63);
  }
  const rem = len - i;
  if (rem === 1) {
    const n = bytes[i] as number;
    out += B64_ALPHABET.charAt((n >>> 2) & 63) + B64_ALPHABET.charAt((n << 4) & 63);
  } else if (rem === 2) {
    const n = ((bytes[i] as number) << 8) | (bytes[i + 1] as number);
    out +=
      B64_ALPHABET.charAt((n >>> 10) & 63) +
      B64_ALPHABET.charAt((n >>> 4) & 63) +
      B64_ALPHABET.charAt((n << 2) & 63);
  }
  return out;
}

function decodeBase64Url(str: string): Uint8Array {
  if (typeof str !== 'string' || str.length === 0) {
    throw new Error('empty crash replay string');
  }
  if (str.length > CRASH_REPLAY_MAX_DECODE_CHARS) {
    throw new RangeError(
      `crash replay payload (${str.length} chars) exceeds decode limit (${CRASH_REPLAY_MAX_DECODE_CHARS})`,
    );
  }
  const rem = str.length & 3;
  if (rem === 1) throw new Error('invalid base64url length in crash replay');
  const outLen = (str.length >>> 2) * 3 + (rem === 2 ? 1 : rem === 3 ? 2 : 0);
  const out = new Uint8Array(outLen);

  const readChar = (idx: number): number => {
    const code = str.charCodeAt(idx);
    if (code >= 128) throw new Error('invalid base64url character in crash replay');
    const val = B64_DECODE[code] ?? -1;
    if (val < 0) throw new Error('invalid base64url character in crash replay');
    return val;
  };

  let oi = 0;
  let i = 0;
  const full = str.length - rem;
  for (; i < full; i += 4) {
    const n =
      (readChar(i) << 18) | (readChar(i + 1) << 12) | (readChar(i + 2) << 6) | readChar(i + 3);
    out[oi++] = (n >>> 16) & 0xff;
    out[oi++] = (n >>> 8) & 0xff;
    out[oi++] = n & 0xff;
  }
  if (rem === 2) {
    const n = (readChar(i) << 6) | readChar(i + 1);
    out[oi++] = (n >>> 4) & 0xff;
  } else if (rem === 3) {
    const n = (readChar(i) << 12) | (readChar(i + 1) << 6) | readChar(i + 2);
    out[oi++] = (n >>> 10) & 0xff;
    out[oi++] = (n >>> 2) & 0xff;
  }
  return out;
}

function safeFinite(v: number | undefined, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function safeStr(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function writeRingSpec(w: ByteWriter, spec: RingSpec): void {
  w.str(safeStr(spec.gen));
  w.str(safeStr(spec.name));
  w.u64(typeof spec.seed === 'bigint' ? spec.seed : 0n);
  w.str(safeStr(spec.ringClass));
  w.f64(spec.radiusM);
  w.f64(spec.widthM);
  w.f64(spec.circumferenceM);
  w.f64(safeFinite(spec.gravityG, 1));
  w.f64(safeFinite(spec.spinMps));
  w.f64(safeFinite(spec.rotationS));

  const star = spec.star;
  const starRgb = star?.colorRGB;
  w.str(safeStr(star?.starClass));
  w.f64(safeFinite(star?.luminositySun));
  w.f64(safeFinite(starRgb?.[0], 1));
  w.f64(safeFinite(starRgb?.[1], 1));
  w.f64(safeFinite(starRgb?.[2], 1));
  w.f64(safeFinite(star?.angularRadiusRad));

  const light = spec.light;
  if (light?.kind === 'squares' && light.plates) {
    w.u8(0);
    w.f64(safeFinite(light.plates.count));
    w.f64(safeFinite(light.plates.plateRadiusM));
    w.f64(safeFinite(light.plates.angularLength));
    w.f64(safeFinite(light.plates.periodS));
    w.f64(safeFinite(light.plates.phase));
  } else if (light?.kind === 'orbital' && light.orbit) {
    w.u8(1);
    w.f64(safeFinite(light.orbit.tiltRad));
    w.f64(safeFinite(light.orbit.dayLengthS));
    w.f64(safeFinite(light.orbit.phase));
  } else {
    const art = light?.kind === 'artificial' ? light.artificial : undefined;
    w.u8(2);
    w.u8(art?.kind === 'track-sun' ? 1 : 0);
    w.f64(safeFinite(art?.dayLengthS));
    w.f64(safeFinite(art?.phase));
    w.f64(safeFinite(art?.condition));
  }

  const atm = spec.atmosphere;
  const atmRgb = atm?.tintRGB;
  w.f64(safeFinite(spec.oceanFraction));
  w.f64(safeFinite(atm?.density));
  w.f64(safeFinite(atmRgb?.[0]));
  w.f64(safeFinite(atmRgb?.[1]));
  w.f64(safeFinite(atmRgb?.[2]));
  w.f64(safeFinite(atm?.haze));

  const condIdx = CONDITIONS.indexOf(spec.condition);
  w.u8(Math.max(condIdx, 0));
  w.f64(safeFinite(spec.rimWallHeightM));
}

function readRingSpec(r: ByteReader): RingSpec {
  const gen = r.str();
  const name = r.str();
  const seed = r.u64();
  const ringClass = r.str();
  const radiusM = r.posF64('ring radiusM');
  const widthM = r.posF64('ring widthM');
  const circumferenceM = r.posF64('ring circumferenceM');
  const gravityG = r.finiteF64('ring gravityG');
  const spinMps = r.finiteF64('ring spinMps');
  const rotationS = r.finiteF64('ring rotationS');

  const starClass = r.str();
  const luminositySun = r.finiteF64('star luminositySun');
  const sr = r.finiteF64('star colorR');
  const sg = r.finiteF64('star colorG');
  const sb = r.finiteF64('star colorB');
  const angularRadiusRad = r.finiteF64('star angularRadiusRad');

  const lightTag = r.u8();
  let light: LightScheme;
  if (lightTag === 0) {
    light = {
      kind: 'squares',
      plates: {
        count: r.finiteF64('plates count'),
        plateRadiusM: r.finiteF64('plates plateRadiusM'),
        angularLength: r.finiteF64('plates angularLength'),
        periodS: r.finiteF64('plates periodS'),
        phase: r.finiteF64('plates phase'),
      },
    };
  } else if (lightTag === 1) {
    light = {
      kind: 'orbital',
      orbit: {
        tiltRad: r.finiteF64('orbit tiltRad'),
        dayLengthS: r.finiteF64('orbit dayLengthS'),
        phase: r.finiteF64('orbit phase'),
      },
    };
  } else if (lightTag === 2) {
    const artKind = r.u8();
    if (artKind !== 0 && artKind !== 1) {
      throw new Error(`invalid artificial light kind tag ${artKind} in crash replay`);
    }
    light = {
      kind: 'artificial',
      artificial: {
        kind: artKind === 1 ? 'track-sun' : 'axis-line',
        dayLengthS: r.finiteF64('artificial dayLengthS'),
        phase: r.finiteF64('artificial phase'),
        condition: r.finiteF64('artificial condition'),
      },
    };
  } else {
    throw new Error(`unknown light scheme tag ${lightTag} in crash replay`);
  }

  const oceanFraction = r.finiteF64('ring oceanFraction');
  const density = r.finiteF64('atmosphere density');
  const ar = r.finiteF64('atmosphere tintR');
  const ag = r.finiteF64('atmosphere tintG');
  const ab = r.finiteF64('atmosphere tintB');
  const haze = r.finiteF64('atmosphere haze');

  const condIdx = r.u8();
  const condition = CONDITIONS[condIdx];
  if (!condition) throw new Error(`invalid ring condition tag ${condIdx} in crash replay`);
  const rimWallHeightM = r.finiteF64('ring rimWallHeightM');

  return {
    gen,
    name,
    seed,
    ringClass,
    radiusM,
    widthM,
    circumferenceM,
    gravityG,
    spinMps,
    rotationS,
    star: {
      starClass,
      luminositySun,
      colorRGB: [sr, sg, sb],
      angularRadiusRad,
    },
    light,
    oceanFraction,
    atmosphere: {
      density,
      tintRGB: [ar, ag, ab],
      haze,
    },
    condition,
    rimWallHeightM,
  };
}

function writeAnchor(w: ByteWriter, anchor: CrashReplayAnchor, tickOffset: number): void {
  w.u8(MAGIC_0);
  w.u8(MAGIC_1);
  w.u8(CRASH_REPLAY_FORMAT_VERSION);
  w.u8(anchor.mode === 'fly' ? 1 : 0);

  writeRingSpec(w, anchor.spec);

  const spawn = anchor.spawn;
  const look = anchor.look;
  w.f64(safeFinite(spawn?.ts0));
  w.f64(safeFinite(spawn?.s));
  w.f64(safeFinite(spawn?.u));
  w.f64(safeFinite(spawn?.h));
  w.f64(safeFinite(look?.[0]));
  w.f64(safeFinite(look?.[1]));
  w.f64(safeFinite(anchor.timeS));
  w.f64(safeFinite(anchor.timeScale, 1));
  w.f64(safeFinite(anchor.flySpeed, 1));
  w.u32((safeFinite(anchor.tick) + tickOffset) >>> 0);
  w.u32((safeFinite(anchor.worldTick) + tickOffset) >>> 0);
  w.f64(safeFinite(anchor.consumedX));
  w.f64(safeFinite(anchor.consumedY));
  w.u16(
    anchor.initialButtons !== undefined && Number.isFinite(anchor.initialButtons)
      ? (anchor.initialButtons >>> 0) & 0xffff
      : 0,
  );
}

function readAnchor(r: ByteReader): CrashReplayAnchor {
  const m0 = r.u8();
  const m1 = r.u8();
  if (m0 !== MAGIC_0 || m1 !== MAGIC_1) {
    throw new Error('invalid crash replay magic header');
  }
  const ver = r.u8();
  if (ver !== CRASH_REPLAY_FORMAT_VERSION) {
    throw new Error(`unsupported crash replay version ${ver}`);
  }
  const flags = r.u8();
  const mode: ViewMode = (flags & 1) !== 0 ? 'fly' : 'walk';

  const spec = readRingSpec(r);

  const ts0 = r.finiteF64('anchor spawn.ts0');
  const s = r.finiteF64('anchor spawn.s');
  const u = r.finiteF64('anchor spawn.u');
  const h = r.finiteF64('anchor spawn.h');
  const yaw = r.finiteF64('anchor yaw');
  const pitch = r.finiteF64('anchor pitch');
  const timeS = r.finiteF64('anchor timeS');
  const timeScale = r.finiteF64('anchor timeScale');
  const flySpeed = r.finiteF64('anchor flySpeed');
  const tick = r.u32();
  const worldTick = r.u32();
  const consumedX = r.finiteF64('anchor consumedX');
  const consumedY = r.finiteF64('anchor consumedY');
  const initialButtons = r.u16();

  return {
    v: CRASH_REPLAY_FORMAT_VERSION,
    spec,
    spawn: { ts0, s, u, h },
    look: [yaw, pitch],
    timeS,
    mode,
    flySpeed,
    tick,
    worldTick,
    consumedX,
    consumedY,
    timeScale,
    initialButtons,
  };
}

function clampU8Codec(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  return v >= 255 ? 255 : Math.trunc(v);
}

function clampI32Codec(v: number): number {
  if (!Number.isFinite(v)) return 0;
  if (v >= 2147483647) return 2147483647;
  if (v <= -2147483648) return -2147483648;
  return Math.trunc(v) | 0;
}

const EMPTY_TICK: CrashReplayTick = {
  buttons: 0,
  moveX: 0,
  moveY: 0,
  dLookX: 0,
  dLookY: 0,
  dWheel: 0,
  dJumpPresses: 0,
  dFlyTogglePresses: 0,
  dSurveyPresses: 0,
};

function isSteadyRepeat(
  raw: CrashReplayTick | null | undefined,
  prevButtons: number,
  prevMoveX: number,
  prevMoveY: number,
): boolean {
  const t = raw && typeof raw === 'object' ? raw : EMPTY_TICK;
  const buttons = Number.isFinite(t.buttons) ? (t.buttons >>> 0) & 0xffff : 0;
  const moveX = Math.max(-128, Math.min(127, Number.isFinite(t.moveX) ? Math.trunc(t.moveX) : 0));
  const moveY = Math.max(-128, Math.min(127, Number.isFinite(t.moveY) ? Math.trunc(t.moveY) : 0));
  const hasDt =
    t.dtS !== undefined && Number.isFinite(Math.fround(t.dtS)) && Math.fround(t.dtS) > 0;
  const hasFlySpeed = t.flySpeed !== undefined && Number.isFinite(Math.fround(t.flySpeed));
  return (
    buttons === prevButtons &&
    moveX === prevMoveX &&
    moveY === prevMoveY &&
    clampI32Codec(t.dLookX) === 0 &&
    clampI32Codec(t.dLookY) === 0 &&
    clampI32Codec(t.dWheel) === 0 &&
    clampU8Codec(t.dJumpPresses) === 0 &&
    clampU8Codec(t.dFlyTogglePresses) === 0 &&
    clampU8Codec(t.dSurveyPresses) === 0 &&
    !hasDt &&
    t.mode === undefined &&
    !hasFlySpeed
  );
}

function encodeTickStream(
  ticks: readonly CrashReplayTick[],
  startIdx: number,
  initialButtons: number,
): Uint8Array {
  const w = new ByteWriter(Math.max(64, (ticks.length - startIdx) * 2));
  const count = ticks.length - startIdx;
  w.varUint(count);

  let prevButtons = initialButtons & 0xffff;
  let prevMoveX = 0;
  let prevMoveY = 0;

  let i = startIdx;
  while (i < ticks.length) {
    const raw = ticks[i] as CrashReplayTick | null | undefined;
    const t = raw && typeof raw === 'object' ? raw : EMPTY_TICK;
    if (isSteadyRepeat(t, prevButtons, prevMoveX, prevMoveY)) {
      let run = 1;
      while (
        run < MAX_RLE_RUN &&
        i + run < ticks.length &&
        isSteadyRepeat(ticks[i + run] as CrashReplayTick, prevButtons, prevMoveX, prevMoveY)
      ) {
        run++;
      }
      w.u8(TICK_BIT_RLE | (run - 1));
      i += run;
      continue;
    }

    let mask = 0;
    const buttons = Number.isFinite(t.buttons) ? (t.buttons >>> 0) & 0xffff : 0;
    const moveX = Math.max(-128, Math.min(127, Number.isFinite(t.moveX) ? Math.trunc(t.moveX) : 0));
    const moveY = Math.max(-128, Math.min(127, Number.isFinite(t.moveY) ? Math.trunc(t.moveY) : 0));
    const dLookX = clampI32Codec(t.dLookX);
    const dLookY = clampI32Codec(t.dLookY);
    const dWheel = clampI32Codec(t.dWheel);
    const dJump = clampU8Codec(t.dJumpPresses);
    const dFly = clampU8Codec(t.dFlyTogglePresses);
    const dSurvey = clampU8Codec(t.dSurveyPresses);
    const f32Dt = t.dtS !== undefined ? Math.fround(t.dtS) : 0;
    const hasDt = t.dtS !== undefined && Number.isFinite(f32Dt) && f32Dt > 0;
    const hasFlySpeed = t.flySpeed !== undefined && Number.isFinite(Math.fround(t.flySpeed));

    if (buttons !== prevButtons) mask |= TICK_BIT_BUTTONS;
    if (moveX !== prevMoveX || moveY !== prevMoveY) mask |= TICK_BIT_MOVE;
    if (dLookX !== 0 || dLookY !== 0) mask |= TICK_BIT_LOOK;
    if (dWheel !== 0) mask |= TICK_BIT_WHEEL;
    if (dJump !== 0 || dFly !== 0 || dSurvey !== 0) mask |= TICK_BIT_PRESSES;
    if (hasDt) mask |= TICK_BIT_DT;
    if (t.mode !== undefined || hasFlySpeed) {
      mask |= TICK_BIT_MARKERS;
    }

    w.u8(mask);
    if ((mask & TICK_BIT_BUTTONS) !== 0) {
      w.varUint(buttons);
      prevButtons = buttons;
    }
    if ((mask & TICK_BIT_MOVE) !== 0) {
      w.i8(moveX);
      w.i8(moveY);
      prevMoveX = moveX;
      prevMoveY = moveY;
    }
    if ((mask & TICK_BIT_LOOK) !== 0) {
      w.varSint(dLookX);
      w.varSint(dLookY);
    }
    if ((mask & TICK_BIT_WHEEL) !== 0) {
      w.varSint(dWheel);
    }
    if ((mask & TICK_BIT_PRESSES) !== 0) {
      let pm = 0;
      if (dJump !== 0) pm |= PRESS_BIT_JUMP;
      if (dFly !== 0) pm |= PRESS_BIT_FLY;
      if (dSurvey !== 0) pm |= PRESS_BIT_SURVEY;
      w.u8(pm);
      if (dJump !== 0) w.u8(dJump);
      if (dFly !== 0) w.u8(dFly);
      if (dSurvey !== 0) w.u8(dSurvey);
    }
    if ((mask & TICK_BIT_DT) !== 0) {
      w.f32(f32Dt);
    }
    if ((mask & TICK_BIT_MARKERS) !== 0) {
      let mm = 0;
      if (t.mode !== undefined) {
        mm |= MARKER_BIT_MODE;
        if (t.mode === 'fly') mm |= MARKER_BIT_MODE_FLY;
      }
      if (hasFlySpeed) {
        mm |= MARKER_BIT_FLY_SPEED;
      }
      w.u8(mm);
      if ((mm & MARKER_BIT_FLY_SPEED) !== 0) {
        w.f32(Math.fround(t.flySpeed as number));
      }
    }
    i++;
  }

  return w.finish();
}

function decodeTickStream(r: ByteReader, initialButtons: number): CrashReplayTick[] {
  const count = r.varUint();
  if (count > 100_000) {
    throw new Error(`implausible crash replay tick count ${count}`);
  }
  const ticks: CrashReplayTick[] = [];
  let prevButtons = initialButtons & 0xffff;
  let prevMoveX = 0;
  let prevMoveY = 0;

  while (ticks.length < count) {
    const tag = r.u8();
    if ((tag & TICK_BIT_RLE) !== 0) {
      const run = (tag & 0x7f) + 1;
      if (ticks.length + run > count) {
        throw new Error('RLE run exceeds declared tick count in crash replay');
      }
      for (let j = 0; j < run; j++) {
        ticks.push({
          buttons: prevButtons,
          moveX: prevMoveX,
          moveY: prevMoveY,
          dLookX: 0,
          dLookY: 0,
          dWheel: 0,
          dJumpPresses: 0,
          dFlyTogglePresses: 0,
          dSurveyPresses: 0,
        });
      }
      continue;
    }

    if ((tag & TICK_BIT_BUTTONS) !== 0) {
      prevButtons = r.varUint() & 0xffff;
    }
    if ((tag & TICK_BIT_MOVE) !== 0) {
      prevMoveX = r.i8();
      prevMoveY = r.i8();
    }
    let dLookX = 0;
    let dLookY = 0;
    if ((tag & TICK_BIT_LOOK) !== 0) {
      dLookX = r.varSint();
      dLookY = r.varSint();
    }
    let dWheel = 0;
    if ((tag & TICK_BIT_WHEEL) !== 0) {
      dWheel = r.varSint();
    }
    let dJumpPresses = 0;
    let dFlyTogglePresses = 0;
    let dSurveyPresses = 0;
    if ((tag & TICK_BIT_PRESSES) !== 0) {
      const pm = r.u8();
      if ((pm & PRESS_BIT_JUMP) !== 0) dJumpPresses = r.u8();
      if ((pm & PRESS_BIT_FLY) !== 0) dFlyTogglePresses = r.u8();
      if ((pm & PRESS_BIT_SURVEY) !== 0) dSurveyPresses = r.u8();
    }
    let dtS: number | undefined;
    if ((tag & TICK_BIT_DT) !== 0) {
      dtS = r.f32();
      if (!Number.isFinite(dtS) || !(dtS > 0)) {
        throw new Error('invalid tick dtS in crash replay payload');
      }
    }
    let mode: ViewMode | undefined;
    let flySpeed: number | undefined;
    if ((tag & TICK_BIT_MARKERS) !== 0) {
      const mm = r.u8();
      if ((mm & MARKER_BIT_MODE) !== 0) {
        mode = (mm & MARKER_BIT_MODE_FLY) !== 0 ? 'fly' : 'walk';
      }
      if ((mm & MARKER_BIT_FLY_SPEED) !== 0) {
        flySpeed = r.f32();
        if (!Number.isFinite(flySpeed)) {
          throw new Error('non-finite tick flySpeed in crash replay payload');
        }
      }
    }

    const entry: {
      buttons: number;
      moveX: number;
      moveY: number;
      dLookX: number;
      dLookY: number;
      dWheel: number;
      dJumpPresses: number;
      dFlyTogglePresses: number;
      dSurveyPresses: number;
      dtS?: number;
      mode?: ViewMode;
      flySpeed?: number;
    } = {
      buttons: prevButtons,
      moveX: prevMoveX,
      moveY: prevMoveY,
      dLookX,
      dLookY,
      dWheel,
      dJumpPresses,
      dFlyTogglePresses,
      dSurveyPresses,
    };
    if (dtS !== undefined) entry.dtS = dtS;
    if (mode !== undefined) entry.mode = mode;
    if (flySpeed !== undefined) entry.flySpeed = flySpeed;
    ticks.push(entry);
  }

  return ticks;
}

/** Pure TypeScript reference implementation of `encodeCrashReplay` (also `workerd` fallback). */
export function encodeCrashReplayTs(trace: CrashReplayTrace): string {
  if (
    !trace ||
    typeof trace !== 'object' ||
    Array.isArray(trace) ||
    !trace.anchor ||
    typeof trace.anchor !== 'object' ||
    Array.isArray(trace.anchor) ||
    !trace.anchor.spec ||
    typeof trace.anchor.spec !== 'object' ||
    Array.isArray(trace.anchor.spec)
  ) {
    throw new TypeError('encodeCrashReplay requires a valid CrashReplayTrace with anchor.spec');
  }
  const ticks = Array.isArray(trace.ticks) ? trace.ticks : [];
  const initialButtons =
    trace.anchor.initialButtons !== undefined && Number.isFinite(trace.anchor.initialButtons)
      ? (trace.anchor.initialButtons >>> 0) & 0xffff
      : 0;
  const probeAnchor = new ByteWriter(384);
  writeAnchor(probeAnchor, trace.anchor, 0);
  const anchorBytesLen = probeAnchor.length;
  if (anchorBytesLen + 1 > MAX_RAW_BYTES) {
    throw new RangeError(
      `crash replay anchor (${anchorBytesLen} B) exceeds raw budget (${MAX_RAW_BYTES} B)`,
    );
  }
  const tickBudget = MAX_RAW_BYTES - anchorBytesLen;

  let startIdx = 0;
  let tickBytes = encodeTickStream(ticks, 0, initialButtons);
  if (tickBytes.length > tickBudget) {
    let lo = 1;
    let hi = ticks.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const cand = encodeTickStream(ticks, mid, initialButtons);
      if (cand.length <= tickBudget) {
        hi = mid;
      } else {
        lo = mid + 1;
      }
    }
    startIdx = lo;
    tickBytes = encodeTickStream(ticks, startIdx, initialButtons);
  }

  const out = new ByteWriter(anchorBytesLen + tickBytes.length);
  writeAnchor(out, trace.anchor, startIdx);
  out.bytes(tickBytes);
  return encodeBase64Url(out.finish());
}

/**
 * Encodes a `CrashReplayTrace` to a compact base64url binary string strictly bounded by
 * `CRASH_REPLAY_MAX_ENCODED_BYTES` (`3,584` chars). When high-entropy ticks exceed the byte cap,
 * trims the oldest prefix cleanly via binary search so the most recent ticks leading into the
 * crash always fit without throwing or overflowing collector `MAX_DATA = 4096`.
 * Uses the synchronous zero-import WASM kernel when available and falls back cleanly to pure TS.
 */
export function encodeCrashReplay(trace: CrashReplayTrace): string {
  if (
    !trace ||
    typeof trace !== 'object' ||
    Array.isArray(trace) ||
    !trace.anchor ||
    typeof trace.anchor !== 'object' ||
    Array.isArray(trace.anchor) ||
    !trace.anchor.spec ||
    typeof trace.anchor.spec !== 'object' ||
    Array.isArray(trace.anchor.spec)
  ) {
    throw new TypeError('encodeCrashReplay requires a valid CrashReplayTrace with anchor.spec');
  }
  const ticks = Array.isArray(trace.ticks) ? trace.ticks : [];
  const initialButtons =
    trace.anchor.initialButtons !== undefined && Number.isFinite(trace.anchor.initialButtons)
      ? (trace.anchor.initialButtons >>> 0) & 0xffff
      : 0;
  const probeAnchor = new ByteWriter(384);
  writeAnchor(probeAnchor, trace.anchor, 0);
  const anchorBytesLen = probeAnchor.length;
  if (anchorBytesLen + 1 > MAX_RAW_BYTES) {
    throw new RangeError(
      `crash replay anchor (${anchorBytesLen} B) exceeds raw budget (${MAX_RAW_BYTES} B)`,
    );
  }
  const tickBudget = MAX_RAW_BYTES - anchorBytesLen;
  let wasmEncoded: string | null = null;
  try {
    wasmEncoded = tryEncodeCrashReplayWasm(
      probeAnchor.finish(),
      safeFinite(trace.anchor.tick),
      safeFinite(trace.anchor.worldTick),
      initialButtons,
      ticks,
      tickBudget,
    );
  } catch {
    wasmEncoded = null;
  }
  if (wasmEncoded !== null) return wasmEncoded;
  return encodeCrashReplayTs(trace);
}

/** Decodes a base64url binary crash replay produced by `encodeCrashReplay`. */
export function decodeCrashReplay(encoded: string): CrashReplayTrace {
  const raw = decodeBase64Url(encoded);
  const r = new ByteReader(raw);
  const anchor = readAnchor(r);
  const ticks = decodeTickStream(r, anchor.initialButtons ?? 0);
  if (r.remaining !== 0) {
    throw new Error(`unexpected trailing ${r.remaining} bytes in crash replay payload`);
  }
  return { anchor, ticks };
}
