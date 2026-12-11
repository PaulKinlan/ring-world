// Prompt construction and fixed JSON schema parser for Chrome LanguageModel (#4917, design 49).
import type { FieldNoteFacts } from '@arcward/sim';
import { MODEL_NOTE_MAX_CHARS } from './verify.ts';

export const FIELD_NOTE_SYSTEM_PROMPT =
  'You are a field naturalist writing a short observation note for a photograph on an orbital ring. ' +
  'Respond ONLY with JSON matching {"sentences": [string, ...]} containing 2 or 3 plain sentences. ' +
  'Use only the exact place names, feature names, species names, weather, temperature, light, and ' +
  'ground facts provided. Do not invent any new names, creatures, landforms, weather, or commentary.';

/** Fixed JSON response shape passed to `LanguageModel` (`responseConstraint`). */
export const FIELD_NOTE_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    sentences: {
      type: 'array',
      minItems: 2,
      maxItems: 3,
      items: { type: 'string' },
    },
  },
  required: ['sentences'],
  additionalProperties: false,
} as const;

/** Formats allow-listed generated `FieldNoteFacts` concisely for the model. */
export function buildFactsBrief(facts: FieldNoteFacts): string {
  const lines: string[] = [];
  if (facts.province) lines.push(`province: ${facts.province.name}`);
  if (facts.place) lines.push(`sector: ${facts.place.sector}`);
  if (facts.terrain) {
    const t = facts.terrain;
    lines.push(
      `terrain: form=${t.form}, aboveGroundM=${Math.round(t.aboveGroundM)}, material=${t.material ?? 'none'}, water=${t.water ?? 'none'}`,
    );
  }
  if (facts.subject) {
    const s = facts.subject;
    lines.push(
      `subject: kind=${s.kind}, distanceM=${s.distanceM === null ? 'none' : Math.round(s.distanceM)}, water=${s.water ?? 'none'}`,
    );
  }
  if (facts.features.length > 0) {
    lines.push(
      `features: ${facts.features
        .map((f) => `${f.name} (${f.kind}, ${Math.round(f.distanceM)}m, ${f.heading})`)
        .join('; ')}`,
    );
  } else {
    lines.push('features: none');
  }
  if (facts.lineages.length > 0) {
    lines.push(
      `lineages: ${facts.lineages
        .map(
          (l) => `${l.name} (${l.kingdom}, ${l.surface}${l.body ? `, ${l.body}` : ''}, ${l.share})`,
        )
        .join('; ')}`,
    );
  } else {
    lines.push('lineages: none');
  }
  if (facts.weather) {
    const w = facts.weather;
    lines.push(
      `weather: sky=${w.sky}, precip=${w.precip}(${w.precipLevel}), wind=${w.wind}(${w.windHeading}), air=${w.air}, storm=${w.storm}, tempC=${Math.round(w.tempC)}`,
    );
  } else {
    lines.push('weather: none');
  }
  if (facts.season) lines.push(`season: ${facts.season}`);
  lines.push(
    `light: scheme=${facts.star.scheme}, phase=${facts.star.phase}, elevationDeg=${Math.round(facts.star.elevationDeg)}, inFrame=${facts.star.inFrame}, eclipse=${facts.eclipse}`,
  );
  return `Facts:\n${lines.join('\n')}`;
}

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  const match = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return match?.[1] ? match[1].trim() : trimmed;
}

function sanitizeNoteSentence(raw: string): string {
  let cleaned = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    const isControl =
      (code <= 0x1f && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
      (code >= 0x7f && code <= 0x9f);
    cleaned += isControl ? ' ' : raw[i];
  }
  return cleaned.replace(/\s+/g, ' ').trim();
}

/** Validates and flattens `{"sentences": [...]}` from `LanguageModel` into clean prose, or null. */
export function parseModelNoteResponse(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonFences(raw));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (!Object.hasOwn(parsed, 'sentences')) return null;
  const sentencesRaw = (parsed as { sentences: unknown }).sentences;
  if (!Array.isArray(sentencesRaw) || sentencesRaw.length < 2 || sentencesRaw.length > 3) {
    return null;
  }
  const clean: string[] = [];
  for (const item of sentencesRaw) {
    if (typeof item !== 'string') return null;
    const text = sanitizeNoteSentence(item);
    if (!text) return null;
    clean.push(/[.!?]$/.test(text) ? text : `${text}.`);
  }
  const joined = clean.join(' ');
  return joined.length > 0 && joined.length <= MODEL_NOTE_MAX_CHARS ? joined : null;
}
