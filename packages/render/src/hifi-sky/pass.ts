// URL-flag entry point for `?flags=atmo-hifi` (`HifiSkyPass`, supersedes legacy `SkyPass`).
import type { RenderPassFactory } from '@arcward/core';
import { flag as atmoHifiFlag, HifiSkyPass } from '../atmosphere-hifi/index.ts';

export const flag = atmoHifiFlag;

const factory: RenderPassFactory = () => new HifiSkyPass();
export default factory;
