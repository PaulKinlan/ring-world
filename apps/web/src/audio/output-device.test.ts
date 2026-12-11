import { describe, expect, it, vi } from 'vitest';
import {
  isAudioOutputSelectionSupported,
  listAudioOutputDevices,
  readCurrentAudioSinkId,
  resolveAudioSinkArgument,
  SILENT_AUDIO_SINK_ID,
  setAudioContextSinkId,
  watchAudioOutputChanges,
} from './output-device.ts';

describe('audio/output-device (AudioContext.setSinkId progressive helper, #4800)', () => {
  it('detects setSinkId support cleanly across instances and globals', () => {
    expect(isAudioOutputSelectionSupported({ setSinkId: async () => {} })).toBe(true);
    expect(isAudioOutputSelectionSupported({})).toBe(false);

    vi.stubGlobal('AudioContext', function MockCtx() {});
    (globalThis.AudioContext as unknown as { prototype: Record<string, unknown> }).prototype = {
      setSinkId: async () => {},
    };
    try {
      expect(isAudioOutputSelectionSupported()).toBe(true);
      vi.stubGlobal('AudioContext', undefined);
      expect(isAudioOutputSelectionSupported()).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('lists and sanitizes audiooutput devices safely when mediaDevices succeeds, rejects, or is absent', async () => {
    const empty = await listAudioOutputDevices(null);
    expect(empty).toEqual([]);

    const denied = await listAudioOutputDevices({
      mediaDevices: {
        enumerateDevices: async () => {
          throw new Error('permission denied');
        },
      },
    });
    expect(denied).toEqual([]);

    const devices = await listAudioOutputDevices({
      mediaDevices: {
        enumerateDevices: async () => [
          { deviceId: 'mic-1', kind: 'audioinput', label: 'Mic' },
          { deviceId: 'default', kind: 'audiooutput', label: '', groupId: 'g0' },
          { deviceId: 'default', kind: 'audiooutput', label: 'Duplicate Default', groupId: 'g0' },
          {
            deviceId: 'hdmi-1\u0007',
            kind: 'audiooutput',
            label: 'Studio\nMonitors\u001b[0m',
            groupId: 'g1',
          },
          { deviceId: 'dac-2', kind: 'audiooutput', label: '', groupId: 'g2' },
        ],
      },
    });

    expect(devices).toEqual([
      { deviceId: 'default', label: 'System Default Output', groupId: 'g0', isDefault: true },
      { deviceId: 'hdmi-1', label: 'StudioMonitors[0m', groupId: 'g1', isDefault: false },
      { deviceId: 'dac-2', label: 'Audio Output 3', groupId: 'g2', isDefault: false },
    ]);
  });

  it('resolves silent/default/device sink arguments and rejects invalid or unsafe strings', () => {
    expect(resolveAudioSinkArgument('')).toEqual({
      ok: true,
      arg: '',
      normalizedId: 'default',
      muted: false,
    });
    expect(resolveAudioSinkArgument('default')).toEqual({
      ok: true,
      arg: '',
      normalizedId: 'default',
      muted: false,
    });
    expect(resolveAudioSinkArgument(SILENT_AUDIO_SINK_ID)).toEqual({
      ok: true,
      arg: { type: 'none' },
      normalizedId: 'silent',
      muted: true,
    });
    expect(resolveAudioSinkArgument('usb-dac-42')).toEqual({
      ok: true,
      arg: 'usb-dac-42',
      normalizedId: 'usb-dac-42',
      muted: false,
    });
    expect(resolveAudioSinkArgument(123).ok).toBe(false);
    expect(resolveAudioSinkArgument('bad\nsink').ok).toBe(false);
    expect(resolveAudioSinkArgument('x'.repeat(300)).ok).toBe(false);
  });

  it('switches sinks cleanly while handling unsupported, closed, invalid, and rejected contexts', async () => {
    expect(await setAudioContextSinkId(null, 'dac-1')).toMatchObject({
      ok: false,
      reason: 'unsupported',
    });
    expect(
      await setAudioContextSinkId({ state: 'closed', setSinkId: async () => {} }, 'dac-1'),
    ).toMatchObject({
      ok: false,
      reason: 'closed',
    });

    const calls: unknown[] = [];
    const ctx = {
      state: 'running',
      sinkId: '',
      setSinkId: async (arg: unknown) => {
        calls.push(arg);
      },
    };
    expect(readCurrentAudioSinkId(ctx)).toBe('default');
    expect(readCurrentAudioSinkId({ sinkId: { type: 'none' } })).toBe('silent');
    expect(readCurrentAudioSinkId({ sinkId: 'hdmi-2' })).toBe('hdmi-2');

    expect(await setAudioContextSinkId(ctx, 'hdmi-2')).toEqual({
      ok: true,
      sinkId: 'hdmi-2',
      muted: false,
    });
    expect(await setAudioContextSinkId(ctx, 'silent')).toEqual({
      ok: true,
      sinkId: 'silent',
      muted: true,
    });
    expect(await setAudioContextSinkId(ctx, 'default')).toEqual({
      ok: true,
      sinkId: 'default',
      muted: false,
    });
    expect(calls).toEqual(['hdmi-2', { type: 'none' }, '']);

    expect(await setAudioContextSinkId(ctx, 'bad\u0000id')).toMatchObject({
      ok: false,
      reason: 'invalid-sink',
    });

    const failing = {
      state: 'running',
      setSinkId: async () => {
        throw new Error('NotAllowedError');
      },
    };
    expect(await setAudioContextSinkId(failing, 'hdmi-2')).toEqual({
      ok: false,
      reason: 'error',
      message: 'NotAllowedError',
    });
  });

  it('watches devicechange and sinkchange events and unsubscribes idempotently', () => {
    const mdTarget = new EventTarget();
    const ctxTarget = new EventTarget();
    let count = 0;
    const dispose = watchAudioOutputChanges(
      () => {
        count++;
      },
      {
        nav: { mediaDevices: mdTarget as never },
        ctx: ctxTarget as never,
      },
    );

    mdTarget.dispatchEvent(new Event('devicechange'));
    ctxTarget.dispatchEvent(new Event('sinkchange'));
    expect(count).toBe(2);

    dispose();
    dispose();
    mdTarget.dispatchEvent(new Event('devicechange'));
    ctxTarget.dispatchEvent(new Event('sinkchange'));
    expect(count).toBe(2);
  });
});
