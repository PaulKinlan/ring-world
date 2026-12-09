// Shared lore golden cases: history events, 24 calligraphic glyphs, and site inscriptions
// across all 5 ring presets, fingerprinted so Node and Chromium agree bit for bit.
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { fingerprint64 } from '@arcward/rng';
import { ringContext } from '../context/ring-context.ts';
import { generateRingHistory, generateSiteInscription, LORE_CONCEPT_IDS } from './index.ts';

export interface GoldenLoreData {
  presets: Record<
    string,
    {
      cultureSeed: number;
      styleFamily: string;
      historyFingerprint: string;
      glyphsFingerprint: string;
      inscriptionFingerprint: string;
    }
  >;
}

export function goldenLoreCases(): GoldenLoreData {
  const out: GoldenLoreData = { presets: {} };
  const encoder = new TextEncoder();

  for (const name of Object.keys(presets).sort()) {
    const spec = ringSpecFromName(`golden-${name}`, presets[name]).spec;
    const ctx = ringContext(spec);
    const history = generateRingHistory(spec);
    const glyphList = LORE_CONCEPT_IDS.map((c) => history.glyphs[c]);
    const ins0 = generateSiteInscription(ctx, history, `site-${name}-0`, {
      ts0: 2,
      s: 16,
      u: 40,
      h: 12,
    });
    const ins1 = generateSiteInscription(ctx, history, `site-${name}-1`, {
      ts0: Math.max(0, ctx.tilesAround0 - 1),
      s: 52,
      u: -Math.round(spec.widthM * 0.43),
      h: 24,
    });

    out.presets[name] = {
      cultureSeed: history.cultureSeed,
      styleFamily: history.styleFamily,
      historyFingerprint: fingerprint64(
        encoder.encode(
          JSON.stringify({
            cultureSeed: history.cultureSeed,
            styleFamily: history.styleFamily,
            ageBillionsY: history.ageBillionsY,
            events: history.events,
          }),
        ),
      ),
      glyphsFingerprint: fingerprint64(encoder.encode(JSON.stringify(glyphList))),
      inscriptionFingerprint: fingerprint64(encoder.encode(JSON.stringify([ins0, ins1]))),
    };
  }

  return out;
}
