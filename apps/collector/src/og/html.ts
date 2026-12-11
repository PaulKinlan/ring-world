// HTML Open Graph & Twitter Card meta tag injection for `/r/*` and `/w/*` links (#175).
import type { OgCardMeta } from './moderate.ts';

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
 * Injects Open Graph, Twitter Card, description, canonical URL, and escaped `<title>` into a
 * `200 text/html` response for `/`, `/r/*`, and `/w/*`, replacing any static fallback tags so
 * origin-resolved tags never duplicate. Non-HTML or non-200 responses pass through untouched.
 */
export async function injectOgMeta(response: Response, meta: OgCardMeta): Promise<Response> {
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

  let nextHtml: string;
  if (/<title>[\s\S]*?<\/title>/i.test(html)) {
    nextHtml = html.replace(/<title>[\s\S]*?<\/title>/i, () => `${titleTag}${tagsHtml}`);
  } else if (/<\/head>/i.test(html)) {
    nextHtml = html.replace(/<\/head>/i, () => `${titleTag}${tagsHtml}</head>`);
  } else {
    nextHtml = `${html}${titleTag}${tagsHtml}`;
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
