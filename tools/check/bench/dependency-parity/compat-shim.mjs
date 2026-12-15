// Disposable opt-in node:test compatibility shim for parity benchmarking (#6502).
// Not a production dependency replacement; used only by tools/check/bench/dependency-parity/.
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it, mock, test } from 'node:test';

const activeMocks = [];
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
const realSetInterval = globalThis.setInterval;
const realClearInterval = globalThis.clearInterval;

let fakeTimersEnabled = false;
const activeTimerIds = new Set();

function enableTrackedTimers() {
  if (fakeTimersEnabled) return;
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  fakeTimersEnabled = true;
  activeTimerIds.clear();
  const mockedSetTimeout = globalThis.setTimeout;
  const mockedClearTimeout = globalThis.clearTimeout;
  const mockedSetInterval = globalThis.setInterval;
  const mockedClearInterval = globalThis.clearInterval;

  globalThis.setTimeout = (fn, delay, ...args) => {
    let id;
    const wrapped = (...cbArgs) => {
      activeTimerIds.delete(id);
      return fn(...cbArgs);
    };
    id = mockedSetTimeout(wrapped, delay, ...args);
    activeTimerIds.add(id);
    return id;
  };
  globalThis.clearTimeout = (id) => {
    activeTimerIds.delete(id);
    return mockedClearTimeout(id);
  };
  globalThis.setInterval = (fn, delay, ...args) => {
    const id = mockedSetInterval(fn, delay, ...args);
    activeTimerIds.add(id);
    return id;
  };
  globalThis.clearInterval = (id) => {
    activeTimerIds.delete(id);
    return mockedClearInterval(id);
  };
}

function resetTrackedTimers() {
  if (!fakeTimersEnabled) return;
  activeTimerIds.clear();
  globalThis.setTimeout = realSetTimeout;
  globalThis.clearTimeout = realClearTimeout;
  globalThis.setInterval = realSetInterval;
  globalThis.clearInterval = realClearInterval;
  mock.timers.reset();
  fakeTimersEnabled = false;
}

function decorateMock(m) {
  const rawMock = m.mock;
  const mockCompat = {
    get calls() {
      return (rawMock?.calls ?? []).map((c) => c.arguments);
    },
    get results() {
      return (rawMock?.calls ?? []).map((c) => ({
        type: c.error ? 'throw' : 'return',
        value: c.result,
      }));
    },
    callCount: () => rawMock?.callCount?.() ?? 0,
    restore: () => rawMock?.restore?.(),
    resetCalls: () => rawMock?.resetCalls?.(),
  };
  return new Proxy(m, {
    get(target, prop, receiver) {
      if (prop === 'mock') return mockCompat;
      if (prop === 'mockRestore') return () => rawMock?.restore?.();
      if (prop === 'mockClear') return () => rawMock?.resetCalls?.();
      if (prop === 'mockImplementation') {
        return (nextImpl) => {
          rawMock?.mockImplementation?.(nextImpl);
          return receiver;
        };
      }
      if (prop === 'mockReturnValue') {
        return (val) => {
          rawMock?.mockImplementation?.(() => val);
          return receiver;
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

export const vi = {
  fn(impl) {
    const m = decorateMock(mock.fn(impl));
    activeMocks.push(m);
    return m;
  },
  spyOn(target, methodName) {
    const m = decorateMock(mock.method(target, methodName));
    activeMocks.push(m);
    return m;
  },
  restoreAllMocks() {
    while (activeMocks.length > 0) {
      const m = activeMocks.pop();
      if (m && typeof m.mock?.restore === 'function') {
        m.mock.restore();
      }
    }
    mock.restoreAll();
  },
  useFakeTimers() {
    enableTrackedTimers();
  },
  useRealTimers() {
    resetTrackedTimers();
  },
  advanceTimersByTime(ms) {
    mock.timers.tick(ms);
  },
  getTimerCount() {
    return activeTimerIds.size;
  },
};

function makeMatchers(received, msg, negate) {
  const check = (cond, detail) => {
    const passed = negate ? !cond : cond;
    if (!passed) {
      assert.fail(msg ? `${msg}: ${detail}` : detail);
    }
  };

  return {
    toBe(expected) {
      check(
        Object.is(received, expected),
        `Expected ${String(received)} to be ${String(expected)}`,
      );
    },
    toEqual(expected) {
      let ok = false;
      try {
        assert.deepStrictEqual(received, expected);
        ok = true;
      } catch {
        ok = false;
      }
      check(ok, `Expected deep equality with ${JSON.stringify(expected)}`);
    },
    toMatchObject(expected) {
      const matchesSubset = (actual, subset) => {
        if (subset === null || typeof subset !== 'object') return Object.is(actual, subset);
        if (actual === null || typeof actual !== 'object') return false;
        if (Array.isArray(subset)) {
          return (
            Array.isArray(actual) &&
            actual.length === subset.length &&
            subset.every((v, i) => matchesSubset(actual[i], v))
          );
        }
        return Object.entries(subset).every(
          ([k, v]) => Object.hasOwn(actual, k) && matchesSubset(actual[k], v),
        );
      };
      check(
        matchesSubset(received, expected),
        `Expected object to match ${JSON.stringify(expected)}`,
      );
    },
    toBeNull() {
      check(received === null, `Expected ${String(received)} to be null`);
    },
    toBeDefined() {
      check(received !== undefined, 'Expected value to be defined');
    },
    toBeUndefined() {
      check(received === undefined, `Expected ${String(received)} to be undefined`);
    },
    toBeTruthy() {
      check(Boolean(received), `Expected ${String(received)} to be truthy`);
    },
    toBeFalsy() {
      check(!received, `Expected ${String(received)} to be falsy`);
    },
    toBeGreaterThan(n) {
      check(received > n, `Expected ${String(received)} > ${String(n)}`);
    },
    toBeGreaterThanOrEqual(n) {
      check(received >= n, `Expected ${String(received)} >= ${String(n)}`);
    },
    toBeLessThan(n) {
      check(received < n, `Expected ${String(received)} < ${String(n)}`);
    },
    toBeLessThanOrEqual(n) {
      check(received <= n, `Expected ${String(received)} <= ${String(n)}`);
    },
    toBeCloseTo(expected, numDigits = 2) {
      const diff = Math.abs(received - expected);
      const tol = 10 ** -numDigits / 2;
      check(
        Number.isFinite(diff) && diff < tol,
        `Expected ${String(received)} to be close to ${String(expected)} (digits=${numDigits})`,
      );
    },
    toContain(item) {
      const ok =
        typeof received === 'string'
          ? received.includes(String(item))
          : Array.isArray(received)
            ? received.includes(item)
            : false;
      check(ok, `Expected target to contain ${String(item)}`);
    },
    toMatch(pattern) {
      const re = typeof pattern === 'string' ? new RegExp(pattern) : pattern;
      check(re.test(String(received)), `Expected ${String(received)} to match ${String(re)}`);
    },
    toHaveLength(len) {
      check(
        received?.length === len,
        `Expected length ${String(len)}, got ${String(received?.length)}`,
      );
    },
    toThrow() {
      let threw = false;
      try {
        received();
      } catch {
        threw = true;
      }
      check(threw, 'Expected function to throw');
    },
    toHaveBeenCalled() {
      const calls = received?.mock?.callCount?.() ?? 0;
      check(calls > 0, `Expected at least 1 call, got ${calls}`);
    },
    toHaveBeenCalledTimes(count) {
      const calls = received?.mock?.callCount?.() ?? 0;
      check(calls === count, `Expected ${count} calls, got ${calls}`);
    },
    toHaveBeenCalledWith(...expectedArgs) {
      const calls = received?.mock?.calls ?? [];
      const matched = calls.some((args) => {
        try {
          assert.deepStrictEqual(args, expectedArgs);
          return true;
        } catch {
          return false;
        }
      });
      check(matched, `Expected call with args ${JSON.stringify(expectedArgs)}`);
    },
  };
}

export function expect(received, message) {
  return {
    ...makeMatchers(received, message, false),
    not: makeMatchers(received, message, true),
  };
}

export { after as afterAll, afterEach, before as beforeAll, beforeEach, describe, it, test };
