// Lifecycle, nullish-input, MessageChannel failure, and pending-port leak regression tests
// for the 8 M3/M5 world & gameplay feature flags in apps/web/src/flags/.
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import buildingFlag from './building.ts';
import diggingFlag from './digging.ts';
import ecologyFlag from './ecology.ts';
import faunaFlag from './fauna.ts';
import gearFlag from './gear.ts';
import physicalArtifactsFlag from './physical-artifacts.ts';
import survivalFlag from './survival.ts';
import weatherFlag from './weather.ts';

const PORT_FLAGS: readonly FeatureFlag[] = [
  buildingFlag,
  diggingFlag,
  gearFlag,
  faunaFlag,
  ecologyFlag,
  weatherFlag,
  physicalArtifactsFlag,
];

const ALL_WORLD_GAMEPLAY_FLAGS: readonly FeatureFlag[] = [...PORT_FLAGS, survivalFlag];

function fakeApp(flagName: string): App {
  const { spec } = ringSpecFromName('amber-reach');
  return {
    spec,
    address: { ring: 'amber-reach', overrides: {}, flags: [flagName] },
    flags: [flagName],
    readLiveView: () => ({
      tick: 1,
      pos: { ts0: 0, s: 10, u: 0, h: 12 },
      look: [0, 0],
    }),
    readCurrentView: () => ({
      pos: { ts0: 0, s: 10, u: 0, h: 12 },
      look: [0, 0],
      timeS: 0,
      mode: 'walk',
    }),
  } as unknown as App;
}

describe('flags/world-gameplay lifecycle & port safety', () => {
  it('guards nullish, array, and primitive inputs in configure() and apply()', () => {
    for (const flag of ALL_WORLD_GAMEPLAY_FLAGS) {
      if (flag.configure) {
        expect(flag.configure(null as never)).toBeUndefined();
        expect(flag.configure(undefined as never)).toBeUndefined();
        expect(flag.configure([] as never)).toBeUndefined();
        expect(flag.configure('bad' as never)).toBeUndefined();
      }
      expect(flag.apply?.(null as unknown as App)).toBeUndefined();
      expect(flag.apply?.(undefined as unknown as App)).toBeUndefined();
      expect(flag.apply?.([] as unknown as App)).toBeUndefined();
      if (flag !== gearFlag) {
        expect(flag.apply?.({ spec: null } as unknown as App)).toBeUndefined();
        expect(flag.apply?.({ spec: [] } as unknown as App)).toBeUndefined();
      }
    }
  });

  it('survives throwing MessageChannel constructors without leaking or crashing', () => {
    const original = globalThis.MessageChannel;
    class ThrowingMessageChannel {
      constructor() {
        throw new Error('MessageChannel disabled');
      }
    }
    try {
      (globalThis as unknown as { MessageChannel: unknown }).MessageChannel =
        ThrowingMessageChannel;
      for (const flag of PORT_FLAGS) {
        const boot: Record<string, unknown> = { workers: () => null };
        const cleanup = flag.configure?.(boot as never);
        if (cleanup) {
          expect(() => cleanup()).not.toThrow();
          expect(() => cleanup()).not.toThrow();
        }
      }
    } finally {
      (globalThis as unknown as { MessageChannel: unknown }).MessageChannel = original;
    }
  });

  it('closes untransferred port2 when worker is nullish, lacks postMessage, or throws', () => {
    const original = globalThis.MessageChannel;
    const closedPorts: string[] = [];
    let channelSeq = 0;

    class StubMessageChannel {
      readonly port1: MessagePort;
      readonly port2: MessagePort;
      constructor() {
        const id = ++channelSeq;
        this.port1 = {
          close: () => {
            closedPorts.push(`p1-${id}`);
          },
        } as unknown as MessagePort;
        this.port2 = {
          close: () => {
            closedPorts.push(`p2-${id}`);
          },
        } as unknown as MessagePort;
      }
    }

    try {
      (globalThis as unknown as { MessageChannel: unknown }).MessageChannel = StubMessageChannel;
      for (const flag of PORT_FLAGS) {
        const variants: Array<() => unknown> = [
          () => null,
          () => ({}),
          () => ({
            postMessage() {
              throw new Error('postMessage failed');
            },
          }),
        ];
        for (const workerFactory of variants) {
          closedPorts.length = 0;
          const boot: { workers?: (kind: 'render' | 'sim', index?: number) => unknown } = {
            workers: workerFactory,
          };
          const cleanup = flag.configure?.(boot as never);
          expect(typeof cleanup).toBe('function');
          expect(() => boot.workers?.('render', 0)).not.toThrow();
          expect(closedPorts.some((tag) => tag.startsWith('p2-'))).toBe(true);
          cleanup?.();
          cleanup?.();
          expect(closedPorts.some((tag) => tag.startsWith('p1-'))).toBe(true);
        }
      }
    } finally {
      (globalThis as unknown as { MessageChannel: unknown }).MessageChannel = original;
    }
  });

  it('drains pendingPorts and closes both ports when apply() exits early on invalid app', () => {
    const original = globalThis.MessageChannel;
    const closedPorts: string[] = [];
    let channelSeq = 0;

    class StubMessageChannel {
      readonly port1: MessagePort;
      readonly port2: MessagePort;
      constructor() {
        const id = ++channelSeq;
        this.port1 = {
          close: () => {
            closedPorts.push(`p1-${id}`);
          },
        } as unknown as MessagePort;
        this.port2 = {
          close: () => {
            closedPorts.push(`p2-${id}`);
          },
        } as unknown as MessagePort;
      }
    }

    try {
      (globalThis as unknown as { MessageChannel: unknown }).MessageChannel = StubMessageChannel;
      for (const flag of PORT_FLAGS) {
        closedPorts.length = 0;
        const boot: Record<string, unknown> = {
          workers: () => ({
            postMessage() {},
          }),
        };
        const cleanupConfigure = flag.configure?.(boot as never);
        expect(typeof cleanupConfigure).toBe('function');

        // Aborted apply() with null app must claim & close both pending ports immediately.
        expect(flag.apply?.(null as unknown as App)).toBeUndefined();
        expect(closedPorts.some((tag) => tag.startsWith('p1-'))).toBe(true);
        expect(closedPorts.some((tag) => tag.startsWith('p2-'))).toBe(true);

        // Configure cleanup remains idempotent afterwards.
        expect(() => cleanupConfigure?.()).not.toThrow();
        expect(() => cleanupConfigure?.()).not.toThrow();
      }
    } finally {
      (globalThis as unknown as { MessageChannel: unknown }).MessageChannel = original;
    }
  });

  it('handles throwing location getters in physical-artifacts configure() and idempotent apply() teardown', () => {
    const throwingBoot = {
      get location() {
        throw new Error('blocked location');
      },
      workers: () => ({ postMessage() {} }),
    };
    const cleanupConfigure = physicalArtifactsFlag.configure?.(throwingBoot as never);
    expect(typeof cleanupConfigure).toBe('function');
    cleanupConfigure?.();
    cleanupConfigure?.();

    for (const flag of ALL_WORLD_GAMEPLAY_FLAGS) {
      const cleanup = flag.apply?.(fakeApp(flag.name));
      expect(typeof cleanup).toBe('function');
      expect(() => cleanup?.()).not.toThrow();
      expect(() => cleanup?.()).not.toThrow();
    }
  });
});
