/* global acquireVsCodeApi */
const vs = acquireVsCodeApi();
let conv; // la conversation affichée
const drafts = new Map(); // ce qui était en cours de saisie dans les autres
const tell = (m) => vs.postMessage({ ...m, conv });
const $ = (id) => document.getElementById(id);
// « log » porte un tabindex : sans curseur dans la page, VSCodium le remet dans la saisie avant de copier, et la sélection saute.
const log = $('log'), input = $('input');
let busy = false, live;
const subs = new Map(); // les sous-agents de la question en cours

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
      // Lu au clic : le bloc a pu s'allonger depuis.
      b.onclick = () => { tell({ type: 'copy', text: pre.textContent }); b.textContent = 'Copié'; setTimeout(() => { b.textContent = 'Copier'; }, 1500); };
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

// Met à jour ce qui est affiché sans le remplacer : redessiner effacerait la sélection, et on ne pourrait plus copier.
function morph(old, next) {
  const kids = [...next.childNodes];
  kids.forEach((n, i) => {
    const o = old.childNodes[i];
    if (!o) old.append(n);
    else if (o.nodeName !== n.nodeName) o.replaceWith(n);
    else if (n.nodeType === Node.TEXT_NODE) {
      // Seule la fin qui diffère est réécrite : la sélection tient sur le début.
      let same = 0;
      while (same < o.length && o.data[same] === n.data[same]) same++;
      if (same < o.length || same < n.length) o.replaceData(same, o.length - same, n.data.slice(same));
    } else {
      // « open » appartient au lecteur : ce qu'il a déplié le reste.
      for (const { name } of [...o.attributes]) if (name !== 'open' && !n.hasAttribute(name)) o.removeAttribute(name);
      for (const { name, value } of n.attributes) if (name !== 'open' && o.getAttribute(name) !== value) o.setAttribute(name, value);
      morph(o, n);
    }
  });
  while (old.childNodes.length > kids.length) old.lastChild.remove();
}

const NAMES = { claude: 'Claude Code', antigravity: 'Antigravity', ollama: 'Ollama Cloud', codex: 'Codex' };
const TIER = { simple: 'tâche simple', moyenne: 'tâche moyenne', difficile: 'tâche difficile' };

const SUB = { running: ['●', 'en cours'], waiting: ['◐', 'attend ton accord'], done: ['✓', 'terminé'], failed: ['✕', 'échec'], stopped: ['■', 'arrêté'], launched: ['○', 'lancé, fin non transmise'] };
// Une carte par sous-agent : sa mission, l'IA qui la traite, ce qu'il fait. Le détail se déplie.
function subCard(s, open) {
  const [icon, state] = SUB[s.state];
  const card = el('details', `sub ${s.state}`);
  card.dataset.id = s.id; card.open = open;
  const top = el('summary');
  const who = s.interne ? `${BRIEF[s.provider]} · interne${s.role ? `, ${s.role}` : ''}`
    : s.provider ? [NAMES[s.provider], s.model].filter(Boolean).join(' · ') : 'choix de l’IA…';
  const now = s.state === 'failed' && s.error ? `${state} : ${s.error}` : s.state === 'running' && s.action ? s.action : state;
  top.append(el('span', 'sub-icon', icon), el('span', 'sub-goal', s.objectif), el('span', 'sub-who', who), el('span', 'sub-now', now));
  card.append(top);
  for (const [label, text] of [['Mission', s.mission], ['Fichiers', s.fichiers], ['Limites', s.limites], ['Réponse attendue', s.attendu], ['Note', s.note],
    ['Fichiers modifiés', s.changed?.join(', ')], ['Réponse reçue', s.result]]) {
    if (!text) continue;
    const line = el('div', 'sub-field'); line.append(el('b', '', `${label} : `), text); card.append(line);
  }
  return card;
}
// Le fil d'une réponse : le texte, les actions et les sous-agents, dans l'ordre où ils sont arrivés.
// Le même code dessine une réponse en cours et une réponse enregistrée.
const newFlow = () => ({ box: el('div', 'flow'), lines: new Map(), cards: new Map(), dirty: new Set() });
// Le dernier bloc s'il est de cette sorte, sinon un nouveau à la suite.
function block(flow, cls) {
  const last = flow.box.lastElementChild;
  if (last?.classList.contains(cls)) return last;
  const e = el('div', cls); flow.box.append(e); return e;
}
function write(flow, text) {
  // Une ligne vide entre deux actions ne les sépare pas.
  if (!text.trim() && !flow.box.lastElementChild?.classList.contains('said')) return;
  const said = block(flow, 'said');
  said.raw = (said.raw || '') + text; flow.dirty.add(said);
}
function drawText(flow) { for (const said of flow.dirty) morph(said, markdown(said.raw)); flow.dirty.clear(); }
function putSub(flow, s) {
  const id = String(s.id), old = flow.cards.get(id), next = subCard(s, false), card = old || next;
  flow.cards.set(id, card);
  if (old) { old.className = next.className; morph(old, next); }
  else { const panel = block(flow, 'subs'); if (!panel.firstChild) panel.append(el('div', 'subs-title')); panel.append(card); }
  const panel = card.parentElement, all = panel.querySelectorAll('.sub').length, done = panel.querySelectorAll('.sub.done').length;
  panel.firstChild.textContent = `Sous-agents · ${done} terminé${done > 1 ? 's' : ''} sur ${all}`;
}
// Ce qu'une action est devenue : ta réponse, puis son résultat s'il n'est pas bon ou pas connu.
function fateOf({ answer, status, fate }) {
  if (answer === 'refusé par toi') return answer;
  const end = fate ? (fate === 'fait' ? '' : fate) : status === 'failed' ? (answer ? 'échoué' : 'refusé ou échoué') : '';
  return [answer, end].filter(Boolean).join(', ');
}
function putTool(flow, t) {
  const old = flow.lines.get(t.id);
  if (t.hidden) {
    const steps = old?.closest('.steps');
    old?.remove(); flow.lines.delete(t.id);
    if (steps) { if (steps.querySelector('.tool')) frame(steps); else steps.remove(); }
    return;
  }
  const fate = fateOf(t), key = JSON.stringify([t.kind, t.title, t.command, fate]);
  // Inchangée, la ligne reste : la redessiner ferait perdre la sélection et le clavier.
  if (old?.dataset.key === key) return;
  const line = toolLine(t, fate && ` (${fate})`, old);
  line.dataset.key = key; if (/refusé|échoué/.test(fate)) line.classList.add('bad');
  // Dépliable ou non, la ligne change de nature : seul cas où elle est remplacée.
  const kept = old?.nodeName === line.nodeName ? old : line;
  flow.lines.set(t.id, kept);
  const steps = old?.closest('.steps') || block(flow, 'steps');
  const follow = steps.scrollHeight - steps.scrollTop - steps.clientHeight < 8; // on ne ramène pas qui est remonté lire
  if (kept === old) { old.className = line.className; old.dataset.key = key; morph(old, line); } else if (old) old.replaceWith(line); else steps.append(line);
  frame(steps);
  if (follow) toEnd(steps);
}
// Plus de quatre actions d'affilée : un encadré de quatre lignes, qui défile et suit la dernière.
const SHOWN = 4;
function frame(steps) {
  const boxed = steps.querySelectorAll('.tool').length > SHOWN;
  if (boxed === steps.classList.contains('boxed')) return;
  steps.classList.toggle('boxed', boxed);
  if (boxed) { steps.tabIndex = 0; steps.setAttribute('role', 'group'); steps.setAttribute('aria-label', 'Actions de l’agent'); }
  else for (const name of ['tabindex', 'role', 'aria-label']) steps.removeAttribute(name);
}
const toEnd = (steps) => { steps.scrollTop = steps.scrollHeight; };
// Une réponse enregistrée : « at » dit où chaque action a eu lieu dans le texte.
// Avant la 0.19.0, il manque : sous-agents en tête, actions à la fin.
function replay(it) {
  const flow = newFlow(), text = it.text;
  const steps = it.steps?.length ? it.steps : (it.actions || []).map((title) => ({ title }));
  const events = [...(it.subs || []).map((sub) => ({ sub, at: sub.at ?? 0, n: sub.n ?? 0 })), ...steps.map((tool, i) => ({ tool: { ...tool, id: i }, at: tool.at ?? text.length, n: tool.n ?? i }))]
    .sort((a, b) => a.at - b.at || a.n - b.n);
  let from = 0;
  for (const e of events) {
    if (e.at > from) { write(flow, text.slice(from, e.at)); from = e.at; }
    if (e.sub) putSub(flow, e.sub); else putTool(flow, e.tool);
  }
  write(flow, text.slice(from)); drawText(flow);
  return flow.box;
}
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
  if (it.role === 'user') { const u = el('div', 'user', it.text); const joined = it.files || (it.file ? [it.file] : []); if (joined.length) u.append(el('small', '', 'Joint : ' + joined.map((f) => f.name).join(', '))); if (it.cancelled) u.append(el('small', '', 'Arrêté avant la réponse')); log.append(u); return; }
  const b = answerBox(it); log.append(b);
  b.querySelectorAll('.steps.boxed').forEach(toEnd); // seulement une fois affiché
}
function answerBox(it) {
  const b = el('div', 'bot'); head(b, it); b.append(replay(it));
  if (it.changed?.length) b.append(el('div', 'changed', 'Fichiers modifiés : ' + it.changed.join(', ')));
  if (it.acted) b.dataset.acted = '1';
  if (it.interrupted) b.dataset.interrupted = '1';
  return b;
}
// La réponse est finie : le fil affiché reste en place, ce qui l'entoure prend sa forme définitive.
function finish(it) {
  if (!live) return add(it);
  const { box, flow: { box: shown } } = live, done = answerBox(it), final = done.querySelector('.flow');
  live = null;
  shown.querySelectorAll(':scope > .note').forEach((n) => n.remove()); // elles passent en tête
  morph(shown, final);
  for (const n of [...box.childNodes]) if (n !== shown) n.remove();
  const parts = [...done.childNodes], at = parts.indexOf(final);
  shown.before(...parts.slice(0, at)); shown.after(...parts.slice(at + 1));
  Object.assign(box.dataset, done.dataset);
}
// Une action : sa phrase, et la commande exacte quand on déplie.
function toolLine(t, note = '', old) {
  const text = `${ICONS[t.kind] || '•'} ${t.title || ''}${note}`;
  if (!t.command) return el('div', 'tool', text);
  const line = el('details', 'tool'), top = el('summary', '', text);
  top.title = 'Voir la commande';
  line.append(top, el('pre', '', t.command)); line.open = !!old?.open;
  return line;
}
// Messages envoyés pendant une réponse : ils partiront dans l'ordre.
function queued(items) {
  const box = $('queue'); box.hidden = !items.length;
  box.replaceChildren(...items.map((q) => {
    const row = el('div', 'queued'), back = el('button', 'ghost', 'Reprendre');
    back.type = 'button'; back.title = 'Retirer de la file et remettre dans le champ de saisie';
    back.onclick = () => tell({ type: 'unqueue', id: q.id });
    const what = el('div', 'queued-text', q.text);
    what.title = q.files.length ? `${q.text}\nJoint : ${q.files.join(', ')}` : q.text;
    row.append(el('small', '', 'En attente'), what, back);
    return row;
  }));
}
const restore = (text) => { input.value = [text, input.value].filter(Boolean).join('\n\n'); grow(); };
function retryButton() {
  log.querySelectorAll('.retry').forEach((b) => b.remove());
  // Un message d'erreur affiché sous la réponse ne doit pas faire disparaître le bouton.
  const last = [...log.querySelectorAll(':scope > .bot, :scope > .user')].at(-1);
  const resume = last?.dataset.interrupted;
  if (busy || !last?.classList.contains('bot') || (last.dataset.acted && !resume)) return;
  const b = el('button', 'ghost retry', resume ? 'Continuer' : 'Relancer avec plus fort'); b.type = 'button';
  if (resume) b.title = 'En « Auto », une autre IA reprend. Pour l’imposer, choisis-la dans la liste du bas.';
  b.onclick = () => tell(resume ? { type: 'continue', ...choice() } : { type: 'retry' });
  last.append(b);
}
const bottom = () => { log.scrollTop = log.scrollHeight; };
// Pendant une sélection, la vue ne suit plus : le texte filerait sous la souris.
const selecting = () => { const s = getSelection(); return !s.isCollapsed && log.contains(s.anchorNode); };
const near = () => !selecting() && log.scrollHeight - log.scrollTop - log.clientHeight < 80;

function chips(list) {
  const box = $('chips'); box.hidden = !list.length;
  box.replaceChildren(...list.map((f) => {
    const chip = el('span', 'chip', f.name), x = el('button', 'ghost', '×');
    x.type = 'button'; x.title = 'Retirer'; x.setAttribute('aria-label', `Retirer ${f.name}`);
    x.onclick = () => tell({ type: 'detach', id: f.id });
    chip.append(x); return chip;
  }));
}
const short = (n) => (n >= 1e6 ? `${(n / 1e6).toLocaleString('fr', { maximumFractionDigits: 1 })} M` : n >= 1000 ? `${Math.round(n / 1000)} k` : String(n));
// Compteur de fenêtre de contexte : la place prise au dernier échange. Un clic ferme la session.
function contextMeter({ context: c, dropped, resumed, session, ended } = {}) {
  const box = $('context');
  const pct = c?.size ? Math.min(100, Math.round((c.used / c.size) * 100)) : null;
  box.className = ended || pct < 40 ? '' : pct < 80 ? 'half' : 'full';
  box.disabled = !session || !!ended;
  if (ended) {
    box.textContent = 'Session fermée';
    box.title = 'La prochaine question ouvrira une session neuve, avec l’historique et le relevé des actions.';
    return;
  }
  box.textContent = !c ? (session ? 'Session ouverte' : '') : pct === null ? `Contexte ${short(c.used)}` : `Contexte ${pct < 1 ? '< 1' : pct} %`;
  box.title = 'Place occupée dans la mémoire de travail du modèle au dernier échange'
    + (!c ? '' : pct === null ? ` : ${short(c.used)} jetons, taille inconnue` : ` : ${short(c.used)} / ${short(c.size)} jetons`);
  if (resumed) { box.textContent += ' · repris'; box.title += '. Session reprise : cette IA se souvient de ce qu’elle a lu et fait plus tôt'; }
  if (dropped) box.textContent += ` · ${dropped} oublié${dropped > 1 ? 's' : ''}`;
  if (dropped) box.title += `. ${dropped} ancien${dropped > 1 ? 's' : ''} message${dropped > 1 ? 's' : ''} non renvoyé${dropped > 1 ? 's' : ''}`;
  if (session) box.title += '. Clique pour fermer la session et repartir d’une neuve.';
}
$('context').onclick = () => { if (!busy) tell({ type: 'end-session' }); };
const when = (t) => new Date(t).toLocaleString('fr', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
// Le menu ne propose que les IA activées dans les réglages.
function choices(services) {
  const who = $('who'), current = who.value;
  who.replaceChildren(...['', ...services].map((p) => { const o = el('option', '', p ? NAMES[p] : 'Auto'); o.value = p; return o; }));
  who.value = services.includes(current) ? current : '';
  if (who.value !== current) models();
}
// Le modèle de l'IA choisie, retenu pour chacune. Sans objet en « Auto ».
const lists = {}, picked = {};
const choice = () => { const forced = $('who').value; return { forced, model: (forced && picked[forced]) || undefined }; };
function models() {
  const p = $('who').value, box = $('model'), list = lists[p];
  box.hidden = !p;
  if (!p) return;
  // Un modèle retiré par le service n'est plus proposé ; une liste vide est une panne, le choix reste.
  if (list?.length && picked[p] && !list.includes(picked[p])) delete picked[p];
  const names = list?.length ? list : picked[p] ? [picked[p]] : [];
  const first = el('option', '', !list ? 'Modèles…' : list.length ? 'Modèle auto' : 'Modèle auto (liste indisponible)');
  first.value = '';
  box.replaceChildren(first, ...names.map((m) => { const o = el('option', '', m); o.value = m; return o; }));
  box.value = picked[p] || '';
}
$('who').onchange = () => { models(); if ($('who').value) tell({ type: 'models', provider: $('who').value }); };
$('model').onchange = () => { picked[$('who').value] = $('model').value; };
const BRIEF = { claude: 'Claude', antigravity: 'Antigravity', ollama: 'Ollama', codex: 'Codex' };
const PERIODS = { session: 'Session (5 h)', week: 'Semaine' };
// Une ligne pour toutes les IA : la session, puis la semaine en plus gris. L'infobulle donne le détail.
function quota(st, services) {
  const q = $('quota'); q.textContent = '';
  for (const p of services) {
    const s = st[p], pct = s.remaining === undefined ? null : Math.round(s.remaining * 100);
    const d = el('div', s.blocked ? 'off' : pct !== null && pct < 20 ? 'low' : ''), m = el('div', 'meter'), i = el('i');
    i.style.width = (pct ?? 0) + '%'; m.append(i);
    let brief = pct !== null ? `${pct} %` : '?', label = pct !== null ? `${pct} % restant` : 'quota inconnu';
    const days = /^(\d+)d$/.exec(s.window || '')?.[1];
    if (days && !s.periods) label += ` sur ${days} jours`;
    if (p === 'ollama' && pct !== null) label += ' (estimation : seul l’usage passé par l’Aiguilleur compte)';
    if (p === 'ollama' && pct === null && s.tokens) { brief = short(s.tokens); label = `${brief} jetons consommés`; }
    const periods = Object.keys(PERIODS).filter((k) => s.periods?.[k]);
    const left = (k) => `${Math.round(s.periods[k].remaining * 100)} %`;
    if (periods.length) label = periods.map((k) => `${PERIODS[k]} : ${left(k)} restant${s.periods[k].renewed ? ', remise à zéro depuis la dernière lecture' : s.periods[k].reset ? `, remise à zéro ${when(s.periods[k].reset)}` : ''}`).join('\n');
    let week;
    if (s.blocked) { brief = 'bloqué'; label = `bloqué jusqu’à ${when(s.until)}${periods.length ? `\n${label}` : ''}`; }
    else {
      if (periods.length) { brief = s.periods.session ? left('session') : ''; week = s.periods.week && left('week'); }
      const families = Object.entries(s.models || {}).filter(([, m]) => m.blocked).map(([f]) => f);
      if (families.length) { if (week) week += ' ⚠'; else brief += ' ⚠'; label += `${periods.length ? '\n' : ', '}${families.join(', ')} bloqué`; }
      if (s.reset && !periods.length) label += `. Remise à zéro : ${when(s.reset)}`;
    }
    const apart = p === 'antigravity' && s.models?.claude;
    if (apart?.remaining !== undefined && !apart.blocked) label += `${periods.length ? '\n' : '. '}Ses modèles Claude, au quota séparé : ${Math.round(apart.remaining * 100)} % restant`;
    d.title = `${NAMES[p]}${periods.length ? '\n' : ' : '}${label}`;
    d.append(el('b', '', BRIEF[p])); if (brief) d.append(el('span', '', brief)); if (week) d.append(el('span', 'week', week)); d.append(m); q.append(d);
  }
}
// La réponse en cours : son fil, puis les demandes d'accord sans réponse, toujours en bas.
function start(intro) {
  live?.box.remove();
  const box = el('div', 'bot'), flow = newFlow(), asks = el('div');
  if (intro) head(box, intro);
  box.append(flow.box, asks); log.append(box);
  live = { box, flow, asks };
  for (const s of subs.values()) putSub(flow, s);
}
const ICONS = { edit: '✎', execute: '$', delete: '✕', move: '→', read: '○', search: '○', fetch: '↗' };
const ASK = { execute: 'lancer une commande', edit: 'modifier un fichier', delete: 'supprimer', move: 'déplacer', fetch: 'aller sur le web', network: 'se connecter à un site', read: 'lire' };
function permission(m) {
  if (!live) start();
  const card = el('div', 'ask');
  card.append(el('strong', '', `${m.sub ? 'Sous-agent ' : ''}${NAMES[m.provider] || 'L’agent'} demande à ${ASK[m.kind] || 'utiliser un outil'}`));
  if (m.reason) card.append(el('div', '', `Le juge hésite : ${m.reason}`));
  if (m.unsandboxed) card.append(el('div', 'outside', '⚠ Hors du bac à sable'));
  if (m.command) {
    // La phrase vient de l'IA : elle peut se tromper, la commande reste toujours visible.
    if (m.phrase) card.append(el('div', '', `Selon l’IA : ${m.phrase}`), el('small', '', 'Ce qui sera vraiment lancé :'));
    card.append(el('pre', '', m.command));
  }
  else {
    if (m.title) card.append(el('div', '', m.title));
    for (const f of m.files) card.append(el('div', f.outside ? 'outside' : '', f.outside ? `⚠ Hors du projet ou dossier sensible : ${f.path}` : f.path));
    if (m.preview) card.append(el('pre', '', m.preview));
    if (m.other) card.append(el('pre', '', m.other));
  }
  const bar = el('div', 'bar');
  const choices = [['Refuser', false, 'ghost'], ['Autoriser', true, '']];
  // Ce site, ou cette commande exacte : rien de plus large.
  if (m.repeat) choices.splice(1, 0, ['Autoriser pour cette conversation', true, 'ghost', true]);
  for (const [text, ok, cls, always] of choices) {
    const b = el('button', cls, text); b.type = 'button';
    b.onclick = () => { tell({ type: 'permission-answer', id: m.id, ok, always }); card.remove(); waiting.delete(m.id); activity(); };
    bar.append(b);
  }
  card.append(bar); live.asks.append(card); waiting.add(m.id); activity(); bottom();
}
// Toujours visible : on doit savoir avant d'envoyer si l'IA peut agir.
const AGENT = {
  active: (f) => `● Agent dans « ${f} »`,
  untrusted: (f) => `Agent inactif : « ${f} » n’est pas un dossier approuvé. Simple chat.`,
  nofolder: () => 'Agent inactif : aucun dossier ouvert. Simple chat.',
  disabled: () => 'Aucune IA activée dans les réglages.',
};
function agentLine(a) {
  const line = $('agent');
  line.className = a.state === 'active' ? 'on' : 'off';
  line.title = a.state === 'active' ? `Agent actif dans « ${a.folder} » : l’IA choisie peut lire et modifier les fichiers.` : '';
  line.replaceChildren(AGENT[a.state](a.folder));
  if (a.state !== 'untrusted') return;
  const b = el('button', 'ghost', 'Approuver ce dossier'); b.type = 'button';
  b.onclick = () => tell({ type: 'trust' });
  line.append(b);
}
function intro() {
  const p = log.querySelector('.empty');
  if (!p) return;
  p.append('Chaque question part vers le service adapté à sa difficulté et à tes quotas. ');
  const b = el('button', 'ghost empty-check', 'Première fois ? Configurer les IA');
  b.type = 'button';
  b.onclick = () => tell({ type: 'setup' });
  p.append(b);
}
// La ligne d'activité, au-dessus de la saisie : visible tant que la réponse n'est pas finie.
let timer, since, worker, doing;
const waiting = new Set(); // les demandes d'accord sans réponse
function activity(text) {
  if (text) doing = text;
  const line = waiting.size ? 'En attente de ton accord' : slow ? 'Commande longue en cours' : doing;
  $('busy').classList.toggle('waiting', !!waiting.size);
  // Réécrire le même texte le ferait relire par un lecteur d'écran.
  if ($('busy-text').textContent !== line) $('busy-text').textContent = line;
}
const clock = (from) => { const s = Math.floor((Date.now() - from) / 1000); return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')}`; };
// Au-delà d'une minute, on montre la commande qui fait attendre. Rien ne s'arrête tout seul.
const running = new Map(); // les commandes en cours, sous-agents compris
let slow;
const follow = (key, c) => { if (c?.since) running.set(key, c); else running.delete(key); };
function longest() {
  const [key, c] = [...running].sort((a, b) => a[1].since - b[1].since)[0] || [];
  slow = c && !waiting.size && Date.now() - c.since >= 60000;
  $('long').hidden = !slow;
  if (slow) {
    const [name, state] = $('long').children;
    name.textContent = String(c.title).replace(/\s+/g, ' '); name.title = c.command || c.title;
    state.textContent = `${key.startsWith('sub:') ? '(sous-agent) ' : ''}depuis ${clock(c.since)} · ■ arrête tout`;
  }
  activity();
}
const elapsed = () => { $('busy-time').textContent = clock(since); longest(); };
const does = (verb) => activity(`${worker || 'L’agent'} ${verb}…`);
function setBusy(v, from) {
  if (!v || !busy) { running.clear(); slow = false; $('long').hidden = true; }
  if (v && !busy) { waiting.clear(); worker = undefined; since = from || Date.now(); elapsed(); activity('Préparation…'); timer = setInterval(elapsed, 1000); }
  if (!v) clearInterval(timer);
  $('busy').hidden = !v;
  busy = v;
  input.placeholder = v ? 'Écris la suite : Entrée la met en attente' : 'Pose ta question… (Maj + glisser un fichier)';
  const send = $('send'); send.textContent = v ? '■' : '↑'; send.title = v ? 'Arrêter' : 'Envoyer'; send.setAttribute('aria-label', send.title);
  retryButton();
}
// La zone de saisie suit la longueur du texte, jusqu'à la limite fixée dans la feuille de style.
function grow() { input.style.height = 'auto'; input.style.height = `${input.scrollHeight + 2}px`; }
input.oninput = grow;
addEventListener('resize', grow);

// L'extension affiche la question, ou la met en file si une réponse est en cours.
function submit() {
  const text = input.value.trim(); if (!text) return;
  tell({ type: 'ask', text, ...choice() });
  input.value = ''; grow();
}
// Le bouton arrête pendant une réponse ; Entrée envoie toujours.
$('form').onsubmit = (e) => { e.preventDefault(); if (busy) tell({ type: 'stop' }); else submit(); };
input.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); } };
$('attach').onclick = () => tell({ type: 'attach' });
$('pick').onclick = () => tell({ type: 'pick' });
$('order').onclick = () => tell({ type: 'compose' });

// Dictée : le texte arrive là où est le curseur, et ne part jamais seul.
const VOICE = { installing: 'Installation de la dictée…', preparing: 'Ouverture du micro…', listening: 'J’écoute. Clique sur le micro pour finir, Échap pour annuler.', writing: 'Transcription…' };
let voice = 'off', voiceTimer;
function dictation(m) {
  voice = m.state;
  const button = $('mic'), [text, time] = $('dictation').children, on = voice === 'listening';
  button.hidden = !m.available;
  button.disabled = voice === 'installing';
  button.classList.toggle('on', on);
  button.title = on ? 'Finir la dictée' : voice === 'off' ? 'Dicter' : 'Annuler la dictée';
  button.setAttribute('aria-label', button.title);
  text.textContent = m.note || VOICE[voice] || '';
  $('dictation').hidden = !text.textContent;
  clearInterval(voiceTimer);
  const tick = () => { time.textContent = on ? clock(m.since) : ''; };
  tick();
  if (on) voiceTimer = setInterval(tick, 1000);
}
function dictated(text) {
  const from = input.selectionStart, to = input.selectionEnd, before = input.value.slice(0, from), after = input.value.slice(to);
  input.setRangeText(`${/\S$/.test(before) ? ' ' : ''}${text}${/^\S/.test(after) ? ' ' : ''}`, from, to, 'end');
  grow(); input.focus();
}
$('mic').onclick = () => tell({ type: 'dictate' });
addEventListener('keydown', (e) => { if (e.key === 'Escape' && voice === 'listening') { e.preventDefault(); tell({ type: 'dictate-cancel' }); } });
for (const key of ['effort', 'level']) $(key).onchange = () => tell({ type: 'set', key, value: $(key).value });
$('cost').onchange = () => tell({ type: 'preset', id: $('cost').value });

// Glisser-déposer. VSCodium ne laisse le dépôt arriver jusqu'ici que si Maj est tenue.
const carries = (dt) => [...dt.types].some((t) => /^(files|text\/uri-list|resourceurls|application\/vnd\.code\.uri-list)$/i.test(t));
const dragging = (on) => document.body.classList.toggle('drag', on);
const base64 = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1] || '');
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});
function complain(text) { log.append(el('div', 'error', text)); bottom(); }
addEventListener('dragover', (e) => { if (carries(e.dataTransfer)) { e.preventDefault(); dragging(true); } });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) dragging(false); });
addEventListener('drop', async (e) => {
  dragging(false);
  if (!carries(e.dataTransfer)) return;
  e.preventDefault();
  // Tout lire tout de suite : le contenu du dépôt disparaît dès la première attente.
  const dt = e.dataTransfer, dropped = [...dt.files];
  let uris = (dt.getData('application/vnd.code.uri-list') || dt.getData('text/uri-list')).split(/\r?\n/).filter((u) => u.startsWith('file:'));
  if (!uris.length) { try { uris = JSON.parse(dt.getData('resourceurls') || '[]').filter((u) => u.startsWith('file:')); } catch { /* format inattendu */ } }
  if (uris.length) return tell({ type: 'drop-uris', uris });
  for (const f of dropped) {
    if (f.size > 20 * 1024 * 1024) { complain(`« ${f.name} » dépasse 20 Mo.`); continue; }
    try { tell({ type: 'drop', files: [{ name: f.name, data: await base64(f) }] }); }
    catch { complain(`« ${f.name} » n’a pas pu être lu (un dossier ne peut pas être joint).`); }
  }
});

// Chaque conversation garde sa question commencée ; « carry » : elle suit, l'ancienne étant vide.
function switchTo(id, carry) {
  if (conv && carry) input.value = [drafts.get(id), input.value].filter(Boolean).join('\n\n');
  else if (conv) { drafts.set(conv, input.value); input.value = drafts.get(id) || ''; }
  drafts.delete(id);
  conv = id;
  setBusy(false); // l'activité et son chronomètre étaient ceux de l'autre
  grow();
}
let pending;
function draw() { pending = 0; if (!live) return; const n = near(); drawText(live.flow); if (n) bottom(); }

addEventListener('message', ({ data: m }) => {
  if (m.type === 'load') {
    if (m.id && m.id !== conv) switchTo(m.id, m.carry);
    log.textContent = ''; live = null; subs.clear(); m.items.forEach(add);
    const last = [...m.items].reverse().find((i) => i.role === 'assistant');
    contextMeter(last);
    if (!m.items.length) { log.append(el('p', 'empty')); intro(); }
    if (m.busy !== undefined) setBusy(m.busy, m.since); retryButton(); bottom();
  } else if (m.type === 'busy') { if (m.busy) subs.clear(); setBusy(m.busy); }
  else if (m.type === 'sub') {
    if (!live) start();
    const n = near(); subs.set(m.sub.id, m.sub); follow(`sub:${m.sub.id}`, m.sub.state === 'running' ? m.sub.command : undefined); putSub(live.flow, m.sub); if (n) bottom();
    const running = [...subs.values()].filter((s) => s.state === 'running').length;
    if (running) activity(`${running} sous-agent${running > 1 ? 's' : ''} au travail…`); else does('réfléchit');
  }
  else if (m.type === 'start') { running.clear(); worker = BRIEF[m.provider]; does('réfléchit'); start(m); bottom(); }
  else if (m.type === 'slot') activity('Trois réponses sont déjà en cours : celle-ci attend son tour');
  else if (m.type === 'deciding') { activity('Choix de l’IA…'); start(); bottom(); }
  else if (m.type === 'tool' && live) { const n = near(); putTool(live.flow, m); follow(m.id, m.hidden ? undefined : m); if (!m.hidden) does(['completed', 'failed'].includes(m.status) ? 'réfléchit' : 'agit'); if (n) bottom(); }
  else if (m.type === 'permission') permission(m);
  else if (m.type === 'agent-note' && live) live.flow.box.append(el('div', 'note', m.text));
  else if (m.type === 'text' && live) { write(live.flow, m.text); for (const k of running.keys()) if (!k.startsWith('sub:')) running.delete(k); does('écrit'); pending = pending || requestAnimationFrame(draw); }
  else if (m.type === 'done') { const n = near(); finish(m.item); subs.clear(); contextMeter(m.item); retryButton(); if (n) bottom(); }
  else if (m.type === 'error') { live?.box.remove(); live = null; subs.clear(); log.append(el('div', 'error', m.text)); if (m.restore && (m.restore.force || !input.value)) restore(m.restore.text); bottom(); }
  else if (m.type === 'user') { add(m.item); retryButton(); bottom(); }
  else if (m.type === 'models') { lists[m.provider] = m.models; if (m.provider === $('who').value) models(); }
  else if (m.type === 'dictation') dictation(m);
  else if (m.type === 'dictation-text') dictated(m.text);
  else if (m.type === 'queue') queued(m.items);
  else if (m.type === 'restore') restore(m.text);
  else if (m.type === 'pending') chips(m.files);
  else if (m.type === 'context') contextMeter({ context: m.context });
  else if (m.type === 'quota') {
    choices(m.services); quota(m.status, m.services); agentLine(m.agent);
    $('effort').value = m.settings.effort; $('level').value = m.settings.level; $('cost').value = m.settings.cost;
    $('level').disabled = m.agent.state !== 'active';
  }
});
tell({ type: 'ready' });
