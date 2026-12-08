// @arcward/detmath: deterministic maths for world generation (plan section 3, rule 1).
// Every function is built only from exactly specified operations (+ - * /, Math.sqrt,
// floor, integer and bit operations), so it returns the same bits on every engine and
// machine. Use these instead of Math.sin, Math.exp and friends in generation code.
// Public entry point. Other packages may import only from here.

export { datan, datan2 } from './atan.ts';
export { clamp, dsqrt, floorMod, fract, lerp, smoothstep } from './basic.ts';
export { dexp } from './exp.ts';
export { dhypot } from './hypot.ts';
export { dlog } from './log.ts';
export { dpow } from './pow.ts';
export { dcos, dsin, dtan } from './trig.ts';
