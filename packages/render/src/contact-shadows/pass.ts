// URL-flag entry point for `?flags=render-shadows` (`ContactShadowsRenderPass`, order 155, #1056).
import type { RenderPassFactory } from '@arcward/core';
import { createContactShadowsRenderPass } from '../shadows/contact-pass.ts';
import { flag as shadowsFlag } from '../shadows/pass.ts';

export const flag = shadowsFlag;

const factory: RenderPassFactory = createContactShadowsRenderPass;
export default factory;
