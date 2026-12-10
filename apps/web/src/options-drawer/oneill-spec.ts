// Narrow tree-shakable re-export so `options-drawer/boot.ts` pulls only `sky/oneill.ts`
// instead of retaining the full `@arcward/render` namespace chunk (#4765).
export { buildOneillCylinderRingSpec } from '@arcward/render';
