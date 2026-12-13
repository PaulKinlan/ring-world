// HTML Open Graph & Twitter Card meta tag injection for `/`, `/r/*`, `/w/*`, and `/day/*` (#175, #4823, #4979).
import type { OgCardMeta } from './moderate.ts';

export interface DayPrebootRewrite {
  readonly targetPathAndSearch: string;
  readonly nonce?: string;
  readonly date: string;
}

const SAFE_DAY_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SAFE_DAY_TARGET_RE = /^\/r\/[a-z0-9-]+(?:\?[a-z0-9=&.,_-]+)?$/;

function buildDayPrebootScriptHtml(dayPreboot: DayPrebootRewrite | undefined): string {
  if (!dayPreboot || typeof dayPreboot !== 'object') return '';
  if (
    typeof dayPreboot.targetPathAndSearch !== 'string' ||
    typeof dayPreboot.date !== 'string' ||
    !SAFE_DAY_TARGET_RE.test(dayPreboot.targetPathAndSearch) ||
    !SAFE_DAY_DATE_RE.test(dayPreboot.date)
  ) {
    return '';
  }
  const safeTarget = JSON.stringify(dayPreboot.targetPathAndSearch).replace(/</g, '\\u003c');
  const safeDate = JSON.stringify(dayPreboot.date).replace(/</g, '\\u003c');
  // Runs synchronously before `<script type="module" src="/src/main.ts">` so `/day/<date>` opens
  // the daily ring without needing `?flags=ring-of-the-day`, while yielding to `?flags=ring-of-the-day`
  // when that flag is active so client-side refusal banners still render.
  const nonce = dayPreboot.nonce ? ` nonce="${escapeHtml(dayPreboot.nonce)}"` : '';
  return `<script${nonce}>(function(){try{var s=location.search||'';var fl=new URLSearchParams(s).getAll('flags').join(',').split(',');if(fl.indexOf('ring-of-the-day')>=0)return;var u=new URL(${safeTarget},location.origin);new URLSearchParams(s).forEach(function(v,k){if(!u.searchParams.has(k))u.searchParams.append(k,v);});var q=u.search.replace(/%2C/gi,',');var raw=(location.hash||'').replace(/^#/,'');var parts=raw?raw.split('&').filter(function(x){return x&&x!=='day'&&x.indexOf('day=')!==0;}):[];parts.push('day='+${safeDate});history.replaceState(history.state,'',u.pathname+q+'#'+parts.join('&'));}catch(e){}})();</script>`;
}

/** Escapes attribute and text content against HTML breakout and control bytes. */
export function escapeHtml(raw: string): string {
  if (typeof raw !== 'string') return '';
  let cleaned = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if ((code >= 0 && code < 0x20) || code === 0x7f) continue;
    const ch = raw[i] ?? '';
    if (ch === '&') cleaned += '&amp;';
    else if (ch === '<') cleaned += '&lt;';
    else if (ch === '>') cleaned += '&gt;';
    else if (ch === '"') cleaned += '&quot;';
    else if (ch === "'") cleaned += '&#39;';
    else cleaned += ch;
  }
  return cleaned;
}

function buildMetaTagsHtml(meta: OgCardMeta): string {
  const title = escapeHtml(meta.title);
  const desc = escapeHtml(meta.description);
  const canonical = escapeHtml(meta.canonicalUrl);
  const image = escapeHtml(meta.imageUrl);
  const imageType = escapeHtml(meta.imageType || 'image/jpeg');
  const alt = escapeHtml(meta.imageAlt);
  const width = Number.isFinite(meta.imageWidth) ? Math.max(1, Math.floor(meta.imageWidth)) : 1200;
  const height = Number.isFinite(meta.imageHeight)
    ? Math.max(1, Math.floor(meta.imageHeight))
    : 630;
  return [
    `<meta name="description" content="${desc}">`,
    `<link rel="canonical" href="${canonical}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="Arcward">`,
    `<meta property="og:title" content="${title}">`,
    `<meta property="og:description" content="${desc}">`,
    `<meta property="og:url" content="${canonical}">`,
    `<meta property="og:image" content="${image}">`,
    `<meta property="og:image:width" content="${width}">`,
    `<meta property="og:image:height" content="${height}">`,
    `<meta property="og:image:type" content="${imageType}">`,
    `<meta property="og:image:alt" content="${alt}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${title}">`,
    `<meta name="twitter:description" content="${desc}">`,
    `<meta name="twitter:image" content="${image}">`,
    `<meta name="twitter:image:alt" content="${alt}">`,
  ].join('');
}

function stripExistingSocialTags(html: string): string {
  return html
    .replace(/<link\b[^>]*\brel\s*=\s*["']canonical["'][^>]*>\s*/gi, '')
    .replace(
      /<meta\b[^>]*\b(?:property\s*=\s*["']og:[^"']*["']|name\s*=\s*["'](?:twitter:[^"']*|description)["'])[^>]*>\s*/gi,
      '',
    );
}

/**
 * Injects Open Graph, Twitter Card, description, canonical URL, escaped `<title>`, and optional
 * `/day/*` pre-boot location rewrite script into a `200 text/html` response for `/`, `/r/*`,
 * `/w/*`, and `/day/*`, replacing any static fallback tags so origin-resolved tags never
 * duplicate. Non-HTML or non-200 responses pass through untouched.
 */
export async function injectOgMeta(
  response: Response,
  meta: OgCardMeta,
  dayPreboot?: DayPrebootRewrite,
): Promise<Response> {
  if (!response || !meta || typeof meta !== 'object') return response;
  if (response.status !== 200) return response;
  const ct = (response.headers.get('content-type') ?? '').toLowerCase();
  if (!ct.includes('text/html')) return response;
  if (response.body === null) {
    const headers = new Headers(response.headers);
    headers.delete('content-length');
    headers.delete('etag');
    return new Response(null, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }

  const html = stripExistingSocialTags(await response.text());
  const titleTag = `<title>${escapeHtml(meta.title)}</title>`;
  const tagsHtml = buildMetaTagsHtml(meta);
  const scriptHtml = buildDayPrebootScriptHtml(dayPreboot);
  const headPayload = `${titleTag}${tagsHtml}${scriptHtml}`;

  let nextHtml: string;
  if (/<title>[\s\S]*?<\/title>/i.test(html)) {
    nextHtml = html.replace(/<title>[\s\S]*?<\/title>/i, () => headPayload);
  } else if (/<\/head>/i.test(html)) {
    nextHtml = html.replace(/<\/head>/i, () => `${headPayload}</head>`);
  } else {
    nextHtml = `${html}${headPayload}`;
  }

  const headers = new Headers(response.headers);
  headers.delete('content-length');
  headers.delete('etag');
  return new Response(nextHtml, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
