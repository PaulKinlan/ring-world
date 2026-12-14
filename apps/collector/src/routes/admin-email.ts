// `/admin/email` and `/admin/api/email` (decision 2026-12-13-inbound-email-routing,
// docs/ops/email.md). Lists where each arcward.app address forwards, lets the admin change
// it, and shows the recent delivery log. Behind Cloudflare Access like the rest of /admin;
// writes take JSON only, so a cross-site form cannot post here.
import {
  deleteEmailRoute,
  listEmailLog,
  listEmailRoutes,
  MAIL_DOMAIN,
  normalizeEmail,
  normalizeMailbox,
  setEmailRoute,
} from '../email/inbound.ts';
import type { Env } from '../env.ts';
import { json, methodNotAllowed, readLimited, TooLarge } from '../lib/body.ts';
import { worldDb } from '../lib/d1.ts';

export const ADMIN_EMAIL_PATH = '/admin/email';
export const ADMIN_EMAIL_API_PATH = '/admin/api/email';

/** Where destinations are verified (Paul's account and zone). */
const VERIFY_URL =
  'https://dash.cloudflare.com/6f9efce6584ce03953e7e3d1f1c364cb/arcward.app/email/routing/destination-addresses';

export async function handleAdminEmailApi(
  request: Request,
  env: Env,
  who: string,
): Promise<Response> {
  const db = worldDb(env);
  if (request.method === 'GET' || request.method === 'HEAD') {
    const [routes, log] = await Promise.all([listEmailRoutes(db), listEmailLog(db, 50)]);
    return json({ domain: MAIL_DOMAIN, verifyUrl: VERIFY_URL, routes, log });
  }
  if (request.method !== 'POST') return methodNotAllowed('GET, HEAD, POST');
  const ct = (request.headers.get('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase();
  if (ct !== 'application/json') return json({ error: 'unsupported content type' }, 415);
  let body: unknown;
  try {
    body = JSON.parse(await readLimited(request, 2048));
  } catch (e) {
    if (e instanceof TooLarge) return json({ error: 'body too large' }, 413);
    return json({ error: 'body is not JSON' }, 400);
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return json({ error: 'body must be an object' }, 400);
  }
  const rec = body as Record<string, unknown>;
  const address = normalizeMailbox(rec.address);
  if (!address || address.slice(0, address.indexOf('@')).includes('+')) {
    return json({ error: `address must be name@${MAIL_DOMAIN}` }, 400);
  }
  if (rec.destination === null) {
    const removed = await deleteEmailRoute(db, address);
    return json({ ok: true, address, removed });
  }
  const destination = normalizeEmail(rec.destination);
  if (!destination) return json({ error: 'destination must be an email address' }, 400);
  if (destination.endsWith(`@${MAIL_DOMAIN}`)) {
    return json({ error: `destination must be outside ${MAIL_DOMAIN}` }, 400);
  }
  await setEmailRoute(db, address, destination, who || 'admin');
  return json({ ok: true, address, destination });
}

function esc(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function renderAdminEmailPage(who: string, envName: Env['ENV'], nonce?: string): string {
  const styles =
    ':root{color-scheme:dark;font:13px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace}body{margin:0;padding:18px 22px 48px;background:#0f1214;color:#e2e6ea;max-width:960px}h2{font-size:13px;text-transform:uppercase;letter-spacing:.07em;color:#9aa5b1;margin:24px 0 8px}header{display:flex;flex-wrap:wrap;gap:12px;align-items:baseline;border-bottom:1px solid #242a30;padding-bottom:10px}header b{font-size:15px;color:#f6f8fa}a{color:#7cc4ff}p{color:#b8c1ca;max-width:70ch}input,button{background:#161b1e;color:#e2e6ea;border:1px solid #2d353c;padding:5px 8px;border-radius:4px;font:inherit}button{cursor:pointer}form{display:flex;flex-wrap:wrap;gap:8px;align-items:center}table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid #1e2328;font-size:12px}th{color:#9aa5b1;font-weight:600}td.num{text-align:right}.failed td{color:#ffb3b3}#status{min-height:1.4em;color:#9fe0a8}#status.err{color:#ffb3b3}';
  const script = `const $=(id)=>document.getElementById(id);const el=(t,a,...c)=>{const n=document.createElement(t);if(a)for(const[k,v]of Object.entries(a))n.setAttribute(k,v);for(const x of c)n.append(typeof x==='string'?document.createTextNode(x):x);return n};const say=(m,err)=>{$('status').textContent=m;$('status').className=err?'err':''};const when=(ms)=>new Date(ms).toLocaleString();async function send(body){const r=await fetch('/admin/api/email',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const d=await r.json().catch(()=>({}));if(!r.ok){say(d.error||('Error '+r.status),true);return false}return true}async function load(){const r=await fetch('/admin/api/email');const d=await r.json();if(!r.ok){say(d.error||'error',true);return}$('verify').href=d.verifyUrl;const rows=d.routes.map((x)=>{const inp=el('input',{type:'email',value:x.destination,size:'32','aria-label':'Forward '+x.address+' to'});const save=el('button',{type:'button'},'Save');save.addEventListener('click',async()=>{if(await send({address:x.address,destination:inp.value})){say('Saved '+x.address+'. Send it a test message.');load()}});const del=el('button',{type:'button'},'Remove');del.addEventListener('click',async()=>{if(!confirm('Stop receiving mail at '+x.address+'?'))return;if(await send({address:x.address,destination:null})){say('Removed '+x.address);load()}});return el('tr',{},el('td',{},x.address),el('td',{},inp),el('td',{},when(x.updatedAt)+' · '+x.updatedBy),el('td',{},save,' ',del))});$('routes').replaceChildren(rows.length?el('table',{},el('thead',{},el('tr',{},el('th',{},'Address'),el('th',{},'Forwards to'),el('th',{},'Changed'),el('th',{},''))),el('tbody',{},...rows)):el('p',{},'No addresses yet: all mail is rejected.'));$('log').replaceChildren(d.log.length?el('table',{},el('thead',{},el('tr',{},el('th',{},'When'),el('th',{},'To'),el('th',{},'From domain'),el('th',{},'Size'),el('th',{},'Outcome'),el('th',{},'Detail'))),el('tbody',{},...d.log.map((x)=>el('tr',x.outcome==='forwarded'?{}:{class:'failed'},el('td',{},when(x.receivedAt)),el('td',{},x.recipient),el('td',{},x.senderDomain),el('td',{class:'num'},String(x.size)),el('td',{},x.outcome),el('td',{},x.detail))))):el('p',{},'No mail received yet.'))}$('add').addEventListener('submit',async(e)=>{e.preventDefault();const local=$('local').value.trim().toLowerCase();if(await send({address:local.includes('@')?local:local+'@arcward.app',destination:$('dest').value})){say('Added. Send it a test message.');$('add').reset();load()}});$('refresh').addEventListener('click',load);load();`;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>arcward email · ${esc(envName)}</title><style>${styles}</style><body><header><b>arcward email</b><span>${esc(envName)} · ${esc(who)}</span><a href="/admin">Back to /admin</a></header><p>Mail to any address below is forwarded by the arcward Worker. Mail to any other @${MAIL_DOMAIN} address is rejected. A destination must first be verified in Cloudflare: add it under <a id="verify" href="${VERIFY_URL}" target="_blank" rel="noopener">Email Routing → Destination addresses</a> and click the link Cloudflare emails to it. Forwarding to an unverified address fails and shows as <em>failed</em> in the log below.</p><h2>Addresses</h2><div id="routes"></div><h2>Add an address</h2><form id="add"><input id="local" required placeholder="name" size="14" aria-label="Name"><span>@${MAIL_DOMAIN} →</span><input id="dest" type="email" required placeholder="you@example.com" size="30" aria-label="Forward to"><button type="submit">Add</button></form><p id="status" role="status"></p><h2>Recent mail <button id="refresh" type="button">Refresh</button></h2><div id="log"></div><script type="module"${nonce ? ` nonce="${nonce}"` : ''}>${script}</script></body></html>`;
}
