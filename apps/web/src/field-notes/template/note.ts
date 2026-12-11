// A field note from templates, no model needed (idea W9, design 49, task
// `web-field-note-template`, #4916). Two or three plain sentences written from the facts the
// sim gathers for a photo (`fieldNoteFacts`): where the camera stands, what is in the frame or
// growing here, and the light and weather. Every word comes from this file or from the facts,
// so the note is as true as they are and holds nobody's text. The same facts and seed always
// give the same note; the seed only chooses between sentence shapes.
import type {
  FieldNoteFacts,
  FieldNoteFeature,
  FieldNoteHeading,
  FieldNoteLineage,
  FieldNotePose,
  FieldNoteTerrain,
} from '@arcward/sim';

type Rand = () => number;

function mulberry32(seed: number): Rand {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b_79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function pick<T>(rand: Rand, options: readonly T[]): T {
  return options[Math.min(options.length - 1, Math.floor(rand() * options.length))] as T;
}

function cap(text: string): string {
  return text.length > 0 ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

function lowerFirst(text: string): string {
  return text.length > 0 ? text.charAt(0).toLowerCase() + text.slice(1) : text;
}

function a(word: string): string {
  return `${/^[aeiou]/i.test(word) ? 'an' : 'a'} ${word}`;
}

function list(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** "about 210 m", "about 1.2 km", "about 14 km". */
function distance(m: number): string {
  const d = Number.isFinite(m) ? Math.max(0, m) : 0;
  if (d < 950) return `about ${Math.max(10, Math.round(d / 10) * 10)} m`;
  if (d < 9950) return `about ${String(Math.round(d / 100) / 10)} km`;
  return `about ${Math.round(d / 1000)} km`;
}

const GROUND_ADJECTIVE: Readonly<Record<string, string>> = {
  grass: 'grassy',
  rock: 'rocky',
  sand: 'sandy',
  snow: 'snow-covered',
};

/** Where the camera is, as "on rolling, grassy ground" or "about 690 m above a cliff". */
function stance(terrain: FieldNoteTerrain): string {
  const ground = (terrain.material && GROUND_ADJECTIVE[terrain.material]) || '';
  const aloft = terrain.aboveGroundM >= 20;
  let onGround: string;
  let below: string;
  switch (terrain.form) {
    case 'open-water':
      below =
        terrain.water === 'sea'
          ? 'the open sea'
          : terrain.water === 'lake'
            ? 'a lake'
            : 'open water';
      onGround = `out on ${below}`;
      break;
    case 'shore':
      if (terrain.water === 'river') below = 'the edge of a river';
      else if (terrain.water === 'stream') below = 'the bank of a stream';
      else if (terrain.water === 'lake') below = 'a lake shore';
      else if (terrain.water === 'sea') below = 'the sea shore';
      else below = "the water's edge";
      onGround = `at ${below}`;
      break;
    case 'flat':
      below = ground ? `level, ${ground} ground` : 'level ground';
      onGround = `on ${below}`;
      break;
    case 'rolling':
      below = ground ? `rolling, ${ground} ground` : 'rolling ground';
      onGround = `on ${below}`;
      break;
    case 'steep':
      below = ground ? `a steep, ${ground} slope` : 'a steep slope';
      onGround = `on ${below}`;
      break;
    case 'cliff':
      below = ground ? `${a(ground)} cliff` : 'a cliff';
      onGround = `on ${below}`;
      break;
    default:
      below = 'the bare foundation of the ring';
      onGround = `on ${below}`;
  }
  return aloft ? `from ${distance(terrain.aboveGroundM)} above ${below}` : onGround;
}

function placeSentence(facts: FieldNoteFacts, rand: Rand): string {
  const province = facts.province ? `the ${facts.province.name} province` : '';
  const sector = facts.place ? `sector ${facts.place.sector}` : '';
  const where = [province, sector].filter(Boolean).join(', ') || 'the ring';
  const how = facts.terrain ? stance(facts.terrain) : '';
  const inWhere = where === 'the ring' ? 'on the ring' : `in ${where}`;
  const shapes = [
    () => `Taken ${how ? `${how} ` : ''}${inWhere}.`,
    () => `A photograph from ${where}${how ? `, taken ${how}` : ''}.`,
  ];
  if (how) {
    const aloft = how.startsWith('from ');
    shapes.push(() => `${cap(where)}: the ${aloft ? 'view' : 'camera'} is ${how}.`);
  }
  return pick(rand, shapes)();
}

const FEATURE_NOUN: Readonly<Record<FieldNoteFeature['kind'], string>> = {
  peak: 'peak',
  ridge: 'ridge',
  canyon: 'canyon',
  basin: 'basin',
  vista: 'lookout',
  shore: 'stretch of shore',
  waterfall: 'waterfall',
};

const HEADING_WORDS: Readonly<Record<FieldNoteHeading, string>> = {
  spinward: 'to spinward',
  antispinward: 'to antispinward',
  'plus-rim': 'toward the rim',
  'minus-rim': 'toward the rim',
};

const HEADING_ADVERB: Readonly<Record<FieldNoteHeading, string>> = {
  spinward: 'spinward',
  antispinward: 'antispinward',
  'plus-rim': 'rimward',
  'minus-rim': 'rimward',
};

/** "a ridge", or nothing when the name says it already ("Maborpi Ridge"). */
function featureNoun(f: FieldNoteFeature): string {
  const noun = FEATURE_NOUN[f.kind] ?? 'landmark';
  const key = noun.split(' ').pop() ?? noun;
  return f.name.toLowerCase().includes(key) ? '' : a(noun);
}

function featureSentence(features: readonly FieldNoteFeature[], rand: Rand): string {
  const first = features[0] as FieldNoteFeature;
  const others = features.slice(1).map((f) => f.name as string);
  const noun = featureNoun(first);
  const off = `${distance(first.distanceM)} off ${HEADING_WORDS[first.heading] ?? 'ahead'}`;
  const shapes = [
    () =>
      `${cap(first.name)}${noun ? `, ${noun},` : ''} lies ${off}${others.length > 0 ? `, with ${list(others)} also in the frame` : ''}.`,
    () =>
      `The picture takes in ${first.name}${noun ? `, ${noun}` : ','} ${off}${others.length > 0 ? `, and ${list(others)} beyond` : ''}.`,
    () =>
      `In the frame: ${list(
        features.map((f) => {
          const n = featureNoun(f);
          return `${f.name} (${n ? `${n}, ` : ''}${distance(f.distanceM)} off)`;
        }),
      )}.`,
  ];
  return pick(rand, shapes)();
}

const SURFACE_ADJECTIVE: Readonly<Record<FieldNoteLineage['surface'], string>> = {
  bark: 'bark-skinned',
  scale: 'scaled',
  fur: 'furred',
  chitin: 'hard-shelled',
  glassy: 'glassy',
};

const BODY_NOUN: Readonly<Record<NonNullable<FieldNoteLineage['body']>, string>> = {
  grazer: 'grazer',
  glider: 'glider',
  shoaler: 'shoaler',
  burrower: 'burrower',
  construct: 'construct',
};

const KINGDOM_NOUN: Readonly<Record<FieldNoteLineage['kingdom'], string>> = {
  flora: 'plant',
  fauna: 'animal',
  drifters: 'drifter',
};

/** "a glassy plant", "a hard-shelled glider". */
function describe(l: FieldNoteLineage): string {
  const noun = (l.body && BODY_NOUN[l.body]) || KINGDOM_NOUN[l.kingdom] || 'living thing';
  const adjective = SURFACE_ADJECTIVE[l.surface];
  return a(adjective ? `${adjective} ${noun}` : noun);
}

function lifeSentence(lineages: readonly FieldNoteLineage[], rand: Rand): string {
  // Plants root and cover ground; drifters and animals are met with.
  const plants = lineages.filter((l) => l.body === null && l.kingdom === 'flora');
  const creatures = lineages.filter((l) => l.body !== null || l.kingdom !== 'flora');
  const met = (l: FieldNoteLineage): string =>
    `${l.name}, ${describe(l)}, ${l.share === 'scattered' ? 'turns up here now and then' : 'is common here'}`;
  const lead = plants[0];
  if (!lead) {
    const [one, two] = creatures;
    if (!one) return '';
    return `${cap(met(one))}${two ? `; ${met(two)} too` : ''}.`;
  }
  const rest = plants.slice(1).map((l) => l.name as string);
  const creature = creatures[0];
  const tail = creature ? `; ${met(creature)} too` : '';
  const amount =
    lead.share === 'dominant' ? 'mostly' : lead.share === 'common' ? 'largely' : 'thinly';
  const cover =
    lead.share === 'dominant'
      ? 'covers most of the ground here'
      : lead.share === 'common'
        ? 'is common here'
        : 'grows here and there';
  const shapes = [
    () =>
      `${cap(lead.name)}, ${describe(lead)}, ${cover}${rest.length > 0 ? `, with ${list(rest)} among it` : ''}${tail}.`,
    () =>
      `The growth here is ${amount} ${lead.name}, ${describe(lead)}${rest.length > 0 ? `, mixed with ${list(rest)}` : ''}${tail}.`,
  ];
  return pick(rand, shapes)();
}

function subjectSentence(facts: FieldNoteFacts): string {
  const subject = facts.subject;
  if (!subject) return '';
  if (subject.kind === 'arch') return 'The view runs out to the far arch of the ring.';
  if (subject.kind === 'sky') return 'Most of the frame is open sky.';
  const away = subject.distanceM === null ? '' : ` ${distance(subject.distanceM)} away`;
  if (subject.kind === 'water') {
    const what = subject.water === 'sea' ? 'the sea' : subject.water ? a(subject.water) : 'water';
    return `The middle of the frame rests on ${what}${away}.`;
  }
  return `The middle of the frame rests on ground${away}.`;
}

function lightClause(facts: FieldNoteFacts): string {
  const { star, eclipse } = facts;
  if (star.scheme === 'artificial') {
    if (star.phase === 'night') return "The ring's lights are down";
    if (star.phase === 'dawn') return "The ring's lights are coming up";
    if (star.phase === 'dusk') return "The ring's lights are dimming";
    return "The ring's lights are on full";
  }
  if (eclipse === 'total') return 'A shadow square covers the star and it is night';
  if (eclipse === 'partial') {
    if (star.phase === 'dawn') return 'A shadow square is sliding off the star';
    if (star.phase === 'dusk') return 'A shadow square is sliding across the star';
    return 'A shadow square hides part of the star';
  }
  const framed = star.inFrame ? ' and in the frame' : '';
  if (star.phase === 'night') return 'It is night';
  if (star.phase === 'dawn') return `It is dawn and the star is low${framed}`;
  if (star.phase === 'dusk') return `It is dusk and the star is low${framed}`;
  const height =
    star.elevationDeg >= 60 ? 'high overhead' : star.elevationDeg >= 20 ? 'well up' : 'low';
  return `The star is ${height}${framed}`;
}

const SEASON_WORD: Readonly<Record<NonNullable<FieldNoteFacts['season']>, string>> = {
  'spring-bloom': 'spring',
  'summer-peak': 'summer',
  'autumn-drift': 'autumn',
  'winter-refuge': 'winter',
};

function skySentence(facts: FieldNoteFacts, rand: Rand): string {
  const light = lightClause(facts);
  const w = facts.weather;
  if (!w) return `${light}.`;
  const sky =
    w.sky === 'clear' ? 'a clear sky' : w.sky === 'broken' ? 'broken cloud' : 'an overcast sky';
  const extras: string[] = [];
  if (w.precip !== 'none' && w.precipLevel !== 'none') {
    if (w.precip === 'dust')
      extras.push(w.precipLevel === 'heavy' ? 'thick blowing dust' : 'blowing dust');
    else extras.push(`${w.precipLevel} ${w.precip}`);
  }
  const blowing = HEADING_ADVERB[w.windHeading] ?? '';
  if (w.wind === 'calm') extras.push('still air');
  else {
    const wind =
      w.wind === 'breeze' ? 'a breeze' : w.wind === 'strong' ? 'a strong wind' : 'a gale';
    extras.push(blowing ? `${wind} blowing ${blowing}` : wind);
  }
  if (w.air === 'hazy') extras.push('haze');
  else if (w.air === 'thick') extras.push('thick air');
  if (w.storm === 'near') extras.push('a storm cell nearby');
  else if (w.storm === 'overhead') extras.push('a storm overhead');
  const temp = `${Math.round(w.tempC)} °C`;
  const season = facts.season ? SEASON_WORD[facts.season] : '';
  const when = `${temp}${season ? ` in ${season}` : ''}`;
  const jotted = [sky, ...extras].join(', ');
  const shapes = [
    () => `${light}; ${jotted}, ${when}.`,
    () => `${cap(jotted)}, ${when}; ${lowerFirst(light)}.`,
  ];
  // "The star is well up under broken cloud" reads well only for a plain day or night.
  const plain =
    facts.eclipse === 'none' && !facts.star.inFrame && facts.star.scheme !== 'artificial';
  if (plain && (facts.star.phase === 'day' || facts.star.phase === 'night')) {
    shapes.push(
      () => `${light} under ${sky}, with ${list(extras)}, and the air at ${when}.`,
      () => `At ${when}, ${lowerFirst(light)} under ${sky}, with ${list(extras)}.`,
    );
  }
  return pick(rand, shapes)();
}

/**
 * A two or three sentence field note for the facts of a photo. `seed` chooses between
 * sentence shapes and nothing else, so the same facts and seed give the same note.
 */
export function templateNote(facts: FieldNoteFacts, seed: number): string {
  const rand = mulberry32(Number.isFinite(seed) ? seed : 0);
  const sentences = [placeSentence(facts, rand)];
  const hasFeatures = facts.features.length > 0;
  const hasLife = facts.lineages.length > 0;
  // One middle sentence: what stands in the frame, or what lives here, or what the lens rests on.
  const featuresFirst = rand() < 0.5;
  if (hasFeatures && (featuresFirst || !hasLife)) {
    sentences.push(featureSentence(facts.features, rand));
  } else if (hasLife) {
    sentences.push(lifeSentence(facts.lineages, rand));
  } else {
    const subject = subjectSentence(facts);
    if (subject) sentences.push(subject);
  }
  sentences.push(skySentence(facts, rand));
  return sentences.join(' ');
}

/**
 * The seed for a photo's note: a hash of the ring, where the camera stood (to 8 m), where it
 * pointed (to a twentieth of a radian) and when (to two minutes). The same photo gets the same
 * note on any machine, and the note under a held camera does not change its wording every
 * second while the facts stay the same.
 */
export function photoNoteSeed(
  ringSeed: bigint | number,
  pose: FieldNotePose,
  timeS: number,
): number {
  let h = 0x811c_9dc5;
  const mix = (value: number): void => {
    const v = Number.isFinite(value) ? Math.round(value) : 0;
    // Two 32-bit halves, so tile indices past 2^32 on a great ring still count.
    for (const part of [v % 4_294_967_296, Math.floor(v / 4_294_967_296)]) {
      h ^= part >>> 0;
      h = Math.imul(h, 0x0100_0193) >>> 0;
    }
  };
  const ring = typeof ringSeed === 'bigint' ? ringSeed : BigInt(Math.trunc(Number(ringSeed) || 0));
  mix(Number(BigInt.asUintN(32, ring)));
  mix(Number(BigInt.asUintN(32, ring >> 32n)));
  const pos = pose?.pos;
  mix(pos?.ts0 ?? 0);
  mix((pos?.s ?? 0) / 8);
  mix((pos?.u ?? 0) / 8);
  mix((pos?.h ?? 0) / 8);
  mix((pose?.look?.yaw ?? 0) * 20);
  mix((pose?.look?.pitch ?? 0) * 20);
  mix(timeS / 120);
  return h >>> 0;
}
