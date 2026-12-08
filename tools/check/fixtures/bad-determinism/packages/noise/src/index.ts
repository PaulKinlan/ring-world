/** Uses **bold** docs: fine. */
export const a = Math.sin(1);
export const b = 2 ** 3;
export const c = Math.random();
export const d = Date.now();
// Math.cos(1) in a comment is fine
export const e = Math.sqrt(2) * Math.imul(3, 4);
export const f = Math
  .cos(1);
export const g = 2 **
  -3;
export const h = 'Math.tan(1) and 2 ** 3 in a string are fine';
export const i = `so is Math.exp(1) in a template, but not ${Math.log(2)} in code`;
export const quote = /'/;
export const j = Math.tan(1);
export const stars = /[**]/.test('x') ? 6 / 2 / 1 : 0;
