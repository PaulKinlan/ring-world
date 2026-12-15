import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';

const stopSpy = vi.fn();
const attachSoundMixerSpy = vi.fn(() => ({ stop: stopSpy }));

vi.mock('../sound-mixer/boot.ts', () => ({
  attachSoundMixer: attachSoundMixerSpy,
}));

const { default: flag, AMBIENT_MIXER_FLAG } = await import('./ambient-mixer.ts');

describe('flags/ambient-mixer deprecated alias (#6568)', () => {
  beforeEach(() => {
    stopSpy.mockClear();
    attachSoundMixerSpy.mockClear();
  });

  it('declares deprecated lifecycle metadata and stays opt-in without hub listing', () => {
    expect(AMBIENT_MIXER_FLAG).toBe('ambient-mixer');
    expect(flag.name).toBe('ambient-mixer');
    expect(flag.stage).toBe('deprecated');
    expect(flag.ownerIssue).toBe(6568);
    expect(flag.defaultEnabled).toBeUndefined();
    expect(flag.defaults).toBeUndefined();
    expect(flag.hub).toBeUndefined();
  });

  it('delegates explicit ?flags=ambient-mixer to attachSoundMixer and stops idempotently', async () => {
    const app = {
      flags: ['ambient-mixer'],
      address: { flags: ['ambient-mixer'] },
    } as unknown as App;
    const dispose = flag.apply?.(app);
    expect(typeof dispose).toBe('function');
    await vi.dynamicImportSettled();
    expect(attachSoundMixerSpy).toHaveBeenCalledTimes(1);
    expect(attachSoundMixerSpy).toHaveBeenCalledWith(app, { mountTrigger: true });
    dispose?.();
    dispose?.();
    expect(stopSpy).toHaveBeenCalledTimes(1);
  });

  it('passes mountTrigger: false when ambient-mixer is not explicit in address.flags', async () => {
    const app = { flags: ['ambient-mixer'], address: { flags: [] } } as unknown as App;
    const dispose = flag.apply?.(app);
    await vi.dynamicImportSettled();
    expect(attachSoundMixerSpy).toHaveBeenCalledWith(app, { mountTrigger: false });
    dispose?.();
  });

  it('skips mounting when sound-mixer is already active in app.flags or address.flags', async () => {
    const withAppFlag = {
      flags: ['ambient-mixer', 'sound-mixer'],
      address: { flags: ['ambient-mixer'] },
    } as unknown as App;
    const withAddrFlag = {
      flags: ['ambient-mixer'],
      address: { flags: ['ambient-mixer', 'sound-mixer'] },
    } as unknown as App;
    expect(flag.apply?.(withAppFlag)).toBeUndefined();
    expect(flag.apply?.(withAddrFlag)).toBeUndefined();
    await vi.dynamicImportSettled();
    expect(attachSoundMixerSpy).not.toHaveBeenCalled();
  });

  it('does not mount when disposed before the dynamic import settles', async () => {
    const app = {
      flags: ['ambient-mixer'],
      address: { flags: ['ambient-mixer'] },
    } as unknown as App;
    const dispose = flag.apply?.(app);
    dispose?.();
    await vi.dynamicImportSettled();
    expect(attachSoundMixerSpy).not.toHaveBeenCalled();
    expect(stopSpy).not.toHaveBeenCalled();
  });
});
