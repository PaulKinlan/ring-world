// Prompt builders and #8544 hard-SF IP hygiene guards for the 3 Nano Banana 3 studio modes.
import { FAUNA_SKIN_GLOBAL_SUFFIX } from '../fauna-skins.ts';
import {
  type BlueprintViewAngle,
  type BuiltStudioPrompt,
  NanoBananaError,
  type NanoBananaStudioMode,
  type StudioPromptOptions,
} from './types.ts';

/** Matches `tools/check/src/ip-hygiene.ts` external franchise vocabulary guard (`#8544`). */
const DISALLOWED_IP_RE =
  /\b(?:a(?:rrakis|rthur\s+c\.?\s+clarke)|c(?:at\s+people|hmeee|ortana|oruscant|ulture\s+orbital|ziltang)|e(?:lite\s+dangerous|ve\s+online)|f(?:actorio|ist[-\s]of[-\s]god|orerunner|remen)|g(?:eneral\s+systems\s+vehicle|undam)|h(?:aloverse|indmost|olodeck)|iain\s+(?:m\.?\s+)?banks|k(?:erbal|lingon|zin(?:ti)?)|l(?:ightsaber|ouis\s+wu)|m(?:aster\s+chief|inecraft)|n(?:essus|iven|ms|o\s+man'?s\s+sky)|outer\s+wilds|p(?:ak\s+protector|ierson|uppeteer)|r(?:ama|ingworld|ishathra|omulan)|s(?:crith|hai-hulud|peaker-to-animals|tar\s+(?:citizen|trek|wars)|tarfleet|tepping\s+dis[ck]|ubnautica)|t(?:anj|atooine|eela\s+brown|ricorder)|unsc)\b/gi;

export const BLUEPRINT_TECHNICAL_SUFFIX =
  'Clean orthographic engineering concept reference sheet on uniform neutral mid-slate #2b3340 studio background, zero perspective vanishing-point distortion, crisp silhouette edge separation, balanced neutral shadowless key lighting, exact anatomical/mechanical proportions suitable for 3D viewport reference planes, zero UI chrome, zero watermarks, zero illegible gibberish captions.';

export const PBR_RELIEF_TECHNICAL_SUFFIX = FAUNA_SKIN_GLOBAL_SUFFIX;

export const RELIEF_STAMP_TECHNICAL_SUFFIX =
  'Top-down 90-degree orthographic grayscale carving displacement height mask on pure #000000 black background, raised relief features smoothly shaded in neutral mid-to-bright grey luminance fading cleanly to zero black well inside image margins, shadowless diffuse lighting, zero colour tint, zero text, zero watermarks.';

export const BLUEPRINT_VIEW_DIRECTIVES: Readonly<Record<BlueprintViewAngle, string>> = {
  front: 'Single dead-on orthographic FRONT elevation view, centered vertically and horizontally.',
  side: 'Single dead-on orthographic LEFT/RIGHT PROFILE side elevation view facing right, aligned to shared ground baseline.',
  back: 'Single dead-on orthographic REAR elevation view showing dorsal hardware, thrusters, and pack latches cleanly.',
  'three-quarter':
    'Orthographic clean 3/4 hero silhouette study with crisp readable form planes and clear silhouette readability.',
  'turnaround-sheet':
    'Horizontal 4-panel orthographic model turnaround plate (FRONT | SIDE PROFILE | BACK | 3/4 VIEW) aligned along a shared horizontal ground datum line and matching head/shoulder/waist height guides.',
};

/** Built-in studio presets using Arcward original hard-SF vocabulary (`#8544` compliant). */
export const STUDIO_SUBJECT_PRESETS: Readonly<Record<string, string>> = {
  'explorer-suit':
    'Stylized hard-SF orbital-survey Ring Habitat Explorer pressurized suit, clean faceted ceramic-composite chest carapace, articulated neck seal collar ring, panoramic tinted gold-iridium visor helmet with dual side sensor pods, compact dorsal atmospheric thruster/life-support pack, articulated shoulder pauldrons, tapered forearm utility cuff, and magnetic-cleat expedition boots.',
  'monolith-plinth':
    'Ancient stepped monolithic Builder relay plinth with recessed astronomical datum rings, cantilevered beveled basalt slabs, and crisp precision-cut geometric seam channels.',
  'survey-glider':
    'Lightweight folding-wing orbital survey glider with articulated carbon-alloy forward canards, dorsal solar-film spine, twin vectored cold-gas tail pods, and skid landing gear.',
};

/** Returns any `#8544` disallowed external franchise terms found in `text`. */
export function findDisallowedIpTerms(text: string): string[] {
  const hits: string[] = [];
  for (const m of text.matchAll(DISALLOWED_IP_RE)) {
    const val = m[0]?.trim();
    if (val) hits.push(val);
  }
  return [...new Set(hits)];
}

/** Validates text against Arcward's `#8544` hard-SF vocabulary guard. */
export function assertHardSfPrompt(text: string): void {
  const hits = findDisallowedIpTerms(text);
  if (hits.length > 0) {
    throw new NanoBananaError(
      'IP_HYGIENE',
      `prompt contains disallowed external IP term(s): ${hits.join(', ')}. Use original hard-SF vocabulary instead.`,
    );
  }
}

function resolveSubjectDescription(rawSubject: string): string {
  const trimmed = rawSubject.trim();
  if (!trimmed) {
    throw new NanoBananaError('INVALID_INPUT', 'subject must be a non-empty string');
  }
  return STUDIO_SUBJECT_PRESETS[trimmed] ?? trimmed;
}

/** Builds a deterministic, mode-tailored Gemini Nano Banana 3 prompt and image config. */
export function buildStudioPrompt(opts: StudioPromptOptions): BuiltStudioPrompt {
  const subjectDesc = resolveSubjectDescription(opts.subject);
  const details = opts.details?.trim() ?? '';
  if (opts.rejectDisallowedIp !== false) {
    assertHardSfPrompt(`${opts.subject} ${details}`);
  }

  const mode: NanoBananaStudioMode = opts.mode;
  let technicalSuffix: string;
  let body: string;
  let defaultAspect = opts.aspectRatio;

  if (mode === 'blueprint') {
    const view: BlueprintViewAngle = opts.view ?? 'turnaround-sheet';
    technicalSuffix = BLUEPRINT_TECHNICAL_SUFFIX;
    defaultAspect ??= view === 'turnaround-sheet' ? '16:9' : '1:1';
    body = [BLUEPRINT_VIEW_DIRECTIVES[view], `Subject: ${subjectDesc}`, details]
      .filter(Boolean)
      .join(' ');
  } else if (mode === 'pbr-relief') {
    technicalSuffix = PBR_RELIEF_TECHNICAL_SUFFIX;
    defaultAspect ??= '1:1';
    const tileClause =
      opts.seamless === false
        ? 'Orthographic material relief study.'
        : 'Seamless tileable surface relief plate.';
    body = [tileClause, `Material relief: ${subjectDesc}`, details].filter(Boolean).join(' ');
  } else if (mode === 'relief-stamp') {
    technicalSuffix = RELIEF_STAMP_TECHNICAL_SUFFIX;
    defaultAspect ??= '1:1';
    body = [`3D sculpting displacement stamp mask: ${subjectDesc}`, details]
      .filter(Boolean)
      .join(' ');
  } else {
    throw new NanoBananaError('INVALID_INPUT', `unsupported studio mode '${String(mode)}'`);
  }

  return {
    mode,
    prompt: `${body} ${technicalSuffix}`.trim(),
    aspectRatio: defaultAspect,
    imageSize: opts.imageSize ?? '1K',
    technicalSuffix,
  };
}
