// Output parity verification contract for `@arcward/perfkit` logic benchmarks (#5853).
// Layer 0 pure module: zero 3P dependencies, Node + browser safe.

export type LogicParitySpec<TOut = unknown> =
  | { readonly mode: '0-ulp' }
  | { readonly mode: 'exact-int' }
  | { readonly mode: 'max-abs-diff'; readonly maxAbsDiff: number }
  | {
      readonly mode: 'custom';
      readonly verify: (actual: TOut, expected: TOut) => boolean | string;
    };

export type ParityCheckOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };

export class LogicBenchParityError extends Error {
  readonly variantId: string;
  readonly referenceVariantId: string;
  readonly reason: string;

  constructor(variantId: string, referenceVariantId: string, reason: string) {
    super(
      `LogicBench parity failed for variant "${variantId}" vs reference "${referenceVariantId}": ${reason}`,
    );
    this.name = 'LogicBenchParityError';
    this.variantId = variantId;
    this.referenceVariantId = referenceVariantId;
    this.reason = reason;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  if (ArrayBuffer.isView(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isIndexableArrayLike(value: unknown): value is ArrayLike<unknown> {
  if (Array.isArray(value)) return true;
  return ArrayBuffer.isView(value) && !(value instanceof DataView);
}

function compareScalar(
  expected: unknown,
  actual: unknown,
  parity: LogicParitySpec,
  path: string,
): ParityCheckOutcome {
  if (typeof expected === 'number' || typeof actual === 'number') {
    if (typeof expected !== 'number' || typeof actual !== 'number') {
      return { ok: false, reason: `${path}: expected number, got ${typeof actual}` };
    }
    if (parity.mode === 'exact-int') {
      if (Number.isNaN(expected) && Number.isNaN(actual)) return { ok: true };
      if (!Number.isInteger(expected) || !Number.isInteger(actual)) {
        return {
          ok: false,
          reason: `${path}: expected integer (${String(expected)} vs ${String(actual)})`,
        };
      }
      return expected === actual
        ? { ok: true }
        : { ok: false, reason: `${path}: expected ${expected}, got ${actual}` };
    }
    if (parity.mode === '0-ulp') {
      if (expected === actual || (Number.isNaN(expected) && Number.isNaN(actual))) {
        return { ok: true };
      }
      return { ok: false, reason: `${path}: expected ${expected}, got ${actual} (0-ulp mismatch)` };
    }
    if (parity.mode === 'max-abs-diff') {
      if (!Number.isFinite(expected) || !Number.isFinite(actual)) {
        return expected === actual
          ? { ok: true }
          : { ok: false, reason: `${path}: non-finite mismatch (${expected} vs ${actual})` };
      }
      const diff = Math.abs(actual - expected);
      return diff <= parity.maxAbsDiff
        ? { ok: true }
        : {
            ok: false,
            reason: `${path}: |${actual} - ${expected}| = ${diff} > maxAbsDiff ${parity.maxAbsDiff}`,
          };
    }
  }

  return Object.is(expected, actual)
    ? { ok: true }
    : { ok: false, reason: `${path}: expected ${String(expected)}, got ${String(actual)}` };
}

function compareRecursive(
  expected: unknown,
  actual: unknown,
  parity: LogicParitySpec,
  path: string,
): ParityCheckOutcome {
  if (isIndexableArrayLike(expected) || isIndexableArrayLike(actual)) {
    if (!isIndexableArrayLike(expected) || !isIndexableArrayLike(actual)) {
      return { ok: false, reason: `${path}: container mismatch` };
    }
    if (expected.length !== actual.length) {
      return {
        ok: false,
        reason: `${path}.length: expected ${expected.length}, got ${actual.length}`,
      };
    }
    for (let i = 0; i < expected.length; i++) {
      const sub = compareRecursive(expected[i], actual[i], parity, `${path}[${i}]`);
      if (!sub.ok) return sub;
    }
    return { ok: true };
  }

  if (isPlainRecord(expected) || isPlainRecord(actual)) {
    if (!isPlainRecord(expected) || !isPlainRecord(actual)) {
      return { ok: false, reason: `${path}: object mismatch` };
    }
    const expKeys = Object.keys(expected).sort();
    const actKeys = Object.keys(actual).sort();
    if (expKeys.length !== actKeys.length) {
      return {
        ok: false,
        reason: `${path}: key count expected ${expKeys.length}, got ${actKeys.length}`,
      };
    }
    for (let i = 0; i < expKeys.length; i++) {
      const k = expKeys[i];
      if (k !== actKeys[i]) {
        return {
          ok: false,
          reason: `${path}: key mismatch expected "${k}", got "${actKeys[i]}"`,
        };
      }
      if (k === undefined) continue;
      const sub = compareRecursive(expected[k], actual[k], parity, `${path}.${k}`);
      if (!sub.ok) return sub;
    }
    return { ok: true };
  }

  return compareScalar(expected, actual, parity, path);
}

/** Verifies parity of `actual` against `expected` using `0-ulp`, `exact-int`, `max-abs-diff`, or `custom`. */
export function verifyLogicParity<TOut>(
  expected: TOut,
  actual: TOut,
  parity: LogicParitySpec<TOut>,
): ParityCheckOutcome {
  if (parity.mode === 'custom') {
    const res = parity.verify(actual, expected);
    if (res === true) return { ok: true };
    return { ok: false, reason: typeof res === 'string' && res ? res : 'custom parity rejected' };
  }
  return compareRecursive(expected, actual, parity, 'output');
}
