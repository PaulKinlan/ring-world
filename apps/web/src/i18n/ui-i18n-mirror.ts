// Temporary local mirror of `@arcward/ui`'s i18n API (`PR #5248` + `PR #5251`, design 63).
// Imported only inside dynamic-loaded `apps/web/src/i18n/**` (`?flags=ui-i18n`). Delete this
// file and swap imports directly to `@arcward/ui` once #5248 and #5251 land on `main`.

/** Supported UI locales in v1 (design 63). */
export const SUPPORTED_LOCALES = ['en', 'es', 'fr', 'de', 'ja'] as const;

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];
export type LocalePreference = 'auto' | SupportedLocale;
export type LocaleDirection = 'ltr' | 'rtl';

export const EN_MESSAGES = Object.freeze({
  // Units & formatting (format.ts)
  'unit.m': 'm',
  'unit.km': 'km',
  'unit.millionKm': 'million km',
  'unit.s': 's',
  'unit.min': 'min',
  'unit.h': 'h',
  'unit.days': 'days',
  'unit.g': 'g',
  'unit.ms': 'ms',
  'unit.mb': 'MB',
  'unit.gb': 'GB',
  'scale.paused': 'paused',

  // Core HUD
  'hud.holdModifierToPeek': 'Hold {key} to peek',
  'hud.walk': 'Walk',
  'hud.fly': 'Fly',
  'hud.speed': 'Speed',
  'hud.altitude': 'Height',
  'hud.heading': 'Heading',
  'hud.time': 'Time',
  'hud.paused': 'Paused',
  'hud.cleanView': 'Clean view',
  'hud.cleanViewHint': 'Press {key} to toggle HUD',
  'hud.tools': 'Tools',
  'hud.options': 'Options',
  'hud.help': 'Help',
  'hud.close': 'Close',
  'hud.reset': 'Reset',
  'hud.share': 'Share',
  'hud.copied': 'Copied',

  // Options
  'options.title': 'Options',
  'options.language': 'Language',
  'options.languageAuto': 'Auto (Browser)',
  'options.graphics': 'Graphics',
  'options.quality': 'Quality',
  'options.qualityLow': 'Low',
  'options.qualityMedium': 'Medium',
  'options.qualityHigh': 'High',
  'options.audio': 'Audio',
  'options.audioMute': 'Mute audio',
  'options.audioVolume': 'Master volume',
  'options.accessibility': 'Accessibility',
  'options.reducedMotion': 'Reduced motion',
  'options.highContrast': 'High contrast',
  'options.comfort': 'Comfort',

  // Help & Controls
  'help.title': 'Help',
  'help.subtitle': 'Shortcuts, movement, and tools',
  'help.movement': 'Movement',
  'help.camera': 'Camera',
  'help.shortcuts': 'Shortcuts',
  'help.openHint': 'Press {key} to open Help',
  'controls.title': 'Controls',
  'controls.searchPlaceholder': 'Filter controls…',
  'controls.noMatches': 'No controls match "{query}"',
  'controls.moveForward': 'Move forward',
  'controls.moveBack': 'Move back',
  'controls.moveLeft': 'Strafe left',
  'controls.moveRight': 'Strafe right',
  'controls.jumpAscend': 'Jump / Ascend',
  'controls.crouchDescend': 'Crouch / Descend',
  'controls.sprintBoost': 'Sprint / Boost',
  'controls.toggleFlight': 'Toggle flight',

  // World Lab & Time
  'worldLab.title': 'World Lab',
  'worldLab.ringName': 'Ring name',
  'worldLab.seed': 'Seed',
  'worldLab.radius': 'Radius',
  'worldLab.width': 'Width',
  'worldLab.gravity': 'Gravity',
  'worldLab.dayLength': 'Day length',
  'worldLab.apply': 'Apply',
  'worldLab.random': 'Random',
  'time.title': 'Time',
  'time.dayClock': 'Local time',
  'time.speed': 'Time speed',
  'time.pause': 'Pause',
  'time.resume': 'Resume',
} as const);

export type MessageKey = keyof typeof EN_MESSAGES;
export type MessageVars = Readonly<Record<string, string | number>>;
export type MessageCatalog = Readonly<Record<MessageKey, string>>;
export type PartialMessageCatalog = Readonly<Partial<Record<MessageKey, string>>>;

export type LocaleLoaderResult =
  | PartialMessageCatalog
  | { readonly default: PartialMessageCatalog };

export type LocaleLoader = () => Promise<LocaleLoaderResult>;
export type LocaleChangeListener = (locale: SupportedLocale) => void;

export const LOCALE_LABELS: Readonly<Record<SupportedLocale, string>> = Object.freeze({
  en: 'English',
  es: 'Español',
  fr: 'Français',
  de: 'Deutsch',
  ja: '日本語',
});

const MIRROR_ES_MESSAGES: MessageCatalog = Object.freeze({
  'unit.m': 'm',
  'unit.km': 'km',
  'unit.millionKm': 'mill. km',
  'unit.s': 's',
  'unit.min': 'min',
  'unit.h': 'h',
  'unit.days': 'días',
  'unit.g': 'g',
  'unit.ms': 'ms',
  'unit.mb': 'MB',
  'unit.gb': 'GB',
  'scale.paused': 'en pausa',
  'hud.holdModifierToPeek': 'Mantén {key} para asomarte',
  'hud.walk': 'Caminar',
  'hud.fly': 'Volar',
  'hud.speed': 'Velocidad',
  'hud.altitude': 'Altura',
  'hud.heading': 'Rumbo',
  'hud.time': 'Hora',
  'hud.paused': 'En pausa',
  'hud.cleanView': 'Vista limpia',
  'hud.cleanViewHint': 'Pulsa {key} para alternar el HUD',
  'hud.tools': 'Herramientas',
  'hud.options': 'Opciones',
  'hud.help': 'Ayuda',
  'hud.close': 'Cerrar',
  'hud.reset': 'Restablecer',
  'hud.share': 'Compartir',
  'hud.copied': 'Copiado',
  'options.title': 'Opciones',
  'options.language': 'Idioma',
  'options.languageAuto': 'Auto (navegador)',
  'options.graphics': 'Gráficos',
  'options.quality': 'Calidad',
  'options.qualityLow': 'Baja',
  'options.qualityMedium': 'Media',
  'options.qualityHigh': 'Alta',
  'options.audio': 'Audio',
  'options.audioMute': 'Silenciar audio',
  'options.audioVolume': 'Volumen general',
  'options.accessibility': 'Accesibilidad',
  'options.reducedMotion': 'Movimiento reducido',
  'options.highContrast': 'Alto contraste',
  'options.comfort': 'Comodidad',
  'help.title': 'Ayuda',
  'help.subtitle': 'Atajos, movimiento y herramientas',
  'help.movement': 'Movimiento',
  'help.camera': 'Cámara',
  'help.shortcuts': 'Atajos',
  'help.openHint': 'Pulsa {key} para abrir la ayuda',
  'controls.title': 'Controles',
  'controls.searchPlaceholder': 'Filtrar controles…',
  'controls.noMatches': 'Ningún control coincide con «{query}»',
  'controls.moveForward': 'Avanzar',
  'controls.moveBack': 'Retroceder',
  'controls.moveLeft': 'Desplazar a la izquierda',
  'controls.moveRight': 'Desplazar a la derecha',
  'controls.jumpAscend': 'Saltar / Ascender',
  'controls.crouchDescend': 'Agacharse / Descender',
  'controls.sprintBoost': 'Esprintar / Impulso',
  'controls.toggleFlight': 'Alternar vuelo',
  'worldLab.title': 'Laboratorio de mundos',
  'worldLab.ringName': 'Nombre del anillo',
  'worldLab.seed': 'Semilla',
  'worldLab.radius': 'Radio',
  'worldLab.width': 'Anchura',
  'worldLab.gravity': 'Gravedad',
  'worldLab.dayLength': 'Duración del día',
  'worldLab.apply': 'Aplicar',
  'worldLab.random': 'Aleatorio',
  'time.title': 'Tiempo',
  'time.dayClock': 'Hora local',
  'time.speed': 'Velocidad del tiempo',
  'time.pause': 'Pausar',
  'time.resume': 'Reanudar',
});

const MIRROR_FR_MESSAGES: MessageCatalog = Object.freeze({
  'unit.m': 'm',
  'unit.km': 'km',
  'unit.millionKm': 'M km',
  'unit.s': 's',
  'unit.min': 'min',
  'unit.h': 'h',
  'unit.days': 'j',
  'unit.g': 'g',
  'unit.ms': 'ms',
  'unit.mb': 'Mo',
  'unit.gb': 'Go',
  'scale.paused': 'en pause',
  'hud.holdModifierToPeek': 'Maintenez {key} pour observer',
  'hud.walk': 'Marche',
  'hud.fly': 'Vol',
  'hud.speed': 'Vitesse',
  'hud.altitude': 'Altitude',
  'hud.heading': 'Cap',
  'hud.time': 'Heure',
  'hud.paused': 'En pause',
  'hud.cleanView': 'Vue épurée',
  'hud.cleanViewHint': 'Appuyez sur {key} pour afficher/masquer le HUD',
  'hud.tools': 'Outils',
  'hud.options': 'Options',
  'hud.help': 'Aide',
  'hud.close': 'Fermer',
  'hud.reset': 'Réinitialiser',
  'hud.share': 'Partager',
  'hud.copied': 'Copié',
  'options.title': 'Options',
  'options.language': 'Langue',
  'options.languageAuto': 'Auto (navigateur)',
  'options.graphics': 'Graphismes',
  'options.quality': 'Qualité',
  'options.qualityLow': 'Basse',
  'options.qualityMedium': 'Moyenne',
  'options.qualityHigh': 'Élevée',
  'options.audio': 'Audio',
  'options.audioMute': 'Couper le son',
  'options.audioVolume': 'Volume principal',
  'options.accessibility': 'Accessibilité',
  'options.reducedMotion': 'Mouvement réduit',
  'options.highContrast': 'Contraste élevé',
  'options.comfort': 'Confort',
  'help.title': 'Aide',
  'help.subtitle': 'Raccourcis, déplacements et outils',
  'help.movement': 'Déplacements',
  'help.camera': 'Caméra',
  'help.shortcuts': 'Raccourcis',
  'help.openHint': 'Appuyez sur {key} pour ouvrir l’aide',
  'controls.title': 'Commandes',
  'controls.searchPlaceholder': 'Filtrer les commandes…',
  'controls.noMatches': 'Aucune commande pour « {query} »',
  'controls.moveForward': 'Avancer',
  'controls.moveBack': 'Reculer',
  'controls.moveLeft': 'Aller à gauche',
  'controls.moveRight': 'Aller à droite',
  'controls.jumpAscend': 'Sauter / Monter',
  'controls.crouchDescend': 'S’accroupir / Descendre',
  'controls.sprintBoost': 'Sprint / Poussée',
  'controls.toggleFlight': 'Basculer le vol',
  'worldLab.title': 'Labo des mondes',
  'worldLab.ringName': 'Nom de l’anneau',
  'worldLab.seed': 'Graine',
  'worldLab.radius': 'Rayon',
  'worldLab.width': 'Largeur',
  'worldLab.gravity': 'Gravité',
  'worldLab.dayLength': 'Durée du jour',
  'worldLab.apply': 'Appliquer',
  'worldLab.random': 'Aléatoire',
  'time.title': 'Temps',
  'time.dayClock': 'Heure locale',
  'time.speed': 'Vitesse du temps',
  'time.pause': 'Pause',
  'time.resume': 'Reprendre',
});

const MIRROR_DE_MESSAGES: MessageCatalog = Object.freeze({
  'unit.m': 'm',
  'unit.km': 'km',
  'unit.millionKm': 'Mio. km',
  'unit.s': 's',
  'unit.min': 'Min.',
  'unit.h': 'Std.',
  'unit.days': 'Tage',
  'unit.g': 'g',
  'unit.ms': 'ms',
  'unit.mb': 'MB',
  'unit.gb': 'GB',
  'scale.paused': 'pausiert',
  'hud.holdModifierToPeek': '{key} halten zum Spähen',
  'hud.walk': 'Gehen',
  'hud.fly': 'Fliegen',
  'hud.speed': 'Tempo',
  'hud.altitude': 'Höhe',
  'hud.heading': 'Kurs',
  'hud.time': 'Zeit',
  'hud.paused': 'Pausiert',
  'hud.cleanView': 'Freie Sicht',
  'hud.cleanViewHint': '{key} drücken zum Umschalten des HUD',
  'hud.tools': 'Werkzeuge',
  'hud.options': 'Optionen',
  'hud.help': 'Hilfe',
  'hud.close': 'Schließen',
  'hud.reset': 'Zurücksetzen',
  'hud.share': 'Teilen',
  'hud.copied': 'Kopiert',
  'options.title': 'Optionen',
  'options.language': 'Sprache',
  'options.languageAuto': 'Auto (Browser)',
  'options.graphics': 'Grafik',
  'options.quality': 'Qualität',
  'options.qualityLow': 'Niedrig',
  'options.qualityMedium': 'Mittel',
  'options.qualityHigh': 'Hoch',
  'options.audio': 'Audio',
  'options.audioMute': 'Stummschalten',
  'options.audioVolume': 'Gesamtlautstärke',
  'options.accessibility': 'Barrierefreiheit',
  'options.reducedMotion': 'Reduzierte Bewegung',
  'options.highContrast': 'Hoher Kontrast',
  'options.comfort': 'Komfort',
  'help.title': 'Hilfe',
  'help.subtitle': 'Kürzel, Bewegung und Werkzeuge',
  'help.movement': 'Bewegung',
  'help.camera': 'Kamera',
  'help.shortcuts': 'Tastenkürzel',
  'help.openHint': '{key} drücken für Hilfe',
  'controls.title': 'Steuerung',
  'controls.searchPlaceholder': 'Steuerung filtern…',
  'controls.noMatches': 'Keine Treffer für „{query}“',
  'controls.moveForward': 'Vorwärts',
  'controls.moveBack': 'Rückwärts',
  'controls.moveLeft': 'Nach links',
  'controls.moveRight': 'Nach rechts',
  'controls.jumpAscend': 'Springen / Steigen',
  'controls.crouchDescend': 'Ducken / Sinken',
  'controls.sprintBoost': 'Sprint / Schub',
  'controls.toggleFlight': 'Flug umschalten',
  'worldLab.title': 'Weltenlabor',
  'worldLab.ringName': 'Ringname',
  'worldLab.seed': 'Seed',
  'worldLab.radius': 'Radius',
  'worldLab.width': 'Breite',
  'worldLab.gravity': 'Schwerkraft',
  'worldLab.dayLength': 'Tageslänge',
  'worldLab.apply': 'Übernehmen',
  'worldLab.random': 'Zufällig',
  'time.title': 'Zeit',
  'time.dayClock': 'Ortszeit',
  'time.speed': 'Zeitfaktor',
  'time.pause': 'Pause',
  'time.resume': 'Fortsetzen',
});

const MIRROR_JA_MESSAGES: MessageCatalog = Object.freeze({
  'unit.m': 'm',
  'unit.km': 'km',
  'unit.millionKm': '百万km',
  'unit.s': '秒',
  'unit.min': '分',
  'unit.h': '時間',
  'unit.days': '日',
  'unit.g': 'g',
  'unit.ms': 'ms',
  'unit.mb': 'MB',
  'unit.gb': 'GB',
  'scale.paused': '一時停止',
  'hud.holdModifierToPeek': '{key} を長押しで覗く',
  'hud.walk': '歩行',
  'hud.fly': '飛行',
  'hud.speed': '速度',
  'hud.altitude': '高度',
  'hud.heading': '方位',
  'hud.time': '時刻',
  'hud.paused': '一時停止',
  'hud.cleanView': 'クリーン表示',
  'hud.cleanViewHint': '{key} でHUDを切替',
  'hud.tools': 'ツール',
  'hud.options': '設定',
  'hud.help': 'ヘルプ',
  'hud.close': '閉じる',
  'hud.reset': 'リセット',
  'hud.share': '共有',
  'hud.copied': 'コピー済み',
  'options.title': '設定',
  'options.language': '言語',
  'options.languageAuto': '自動（ブラウザ）',
  'options.graphics': 'グラフィック',
  'options.quality': '品質',
  'options.qualityLow': '低',
  'options.qualityMedium': '中',
  'options.qualityHigh': '高',
  'options.audio': 'オーディオ',
  'options.audioMute': 'ミュート',
  'options.audioVolume': 'マスター音量',
  'options.accessibility': 'アクセシビリティ',
  'options.reducedMotion': '視差効果を減らす',
  'options.highContrast': 'ハイコントラスト',
  'options.comfort': '快適設定',
  'help.title': 'ヘルプ',
  'help.subtitle': 'ショートカット・移動・ツール',
  'help.movement': '移動',
  'help.camera': 'カメラ',
  'help.shortcuts': 'ショートカット',
  'help.openHint': '{key} でヘルプを開く',
  'controls.title': '操作',
  'controls.searchPlaceholder': '操作を検索…',
  'controls.noMatches': '「{query}」に一致する操作がありません',
  'controls.moveForward': '前進',
  'controls.moveBack': '後退',
  'controls.moveLeft': '左へ移動',
  'controls.moveRight': '右へ移動',
  'controls.jumpAscend': 'ジャンプ／上昇',
  'controls.crouchDescend': 'しゃがむ／下降',
  'controls.sprintBoost': 'ダッシュ／ブースト',
  'controls.toggleFlight': '飛行を切替',
  'worldLab.title': 'ワールドラボ',
  'worldLab.ringName': 'リング名',
  'worldLab.seed': 'シード値',
  'worldLab.radius': '半径',
  'worldLab.width': '幅',
  'worldLab.gravity': '重力',
  'worldLab.dayLength': '1日の長さ',
  'worldLab.apply': '適用',
  'worldLab.random': 'ランダム',
  'time.title': '時間',
  'time.dayClock': '現地時刻',
  'time.speed': '時間速度',
  'time.pause': '一時停止',
  'time.resume': '再開',
});

const SUPPORTED_SET: ReadonlySet<string> = new Set(SUPPORTED_LOCALES);
const RTL_LOCALES: ReadonlySet<string> = new Set(['ar', 'he', 'fa', 'ur']);

const catalogs = new Map<SupportedLocale, PartialMessageCatalog>([['en', EN_MESSAGES]]);
const loaders = new Map<SupportedLocale, LocaleLoader>();
const listeners = new Set<LocaleChangeListener>();

let activeLocale: SupportedLocale = 'en';
let requestSeq = 0;

export function isSupportedLocale(value: unknown): value is SupportedLocale {
  return typeof value === 'string' && SUPPORTED_SET.has(value);
}

export function localeDirection(locale: SupportedLocale): LocaleDirection {
  return RTL_LOCALES.has(locale) ? 'rtl' : 'ltr';
}

function matchLocaleTag(raw: unknown): SupportedLocale | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const normalized = trimmed.toLowerCase().replace(/_/g, '-');
  if (SUPPORTED_SET.has(normalized)) return normalized as SupportedLocale;
  const dash = normalized.indexOf('-');
  if (dash > 0) {
    const primary = normalized.slice(0, dash);
    if (SUPPORTED_SET.has(primary)) return primary as SupportedLocale;
  }
  return null;
}

function readNavigatorLanguages(): readonly string[] {
  const nav = (globalThis as { navigator?: { languages?: readonly string[]; language?: string } })
    .navigator;
  if (!nav) return [];
  if (Array.isArray(nav.languages) && nav.languages.length > 0) return nav.languages;
  if (typeof nav.language === 'string' && nav.language.length > 0) return [nav.language];
  return [];
}

export function resolveSupportedLocale(
  preference: LocalePreference | string | null | undefined,
  navigatorLanguages?: readonly string[],
): SupportedLocale {
  if (typeof preference === 'string') {
    const trimmed = preference.trim();
    if (trimmed.length > 0 && trimmed.toLowerCase() !== 'auto') {
      return matchLocaleTag(trimmed) ?? 'en';
    }
  }
  const candidates = navigatorLanguages ?? readNavigatorLanguages();
  for (let i = 0; i < candidates.length; i++) {
    const matched = matchLocaleTag(candidates[i]);
    if (matched !== null) return matched;
  }
  return 'en';
}

export function getActiveLocale(): SupportedLocale {
  return activeLocale;
}

export function registerLocaleLoader(locale: SupportedLocale, loader: LocaleLoader): void {
  if (!isSupportedLocale(locale) || typeof loader !== 'function') return;
  loaders.set(locale, loader);
}

export function registerLocaleMessages(
  locale: SupportedLocale,
  messages: PartialMessageCatalog,
): void {
  if (!isSupportedLocale(locale) || !messages || typeof messages !== 'object') return;
  catalogs.set(locale, messages);
}

function extractCatalog(
  loaded: LocaleLoaderResult | null | undefined,
): PartialMessageCatalog | null {
  if (!loaded || typeof loaded !== 'object') return null;
  if ('default' in loaded && loaded.default && typeof loaded.default === 'object') {
    return loaded.default;
  }
  return loaded as PartialMessageCatalog;
}

function emitLocaleChange(locale: SupportedLocale): void {
  if (listeners.size === 0) return;
  const snapshot = Array.from(listeners);
  for (let i = 0; i < snapshot.length; i++) {
    try {
      snapshot[i]?.(locale);
    } catch {
      // Listener errors never break locale propagation.
    }
  }
}

export async function setActiveLocale(locale: SupportedLocale): Promise<void> {
  const target = resolveSupportedLocale(locale);
  const seq = ++requestSeq;

  if (!catalogs.has(target)) {
    const loader = loaders.get(target);
    if (loader) {
      try {
        const result = await loader();
        const catalog = extractCatalog(result);
        if (catalog) catalogs.set(target, catalog);
      } catch {
        // Failed loads degrade gracefully to EN_MESSAGES.
      }
      if (seq !== requestSeq) return;
    }
  }

  const changed = activeLocale !== target;
  activeLocale = target;
  if (changed) emitLocaleChange(target);
}

export function onLocaleChange(listener: LocaleChangeListener): () => void {
  if (typeof listener !== 'function') return () => {};
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function interpolateMessage(template: string, vars?: MessageVars): string {
  if (!vars) return template;
  const firstOpen = template.indexOf('{');
  if (firstOpen === -1) return template;

  let out = '';
  let cursor = 0;
  let open = firstOpen;
  while (open !== -1) {
    const close = template.indexOf('}', open + 1);
    if (close === -1) break;
    const token = template.slice(open + 1, close);
    if (token.length > 0 && Object.hasOwn(vars, token)) {
      const value = vars[token];
      if (value !== undefined) {
        out += template.slice(cursor, open) + String(value);
        cursor = close + 1;
        open = template.indexOf('{', cursor);
        continue;
      }
    }
    open = template.indexOf('{', open + 1);
  }
  return cursor === 0 ? template : out + template.slice(cursor);
}

export function tForLocale(locale: SupportedLocale, key: MessageKey, vars?: MessageVars): string {
  const catalog = catalogs.get(locale);
  const raw =
    (catalog && Object.hasOwn(catalog, key) ? catalog[key] : undefined) ??
    (Object.hasOwn(EN_MESSAGES, key) ? EN_MESSAGES[key] : undefined) ??
    String(key);
  return vars ? interpolateMessage(raw, vars) : raw;
}

export function t(key: MessageKey, vars?: MessageVars): string {
  const catalog = catalogs.get(activeLocale);
  const raw =
    (catalog && Object.hasOwn(catalog, key) ? catalog[key] : undefined) ??
    (Object.hasOwn(EN_MESSAGES, key) ? EN_MESSAGES[key] : undefined) ??
    String(key);
  return vars ? interpolateMessage(raw, vars) : raw;
}

export function registerDefaultLocaleLoaders(): void {
  registerLocaleLoader('es', () => Promise.resolve(MIRROR_ES_MESSAGES));
  registerLocaleLoader('fr', () => Promise.resolve(MIRROR_FR_MESSAGES));
  registerLocaleLoader('de', () => Promise.resolve(MIRROR_DE_MESSAGES));
  registerLocaleLoader('ja', () => Promise.resolve(MIRROR_JA_MESSAGES));
}

export function resetI18nForTests(): void {
  requestSeq++;
  activeLocale = 'en';
  catalogs.clear();
  catalogs.set('en', EN_MESSAGES);
  loaders.clear();
  listeners.clear();
}
