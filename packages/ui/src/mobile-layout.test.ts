import { describe, expect, it } from 'vitest';
import {
  classifyPhonePanel,
  inThumbZone,
  isPortrait,
  overlaps,
  PHONE_SHORT_SIDE_MAX_PX,
  PHONE_STAY_PANEL_IDS,
  phoneLayoutApplies,
  thumbZones,
} from './mobile-layout.ts';

describe('mobile-layout geometry & viewport guards', () => {
  it('computes left and right thumb zones and clamps non-finite/negative dimensions to 0', () => {
    const [left, right] = thumbZones(900, 400);
    expect(left).toEqual({ left: 0, top: 160, right: 300, bottom: 400 });
    expect(right).toEqual({ left: 600, top: 160, right: 900, bottom: 400 });

    const [zL, zR] = thumbZones(Number.NaN, -50);
    expect(zL).toEqual({ left: 0, top: 0, right: 0, bottom: 0 });
    expect(zR).toEqual({ left: 0, top: 0, right: 0, bottom: 0 });
  });

  it('guards nullish and non-finite boxes in overlaps() and inThumbZone()', () => {
    const box = { left: 10, top: 200, right: 50, bottom: 260 };
    expect(inThumbZone(box, 900, 400)).toBe(true);
    expect(inThumbZone(box, 0, 400)).toBe(false);
    expect(inThumbZone(box, Number.NaN, 400)).toBe(false);
    expect(inThumbZone({ left: 0, top: Number.NaN, right: 20, bottom: 250 }, 900, 400)).toBe(false);
    expect(inThumbZone(null as unknown as typeof box, 900, 400)).toBe(false);
    expect(overlaps(box, null as unknown as typeof box)).toBe(false);
    expect(overlaps(box, { left: Number.POSITIVE_INFINITY, top: 0, right: 100, bottom: 300 })).toBe(
      false,
    );
  });

  it('guards nullish windows, throwing/undefined matchMedia, and non-positive viewport sizes', () => {
    expect(isPortrait(null as unknown as Window)).toBe(false);
    expect(isPortrait({ innerWidth: 390, innerHeight: 844 } as Window)).toBe(true);
    expect(isPortrait({ innerWidth: 844, innerHeight: 390 } as Window)).toBe(false);
    expect(isPortrait({ innerWidth: Number.NaN, innerHeight: 844 } as Window)).toBe(false);

    expect(phoneLayoutApplies(null as unknown as Window)).toBe(false);
    expect(
      phoneLayoutApplies({
        innerWidth: 844,
        innerHeight: 390,
        matchMedia: () => undefined as unknown as MediaQueryList,
      } as unknown as Window),
    ).toBe(false);
    expect(
      phoneLayoutApplies({
        innerWidth: 844,
        innerHeight: 390,
        matchMedia: () => {
          throw new Error('matchMedia unavailable');
        },
      } as unknown as Window),
    ).toBe(false);
    expect(
      phoneLayoutApplies({
        innerWidth: 0,
        innerHeight: 390,
        matchMedia: () => ({ matches: true }) as MediaQueryList,
      } as unknown as Window),
    ).toBe(false);
    expect(
      phoneLayoutApplies({
        innerWidth: Number.NaN,
        innerHeight: 390,
        matchMedia: () => ({ matches: true }) as MediaQueryList,
      } as unknown as Window),
    ).toBe(false);
    expect(
      phoneLayoutApplies({
        innerWidth: 844,
        innerHeight: PHONE_SHORT_SIDE_MAX_PX - 1,
        matchMedia: () => ({ matches: true }) as MediaQueryList,
      } as unknown as Window),
    ).toBe(true);
    expect(
      phoneLayoutApplies({
        innerWidth: 1024,
        innerHeight: PHONE_SHORT_SIDE_MAX_PX,
        matchMedia: () => ({ matches: true }) as MediaQueryList,
      } as unknown as Window),
    ).toBe(false);
  });

  it('classifies M2-M6 and unknown panels into the phone sheet while keeping HUD/touch controls in place', () => {
    expect(classifyPhonePanel('survey-readout')).toBe('top-centre');
    expect(classifyPhonePanel('controls-hint')).toBe('bottom-centre');
    expect(classifyPhonePanel('audio-captions')).toBe('bottom-centre');
    for (const id of PHONE_STAY_PANEL_IDS) {
      expect(classifyPhonePanel(id), id).toBe('stay');
    }
    for (const id of [
      'ring-picker',
      'time',
      'atlas',
      'craft',
      'weather-hud',
      'cairns',
      'echo-stones',
      'world-markings',
      'flag-hub',
      'tool-dock',
      'future-m7-panel',
    ]) {
      expect(classifyPhonePanel(id), id).toBe('sheet');
    }
    expect(classifyPhonePanel('')).toBe('stay');
    expect(classifyPhonePanel(null)).toBe('stay');
  });
});
