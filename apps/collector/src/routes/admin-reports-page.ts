// The /admin/player-reports review page (task launch-player-reports, #5898). Served by
// `handleAdminReports` behind Cloudflare Access; it calls the JSON API in `admin-reports.ts`.
import type { Env } from '../env.ts';

function esc(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
  );
}

const styles = `body{font:14px/1.45 system-ui,sans-serif;margin:0;background:#0f1115;color:#e6e6e6}
header{display:flex;gap:1rem;align-items:center;padding:.75rem 1rem;background:#171a21;border-bottom:1px solid #2a2f3a}
header span{color:#9aa4b2}a{color:#8ab4ff}main{padding:1rem;max-width:72rem}
.controls{display:flex;gap:.5rem;margin-bottom:1rem}select,button{font:inherit;padding:.35rem .6rem;border-radius:6px;border:1px solid #3a4150;background:#1d212a;color:inherit}
button{cursor:pointer}button:focus-visible,select:focus-visible{outline:2px solid #8ab4ff;outline-offset:2px}
button.danger{border-color:#a33;background:#3a1717}.card{border:1px solid #2a2f3a;border-radius:8px;padding:.75rem 1rem;margin:.75rem 0;background:#151821}
.card h3{margin:0 0 .25rem;font-size:15px}.meta{color:#9aa4b2}.notes{margin:.5rem 0;padding-left:1.2rem}.actions{display:flex;gap:.5rem;flex-wrap:wrap;margin-top:.5rem}
.gone{color:#e0a14a}.empty{color:#9aa4b2}table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:.25rem .5rem;border-bottom:1px solid #2a2f3a;vertical-align:top}`;

// The page builds every value with textContent: report notes and names are player text.
const script = `const $=(s)=>document.querySelector(s);
const list=$('#groups'),log=$('#log'),status=$('#status'),msg=$('#msg');
const el=(t,c,txt)=>{const e=document.createElement(t);if(c)e.className=c;if(txt!==undefined)e.textContent=txt;return e;};
const when=(ms)=>ms?new Date(ms).toISOString().replace('T',' ').slice(0,16)+' UTC':'';
async function act(g,action,btn){
  if(action!=='dismiss'&&!confirm(action==='remove'?'Remove this for everyone?':'Roll back everything '+(g.preview.authorId||'this author')+' made, everywhere?'))return;
  btn.disabled=true;
  const r=await fetch('/admin/api/player-reports/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,kind:g.kind,ringKey:g.ringKey,targetId:g.targetId})});
  const j=await r.json().catch(()=>({}));
  msg.textContent=r.ok?(action+' done: '+j.reportsClosed+' report(s) closed'):('Failed: '+(j.error||r.status));
  load();
}
function card(g){
  const c=el('article','card');
  c.append(el('h3','',g.kind+' · '+g.targetId+' · /w/'+g.ringKey));
  c.append(el('div','',g.preview.summary));
  const meta=el('div','meta',g.reportCount+' report(s) · '+Object.entries(g.reasons).map(([k,v])=>k+' '+v).join(', ')+' · last '+when(g.lastAt)+' · '+g.status);
  c.append(meta);
  if(g.preview.authorId)c.append(el('div','meta','By '+g.preview.authorId+' ('+(g.preview.authorKind||'')+') '+when(g.preview.createdAt)));
  if(!g.preview.visible)c.append(el('div','gone','Not visible to players now'));
  if(g.notes.length){const ul=el('ul','notes');for(const n of g.notes)ul.append(el('li','',n));c.append(ul);}
  if(g.status==='open'){
    const a=el('div','actions');
    const mk=(label,action,cls)=>{const b=el('button',cls||'',label);b.type='button';b.addEventListener('click',()=>act(g,action,b));a.append(b);};
    mk('Dismiss','dismiss');mk('Remove this','remove','danger');
    if(g.kind!=='name'&&g.preview.authorId)mk('Roll back this author','rollback-author','danger');
    c.append(a);
  }
  return c;
}
async function load(){
  const r=await fetch('/admin/api/player-reports?status='+status.value);
  const j=await r.json();
  list.replaceChildren(...(j.groups.length?j.groups.map(card):[el('p','empty','No reports.')]));
  const rows=j.actions.map((a)=>{const tr=el('tr');for(const v of [when(a.at),a.action,a.kind+' '+a.targetId,a.ringKey,a.authorId||'',a.actor])tr.append(el('td','',String(v)));return tr;});
  log.replaceChildren(...rows);
}
status.addEventListener('change',load);$('#refresh').addEventListener('click',load);load();`;

export function renderAdminReportsPage(who: string, envName: Env['ENV'], nonce?: string): string {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>arcward player reports · ${esc(String(envName))}</title><style>${styles}</style><body><header><b>Player reports</b><span>${esc(String(envName))} · ${esc(who)}</span><a href="/admin">Back to /admin</a><a href="https://github.com/PaulKinlan/ring-world/blob/main/docs/ops/moderation.md">How to review</a></header><main><div class="controls"><label>Show <select id="status"><option value="open" selected>Open</option><option value="resolved">Resolved</option><option value="all">All</option></select></label><button id="refresh" type="button">Refresh</button></div><p id="msg" role="status" aria-live="polite"></p><section id="groups" aria-label="Reported things"></section><h2>Recent moderator actions</h2><table><thead><tr><th>When</th><th>Action</th><th>Target</th><th>Ring</th><th>Author</th><th>By</th></tr></thead><tbody id="log"></tbody></table></main><script type="module"${nonce ? ` nonce="${esc(nonce)}"` : ''}>${script}</script></body></html>`;
}
