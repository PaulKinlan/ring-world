import { describe, expect, it } from 'vitest';
import { MOBILE_LAYOUT_FLAG, mobileLayoutUiApi } from './mobile-layout-api.ts';

describe('mobileLayoutUiApi', () => {
  it('turns the phone layout on only with its flag', () => {
    expect(mobileLayoutUiApi({ flags: [] })).toEqual({});
    expect(mobileLayoutUiApi({ flags: ['input-touch-and-drag-look'] })).toEqual({});
    expect(mobileLayoutUiApi({ flags: [MOBILE_LAYOUT_FLAG] })).toEqual({ mobileLayout: true });
    expect(mobileLayoutUiApi({ flags: undefined as unknown as string[] })).toEqual({});
  });
});
