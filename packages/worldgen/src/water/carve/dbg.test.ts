import { presets, ringSpecFromName } from '@arcward/ringspec';
import { it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { provinceIdAt } from '../network/province.ts';
import { provinceCarve, SEG_FADE_IN, SEG_FADE_OUT } from './prepare.ts';

it('dbg', () => {
  const ctx = ringContext(ringSpecFromName('amber-reach', presets.small).spec);
  const id = provinceIdAt(ctx, Math.floor(ctx.tilesAround0 / 3), 0, ctx.halfWidthM * 0.15);
  const p = provinceCarve(ctx, id);
  let k = 0;
  for (let i = 0; i < p.count; i++) {
    if (((p.flags[i] as number) & (SEG_FADE_IN | SEG_FADE_OUT)) !== 0) continue;
    if ((p.ha[i] as number) > (p.ha[k] as number)) k = i;
  }
  const f = (i: number) =>
    `seg ${i} a(${p.ax[i]},${p.ay[i]}) b(${p.bx[i]},${p.by[i]}) s ${p.sa[i]?.toFixed(2)}->${p.sb[i]?.toFixed(2)} hw ${p.ha[i]?.toFixed(1)}->${p.hb[i]?.toFixed(1)} d ${p.da[i]?.toFixed(2)} flags ${p.flags[i]} valley ${p.valley[i]?.toFixed(0)}`;
  console.log('widest', f(k));
  for (let i = 0; i < p.count; i++)
    if (
      (p.bx[i] === p.ax[k] && p.by[i] === p.ay[k]) ||
      (p.ax[i] === p.bx[k] && p.ay[i] === p.by[k])
    )
      console.log(f(i));
  console.log('cell', p.cellM, 'count', p.count);
  const sAbs = p.originS + (p.ax[78] as number);
  const u = p.originU + (p.ay[78] as number);
  for (const du of [-300, 300])
    for (const ds of [-300, 300]) {
      const pid = provinceIdAt(ctx, Math.floor((sAbs + ds) / 64), (sAbs + ds) % 64, u + du);
      if (pid === id) continue;
      const q = provinceCarve(ctx, pid);
      for (let i = 0; i < q.count; i++) {
        const bs = q.originS + (q.bx[i] as number);
        const bu = q.originU + (q.by[i] as number);
        if (Math.abs(bs - sAbs) < 1 && Math.abs(bu - u) < 1)
          console.log(
            'upstream',
            pid,
            `seg ${i} s ${q.sa[i]}->${q.sb[i]} hw ${q.ha[i]}->${q.hb[i]} flags ${q.flags[i]}`,
          );
      }
    }
});
