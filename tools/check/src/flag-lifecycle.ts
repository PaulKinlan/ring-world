// Static feature-flag lifecycle governance validator (#5455, Wave D #5422).
// Enforces that every new `apps/web/src/flags/*.ts` file declares `stage` (and valid
// `ownerIssue` / `reviewBy` / non-default rules) while freezing legacy unannotated flags.
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { getActiveRepoSnapshot, readSnapshotStrippedCode } from './snapshot.ts';
import { listTs } from './workspace.ts';

const VALID_STAGES = new Set(['experimental', 'opt-in', 'core', 'deprecated']);
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const COMMENT_OR_STR_RE = /(['"`])(?:\\.|(?!\1)[^\\])*\1|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;

/**
 * Frozen snapshot of pre-existing `apps/web/src/flags/*.ts` files on `1f8890da6` that predate
 * required `stage` annotations (`174` files). Delete an entry whenever its file is removed.
 */
export const LEGACY_UNSTAGED_FLAGS: ReadonlySet<string> = new Set([
  'a11y-settings.ts',
  'agent-explorer.ts',
  'ambient-mixer.ts',
  'app-atlas-store.ts',
  'app-sector-link-landing.ts',
  'arch-lens.ts',
  'arch-sightlines.ts',
  'arch-sunbeams.ts',
  'atmo-hifi.ts',
  'audio-ambience.ts',
  'audio-compass.ts',
  'audio-director.ts',
  'audio-soundscape.ts',
  'audio-stings.ts',
  'biome-scanner.ts',
  'boost-overdrive.ts',
  'boost-router.ts',
  'builders-gate.ts',
  'building.ts',
  'caves-lighting.ts',
  'chord-arc.ts',
  'chord-drive.ts',
  'class-atmosphere.ts',
  'cloud-glories.ts',
  'compat-request.ts',
  'contextual-hud.ts',
  'controls-guide.ts',
  'coriolis-hops.ts',
  'craft-boost-gates.ts',
  'craft-ghost.ts',
  'craft-slipstream.ts',
  'craft-sonic-cone.ts',
  'craft.ts',
  'crash-replay.ts',
  'cylinder-light-sources.ts',
  'digging.ts',
  'echo-stones.ts',
  'eclipse-watch.ts',
  'ecology.ts',
  'expedition-journal.ts',
  'expedition-loop.ts',
  'explorer-avatars.ts',
  'fast-travel.ts',
  'fauna.ts',
  'field-guide.ts',
  'field-journal.ts',
  'first-light.ts',
  'flag-hub.ts',
  'flight-autopilot.ts',
  'flight-deck.ts',
  'flight-trials.ts',
  'fly.ts',
  'flythrough-tours.ts',
  'four-tier-quality.ts',
  'gamepad-haptics.ts',
  'gear.ts',
  'habitat-telemetry.ts',
  'hdr-test-pattern.ts',
  'hydro-skimmer.ts',
  'input-touch-and-drag-look.ts',
  'instant-class-switch.ts',
  'interaction-v2.ts',
  'internal-pixel-cap.ts',
  'keyboard-lock.ts',
  'keyboard-look.ts',
  'landing-beacons.ts',
  'lighter-graphics-offer.ts',
  'live-presence.ts',
  'living-explore.ts',
  'lore-decoder.ts',
  'mcp-connect.ts',
  'meteor-shower.ts',
  'micro-life.ts',
  'migration-flocks.ts',
  'mobile-quality-tier.ts',
  'mobile-shell.ts',
  'models.ts',
  'next-overlook.ts',
  'offline-cache.ts',
  'oneill-cylinder.ts',
  'options-drawer.ts',
  'orbital-relays.ts',
  'outpost-radio.ts',
  'overview-plants.ts',
  'perf-profiler.ts',
  'photo-mode.ts',
  'photo-studio.ts',
  'physical-artifacts.ts',
  'postcard.ts',
  'preview-fallback.ts',
  'quick-jump.ts',
  'render-hifi.ts',
  'rim-ascender.ts',
  'rim-aurora.ts',
  'rim-launch-plumes.ts',
  'rim-lightning.ts',
  'rim-scanner.ts',
  'rim-spires.ts',
  'rim-wall-plumes.ts',
  'ring-atlas.ts',
  'ring-codex.ts',
  'ring-minimap.ts',
  'ring-thermals.ts',
  'ringworld-flight.ts',
  'scale-guide.ts',
  'scenic-tour.ts',
  'shader-debug.ts',
  'shared-directory.ts',
  'shared-edits.ts',
  'shared-world-sync.ts',
  'shelter-hearth.ts',
  'signal-cairns.ts',
  'sky-arch-beacons.ts',
  'sky-delighters.ts',
  'sky-living-artefact-signals.ts',
  'sky-patrol.ts',
  'sky-riders.ts',
  'sky-trails.ts',
  'soaring-hud.ts',
  'sound-mixer.ts',
  'space-tethers.ts',
  'spin-horizon.ts',
  'star-compass.ts',
  'starship-docks.ts',
  'starship-hangar.ts',
  'starwell-beams.ts',
  'subsun-glitter.ts',
  'survival.ts',
  'system-space.ts',
  'terminator-weather.ts',
  'thermal-plumes.ts',
  'thermal-radar.ts',
  'transit.ts',
  'traversal-feel.ts',
  'ui-adaptive-scrim.ts',
  'ui-atlas-and-waypoints.ts',
  'ui-i18n.ts',
  'ui-mobile-layout.ts',
  'ui-onboarding-and-privacy.ts',
  'ui-survey-callouts.ts',
  'ui-tool-dock.ts',
  'underground-caves.ts',
  'walking-skeleton.ts',
  'warp-streaks.ts',
  'waypoints.ts',
  'weather-coupled.ts',
  'weather-precip.ts',
  'weather.ts',
  'web-arch-telescope.ts',
  'web-field-note-template.ts',
  'web-first-lap.ts',
  'web-flight-stick.ts',
  'web-follow-migration.ts',
  'web-hdr-sky.ts',
  'web-hull-walk.ts',
  'web-magic-window.ts',
  'web-midi-instruments.ts',
  'web-pressure-governor.ts',
  'web-pressure-signal.ts',
  'web-ring-of-the-day.ts',
  'web-ring-real-time.ts',
  'web-ring-repairs.ts',
  'web-season-look.ts',
  'web-seed-carrying.ts',
  'web-signal-fires.ts',
  'web-upcoming-panel.ts',
  'web-vista-hunts.ts',
  'web-world-file.ts',
  'web-world-screen-atlas.ts',
  'web-year-scrub.ts',
  'webmcp.ts',
  'world-lab.ts',
  'world-markings.ts',
  'worldgen-notable-features.ts',
]);

export interface FlagLifecycleCheckOptions {
  /** Override frozen legacy filename set (primarily for unit tests). */
  readonly legacyFiles?: ReadonlySet<string>;
  /** Report deleted entries remaining in `legacyFiles` (default true when full repo tree exists). */
  readonly checkStaleLegacy?: boolean;
}

function stripComments(src: string): string {
  return src.replace(COMMENT_OR_STR_RE, (match, quote?: string) => (quote ? match : ' '));
}

function readCode(file: string): string {
  return getActiveRepoSnapshot()
    ? readSnapshotStrippedCode(file, stripComments)
    : stripComments(readFileSync(file, 'utf8'));
}

function isValidIsoDate(value: string): boolean {
  const match = ISO_DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

function skipString(code: string, start: number): number {
  const quote = code[start];
  for (let i = start + 1; i < code.length; i++) {
    const ch = code[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === quote) return i;
  }
  return code.length - 1;
}

function findFlagObjectBrace(code: string): number {
  const direct = /(?:^|[;\n])\s*export\s+default\s*\{/m.exec(code);
  if (direct) return direct.index + direct[0].length - 1;

  const identMatch = /(?:^|[;\n])\s*export\s+default\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/m.exec(code);
  if (identMatch?.[1]) {
    const declRe = new RegExp(`\\b(?:const|let|var)\\s+${identMatch[1]}\\b[^=;]*=\\s*\\{`);
    const declMatch = declRe.exec(code);
    if (declMatch) return declMatch.index + declMatch[0].length - 1;
  }

  const typedMatch = /:\s*FeatureFlag\b[^=;]*=\s*\{/.exec(code);
  if (typedMatch) return typedMatch.index + typedMatch[0].length - 1;

  return code.indexOf('{');
}

function extractTopLevelFields(code: string): Map<string, string> {
  const fields = new Map<string, string>();
  const open = findFlagObjectBrace(code);
  if (open < 0) return fields;

  let depth = 0;
  let propKey: string | null = null;
  let valStart = -1;
  let expectingKey = true;

  for (let i = open; i < code.length; i++) {
    const ch = code[i] ?? '';
    if (ch === "'" || ch === '"' || ch === '`') {
      expectingKey = false;
      i = skipString(code, i);
      continue;
    }
    if (ch === '{' || ch === '(' || ch === '[') {
      depth++;
      if (depth === 1 && ch === '{') expectingKey = true;
      else expectingKey = false;
      continue;
    }
    if (ch === '}' || ch === ')' || ch === ']') {
      if (depth === 1 && ch === '}') {
        if (propKey !== null && valStart >= 0) {
          fields.set(propKey, code.slice(valStart, i).trim());
        }
        break;
      }
      depth--;
      continue;
    }
    if (depth !== 1) continue;

    if (ch === ',') {
      if (propKey !== null && valStart >= 0) {
        fields.set(propKey, code.slice(valStart, i).trim());
      }
      propKey = null;
      valStart = -1;
      expectingKey = true;
      continue;
    }
    if (!expectingKey || /\s/.test(ch)) continue;

    const rest = code.slice(i);
    const keyMatch = /^([A-Za-z_$][A-Za-z0-9_$]*)\s*:/.exec(rest);
    if (keyMatch?.[1]) {
      propKey = keyMatch[1];
      valStart = i + keyMatch[0].length;
      i = valStart - 1;
    }
    expectingKey = false;
  }
  return fields;
}

function collectConsts(code: string): Map<string, string> {
  const consts = new Map<string, string>();
  for (const m of code.matchAll(
    /\bconst\s+([A-Z0-9_]+)\s*(?::\s*[^=]+)?=\s*(['"][^'"\n]+['"]|-?\d+(?:\.\d+)?)\b/g,
  )) {
    if (m[1] && m[2]) consts.set(m[1], m[2]);
  }
  return consts;
}

function stripTsAssertion(expr: string): string {
  return expr.replace(/\s+(?:as|satisfies)\s+.+$/, '').trim();
}

function resolveStringLiteral(
  raw: string,
  consts: ReadonlyMap<string, string>,
): string | undefined {
  const clean = stripTsAssertion(raw);
  const direct = /^(['"])([^'"\n]*)\1$/.exec(clean);
  if (direct?.[2] !== undefined) return direct[2];
  const fromConst = consts.get(clean);
  if (!fromConst) return undefined;
  const constStr = /^(['"])([^'"\n]*)\1$/.exec(fromConst);
  return constStr?.[2];
}

function resolvePositiveInt(raw: string, consts: ReadonlyMap<string, string>): number | undefined {
  const clean = stripTsAssertion(raw);
  const candidate = consts.get(clean) ?? clean;
  if (!/^[1-9]\d*$/.test(candidate)) return undefined;
  const parsed = Number(candidate);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/** Validates feature-flag lifecycle rules across immediate `apps/web/src/flags/*.ts` files. */
export function checkFlagLifecycle(
  root: string,
  options: FlagLifecycleCheckOptions = {},
): string[] {
  const absRoot = resolve(root);
  const flagsDir = join(absRoot, 'apps/web/src/flags');
  if (!existsSync(flagsDir)) return [];

  const legacyFiles = options.legacyFiles ?? LEGACY_UNSTAGED_FLAGS;
  const checkStale =
    options.checkStaleLegacy ?? existsSync(join(absRoot, 'apps/web/src/skeleton/flags.ts'));
  const snap = getActiveRepoSnapshot();
  // Runtime `skeleton/flags.ts` uses non-recursive `./*.ts`; ignore nested helper subdirectories.
  const files = (snap ? snap.listTs(flagsDir) : listTs(flagsDir)).filter(
    (file) => dirname(file) === flagsDir,
  );
  const errors: string[] = [];
  const seenFiles = new Set<string>();

  for (const file of files) {
    if (file.endsWith('.test.ts') || file.endsWith('.bench.ts') || file.endsWith('.d.ts')) {
      continue;
    }
    const base = basename(file);
    seenFiles.add(base);
    const rel = relative(absRoot, file).split(sep).join('/');
    const code = readCode(file);
    const consts = collectConsts(code);
    const fields = extractTopLevelFields(code);

    const rawStage = fields.get('stage');
    const stageVal = rawStage !== undefined ? resolveStringLiteral(rawStage, consts) : undefined;

    if (rawStage === undefined) {
      if (!legacyFiles.has(base)) {
        errors.push(
          `flag-lifecycle: ${rel} must declare lifecycle \`stage\` ('experimental' | 'opt-in' | 'core' | 'deprecated')`,
        );
      }
    } else if (!stageVal || !VALID_STAGES.has(stageVal)) {
      errors.push(
        `flag-lifecycle: ${rel} has invalid lifecycle stage ${rawStage} (expected 'experimental' | 'opt-in' | 'core' | 'deprecated')`,
      );
    }

    const rawOwner = fields.get('ownerIssue');
    const ownerInt = rawOwner !== undefined ? resolvePositiveInt(rawOwner, consts) : undefined;
    const needsOwner = stageVal === 'experimental' || stageVal === 'deprecated';
    if (needsOwner && ownerInt === undefined) {
      errors.push(`flag-lifecycle: ${rel} (${stageVal}) requires a positive integer ownerIssue`);
    } else if (rawOwner !== undefined && rawOwner !== 'undefined' && ownerInt === undefined) {
      errors.push(
        `flag-lifecycle: ${rel} has invalid ownerIssue ${rawOwner} (expected a positive integer)`,
      );
    }

    const rawDefaults = fields.get('defaults');
    const rawDefaultEnabled = fields.get('defaultEnabled');
    const isDefaultOn =
      (rawDefaults !== undefined && rawDefaults !== 'undefined') ||
      (rawDefaultEnabled !== undefined && stripTsAssertion(rawDefaultEnabled) === 'true');
    if (needsOwner && isDefaultOn) {
      errors.push(
        `flag-lifecycle: ${rel} (${stageVal}) must not be default-on (remove defaults / defaultEnabled)`,
      );
    }

    const rawReviewBy = fields.get('reviewBy');
    if (rawReviewBy !== undefined && rawReviewBy !== 'undefined') {
      const reviewDate = resolveStringLiteral(rawReviewBy, consts);
      if (!reviewDate || !isValidIsoDate(reviewDate)) {
        errors.push(
          `flag-lifecycle: ${rel} has invalid reviewBy ${rawReviewBy} (expected valid YYYY-MM-DD date)`,
        );
      }
    }
  }

  if (checkStale) {
    for (const entry of [...legacyFiles].sort()) {
      if (!seenFiles.has(entry)) {
        errors.push(
          `flag-lifecycle: LEGACY_UNSTAGED_FLAGS contains stale entry '${entry}' not found under apps/web/src/flags/`,
        );
      }
    }
  }

  return errors;
}
