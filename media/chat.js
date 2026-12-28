/* global acquireVsCodeApi */
const vs = acquireVsCodeApi();
const $ = (id) => document.getElementById(id);
const log = $('log'), input = $('input');
let file, busy = false, live;

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

// Rendu Markdown sans innerHTML : le texte des modèles ne peut pas injecter de HTML.
function inline(parent, s) {
  const re = /`([^`]+)`|\*\*(.+?)\*\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;
  let i = 0, m;
  while ((m = re.exec(s))) {
    parent.append(s.slice(i, m.index));
    if (m[1]) parent.append(el('code', '', m[1]));
    else if (m[2]) parent.append(el('strong', '', m[2]));
    else { const a = el('a', '', m[3]); a.href = m[4]; a.title = m[4]; parent.append(a); }
    i = re.lastIndex;
  }
  parent.append(s.slice(i));
}
function markdown(src) {
  const root = document.createDocumentFragment();
  const lines = src.split('\n');
  let list, para = [];
  const flush = () => { if (para.length) { const p = el('p'); para.forEach((l, i) => { if (i) p.append(el('br')); inline(p, l); }); root.append(p); para = []; } };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]; let m;
    if ((m = l.match(/^\s*(`{3,})/))) {
      flush(); list = null;
      const fence = m[1], body = [];
      while (++i < lines.length && lines[i].trim() !== fence) body.push(lines[i]);
      const box = el('div', 'code'), pre = el('pre'), b = el('button', 'ghost', 'Copier'), text = body.join('\n');
      b.type = 'button';
      b.onclick = () => { vs.postMessage({ type: 'copy', text }); b.textContent = 'Copié'; setTimeout(() => { b.textContent = 'Copier'; }, 1500); };
      pre.append(el('code', '', text)); box.append(pre, b); root.append(box);
    } else if ((m = l.match(/^#{1,6}\s+(.*)/))) { flush(); list = null; const h = el('h4'); inline(h, m[1]); root.append(h); }
    else if ((m = l.match(/^\s*([-*]|\d+[.)])\s+(.*)/))) {
      flush();
      const tag = /\d/.test(m[1]) ? 'OL' : 'UL';
      if (!list || list.tagName !== tag) { list = el(tag); if (tag === 'OL') list.start = parseInt(m[1], 10); root.append(list); }
      const li = el('li'); inline(li, m[2]); list.append(li);
    } else if (!l.trim()) flush();
    else { list = null; para.push(l); }
  }
  flush();
  return root;
}

const NAMES = { claude: 'Claude Code', antigravity: 'Antigravity', ollama: 'Ollama Cloud', codex: 'Codex' };
const TIER = { simple: 'tâche simple', moyenne: 'tâche moyenne', difficile: 'tâche difficile' };

function head(box, it) {
  const meta = el('div', 'meta');
  meta.append(el('strong', '', NAMES[it.provider]), `${it.model ? ' · ' + it.model : ''}${it.agent ? ' · agent' : ' · chat, sans action'} · ${TIER[it.tier]} (${it.reasons.join(', ')})`);
  box.append(meta);
  const notes = [...(it.notes || [])];
  if (it.fallback) notes.push('Tâche difficile traitée par un service de repli : relis avec attention.');
  if (notes.length) box.append(el('div', 'note', notes.join('\n')));
}
function add(it) {
  log.querySelector('.empty')?.remove();
  if (it.role === 'user') { const u = el('div', 'user', it.text); if (it.file) u.append(el('small', '', 'Joint : ' + it.file.name)); log.append(u); return; }
  const b = el('div', 'bot'); head(b, it); b.append(markdown(it.text));
  if (it.changed?.length) b.append(el('div', 'changed', 'Fichiers modifiés : ' + it.changed.join(', ')));
  if (it.acted) b.dataset.acted = '1';
  log.append(b);
}
function retryButton() {
  log.querySelectorAll('.retry').forEach((b) => b.remove());
  const last = log.lastElementChild;
  if (busy || !last?.classList.contains('bot') || last.dataset.acted) return;
  const b = el('button', 'ghost retry', 'Relancer avec plus fort'); b.type = 'button';
  b.onclick = () => vs.postMessage({ type: 'retry' });
  last.append(b);
}
const bottom = () => { log.scrollTop = log.scrollHeight; };
const near = () => log.scrollHeight - log.scrollTop - log.clientHeight < 80;

function setFile(f) {
  file = f; const c = $('chip'); c.hidden = !f; c.textContent = '';
  if (f) { c.append('Joint : ' + f.name); const x = el('button', 'ghost', 'Retirer'); x.type = 'button'; x.onclick = () => setFile(); c.append(x); }
}
const when = (t) => new Date(t).toLocaleString('fr', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
// Le menu ne propose que les IA activées dans les réglages.
function choices(services) {
  const who = $('who'), current = who.value;
  who.replaceChildren(...['', ...services].map((p) => { const o = el('option', '', p ? NAMES[p] : 'Auto'); o.value = p; return o; }));
  who.value = services.includes(current) ? current : '';
}
function quota(st, services) {
  const q = $('quota'); q.textContent = '';
  for (const p of services) {
    const s = st[p], pct = s.remaining === undefined ? null : Math.round(s.remaining * 100);
    const d = el('div', s.blocked ? 'off' : pct !== null && pct < 20 ? 'low' : ''), m = el('div', 'meter'), i = el('i');
    i.style.width = (pct ?? 0) + '%'; m.append(i);
    let label = s.blocked ? `Bloqué jusqu’à ${when(s.until)}` : pct !== null ? `${pct} % restant` : 'Quota inconnu';
    const families = Object.entries(s.models || {}).filter(([, m]) => m.blocked).map(([f]) => f);
    if (p === 'ollama' && !s.blocked && pct === null && s.tokens) label = `${Math.round(s.tokens / 1000)} k tokens`;
    if (s.reset && !s.blocked) d.title = `Remise à zéro : ${when(s.reset)}`;
    if (!s.blocked && families.length) label += ` · ${families.join(', ')} bloqué`;
    d.append(el('b', '', NAMES[p]), m, el('span', '', label)); q.append(d);
  }
}
// La réponse en cours : le texte, puis les actions et les demandes, qui ne sont pas réécrites.
function start(intro, first) {
  live?.box.remove();
  const box = el('div', 'bot'), body = el('div', first?.cls || '', first?.text), actions = el('div', 'actions');
  if (intro) head(box, intro);
  box.append(body, actions); log.append(box);
  live = { box, body, actions, lines: new Map(), text: '' };
}
const ICONS = { edit: '✎', execute: '$', delete: '✕', move: '→', read: '○', search: '○', fetch: '↗' };
function tool(t) {
  let line = live.lines.get(t.id);
  if (!line) { line = el('div', 'tool'); live.lines.set(t.id, line); live.actions.append(line); }
  line.textContent = `${ICONS[t.kind] || '•'} ${t.title || ''}${t.status === 'failed' ? ' (refusé ou échoué)' : ''}`;
}
const ASK = { execute: 'lancer une commande', edit: 'modifier un fichier', delete: 'supprimer', move: 'déplacer', fetch: 'aller sur le web', read: 'lire' };
function permission(m) {
  if (!live) start();
  const card = el('div', 'ask');
  card.append(el('strong', '', `Claude Code demande à ${ASK[m.kind] || 'utiliser un outil'}`));
  if (m.command) card.append(el('pre', '', m.command));
  else {
    if (m.title) card.append(el('div', '', m.title));
    for (const f of m.files) card.append(el('div', f.outside ? 'outside' : '', f.outside ? `⚠ Hors du projet ou dossier sensible : ${f.path}` : f.path));
    if (m.preview) card.append(el('pre', '', m.preview));
    if (m.other) card.append(el('pre', '', m.other));
  }
  const bar = el('div', 'bar');
  for (const [text, ok, cls] of [['Refuser', false, 'ghost'], ['Autoriser', true, '']]) {
    const b = el('button', cls, text); b.type = 'button';
    b.onclick = () => { vs.postMessage({ type: 'permission-answer', id: m.id, ok }); bar.replaceChildren(el('span', '', ok ? 'Autorisé' : 'Refusé')); };
    bar.append(b);
  }
  card.append(bar); live.actions.append(card); bottom();
}
// Toujours visible : on doit savoir avant d'envoyer si l'IA peut agir.
const AGENT = {
  active: (f) => `Agent actif dans « ${f} » : Claude Code seulement. Les autres IA répondent sans rien toucher.`,
  untrusted: (f) => `Agent inactif : « ${f} » n’est pas un dossier approuvé. Simple chat.`,
  nofolder: () => 'Agent inactif : aucun dossier ouvert. Simple chat.',
  disabled: () => 'Agent inactif : Claude Code est désactivé. Simple chat.',
};
function agentLine(a) {
  const line = $('agent');
  line.className = a.state === 'active' ? 'on' : 'off';
  line.replaceChildren(AGENT[a.state](a.folder));
  if (a.state !== 'untrusted') return;
  const b = el('button', 'ghost', 'Approuver ce dossier'); b.type = 'button';
  b.onclick = () => vs.postMessage({ type: 'trust' });
  line.append(b);
}
function intro() {
  const p = log.querySelector('.empty');
  if (p) p.textContent = 'Chaque question part vers le service adapté à sa difficulté et à tes quotas.';
}
function setBusy(v) { busy = v; $('send').textContent = v ? 'Arrêter' : 'Envoyer'; retryButton(); }

$('form').onsubmit = (e) => {
  e.preventDefault();
  if (busy) return vs.postMessage({ type: 'stop' });
  const text = input.value.trim(); if (!text) return;
  add({ role: 'user', text, file });
  vs.postMessage({ type: 'ask', text, file, forced: $('who').value });
  input.value = ''; setFile(); bottom();
};
input.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!busy) $('form').requestSubmit(); } };
$('attach').onclick = () => vs.postMessage({ type: 'attach' });

let pending;
function draw() { pending = 0; if (!live) return; const n = near(); live.body.replaceChildren(markdown(live.text)); if (n) bottom(); }

addEventListener('message', ({ data: m }) => {
  if (m.type === 'load') {
    log.textContent = ''; live = null; m.items.forEach(add);
    if (!m.items.length) { log.append(el('p', 'empty')); intro(); }
    if (m.busy !== undefined) setBusy(m.busy); retryButton(); bottom();
  } else if (m.type === 'busy') setBusy(m.busy);
  else if (m.type === 'start') { start(m, { text: 'Réflexion…' }); bottom(); }
  else if (m.type === 'deciding') { start(undefined, { cls: 'meta', text: 'Évaluation de la difficulté…' }); bottom(); }
  else if (m.type === 'tool' && live) { const n = near(); tool(m); if (n) bottom(); }
  else if (m.type === 'permission') permission(m);
  else if (m.type === 'agent-note' && live) live.actions.append(el('div', 'note', m.text));
  else if (m.type === 'text' && live) { live.text += m.text; pending = pending || requestAnimationFrame(draw); }
  else if (m.type === 'done') { live?.box.remove(); live = null; const n = near(); add(m.item); retryButton(); if (n) bottom(); }
  else if (m.type === 'error') { live?.box.remove(); live = null; log.append(el('div', 'error', m.text)); if (m.restore && !input.value) { input.value = m.restore.text; setFile(m.restore.file); } bottom(); }
  else if (m.type === 'attached') { if (m.error) { log.append(el('div', 'error', m.error)); bottom(); } else setFile(m); }
  else if (m.type === 'quota') { choices(m.services); quota(m.status, m.services); agentLine(m.agent); }
});
vs.postMessage({ type: 'ready' });
