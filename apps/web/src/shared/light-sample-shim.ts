// Narrow static re-export shim so lazy callers of `createLightSample`/`lightAtInto` do not
// defeat `@arcward/light` tree-shaking via dynamic namespace `import('@arcward/light')` (#4765).
export { createLightSample, lightAtInto } from '@arcward/light';
