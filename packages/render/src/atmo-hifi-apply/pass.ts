// URL-flag entry point for `?flags=atmo-hifi` (`AtmosphereHifiApplyPass`, supersedes legacy `AtmospherePass`).
import type { RenderPassFactory } from '@arcward/core';
import { AtmosphereHifiApplyPass, flag as atmoHifiFlag } from '../atmosphere-hifi/index.ts';

export const flag = atmoHifiFlag;

const factory: RenderPassFactory = () => new AtmosphereHifiApplyPass();
export default factory;
