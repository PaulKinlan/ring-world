// Narrow static re-export shim so the lazy HDR test pattern does not defeat `@arcward/render`
// tree-shaking via a dynamic namespace `import('@arcward/render')` (#4765).
export { CanvasOutput, HdrTestPattern } from '@arcward/render';
