'use strict';
// Une conversation : ses messages, sa réponse en cours, sa file, ses pièces et ses demandes d'accord.
// Plusieurs peuvent travailler en même temps ; le panneau (extension.js) n'en montre qu'une.
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const F = require('./pieces');
const { preview } = require('./preview');
const P = require('./providers');
const A = require('./agent');
const SDK = require('./sdk');
const D = require('./delegation');
const J = require('./decision');
const R = require('./review');
const { editedPaths, insideProject, grantKey, networkHost, outsideSandbox, reviewable } = require('./policy');
const { phrase, said } = require('./phrase');
const { answer, trim, NAMES } = require('./engine');
const { isReply } = require('./router');
const { titleOf } = require('./history');
const { KEY, cfg, folder, projectRoot } = require('./config');

const RESUME = 'Continuer la tâche interrompue.';
const STATES = { running: 'en cours', waiting: 'attend un accord', done: 'terminé', failed: 'échec', stopped: 'arrêté', launched: 'lancé' };
// Ce que reçoit l'IA qui reprend. Les fichiers et actions de la précédente figurent dans l'historique.
const handoff = (name) => `Un autre agent (${name}) a été interrompu avant d'avoir fini la demande ci-dessus. Termine-la à sa place.
Avant d'agir, lis les fichiers concernés pour vérifier leur état réel : ne refais pas ce qui est fait et n'annule rien.
Une action au résultat inconnu a pu aboutir : vérifie avant de la relancer. Une action refusée reste refusée.`;

// Place totale laissée aux relevés dans l'historique, les plus récents d'abord.
const REPORTS = 12000;

// Ce que l'IA suivante doit savoir d'une réponse, en plus de son texte.
function reportOf(i) {
  const read = i.read || i.report?.read, actions = i.actions || i.report?.actions;
  return [...(read?.length ? [`[Fichiers lus par l'agent : ${read.join(', ')}]`] : []),
    ...(actions?.length ? [`[Actions de l'agent :\n${actions.join('\n')}]`] : [])].join('\n\n');
}

// Ce que l'interface montre avant que tu répondes.
function describe(call, root) {
  const raw = call.rawInput || {};
  const files = editedPaths(call).map((p) => ({ path: path.resolve(root, p), outside: !insideProject(root, p) }));
  const preview = (call.content || []).filter((c) => c.type === 'diff').map((c) => c.newText || '').join('\n…\n');
  const command = call.kind === 'execute' ? raw.command : undefined;
  const host = networkHost(call);
  const other = !command && !files.length && !host ? JSON.stringify(raw, null, 2) : undefined;
  return { kind: host ? 'network' : call.kind, title: call.title, phrase: command && said(call), command, files, other,
    repeat: grantKey(call) !== undefined, unsandboxed: !!command && outsideSandbox(raw),
    preview: preview.length > 4000 ? `${preview.slice(0, 4000)}\n… ${preview.length - 4000} caractères de plus, non affichés` : preview };
}

// Selon l'IA, un fichier est nommé par son chemin réel ou par un lien : on compare le chemin réel.
function realPath(file) {
  try { return fs.realpathSync(file); } catch { return file; } // supprimé ou déplacé
}

class Conversation {
  // host : le panneau, qui tient ce qui est commun (quotas, places, historique, affichage).
  // saved : ce que le disque gardait d'autre que les messages.
  constructor(host, id, items, saved = {}) {
    this.host = host;
    this.id = id;
    this.items = items;
    // La session de chaque IA : { id, seen, root, delegated }. « seen » : messages déjà vus.
    this.sessions = saved.sessions || {};
    this.opened = saved.opened || []; // toutes celles à effacer avec la conversation : { provider, id, root, home }
    this.tool = saved.tool || D.newName();
    this.asks = new Map();
    this.grants = new Set(); // sites et commandes autorisés pour cette conversation, oubliés à la fermeture de l'éditeur
    this.pending = []; // pièces jointes à la prochaine question
    this.queue = []; // questions envoyées pendant une réponse
    this.queueId = 0;
    this.subId = 0;
    this.missed = []; // messages d'erreur et textes rendus pendant qu'elle était cachée
    this.touched = new Set(); // fichiers modifiés par la réponse en cours
    this.warnings = new Map(); // fichiers modifiés aussi par une autre conversation
  }
  get busy() { return !!this.abort; }
  // Une IA y travaille : une question qui attend sa place n'en est pas encore là.
  get working() { return this.slot !== undefined; }
  get title() {
    const lost = this.missed.find((m) => m.restore || m.type === 'restore');
    return titleOf(this.items.length || !lost ? this.items : [{ role: 'user', text: lost.restore?.text || lost.text }]);
  }
  // Rien à perdre en la quittant : ni message, ni réponse en cours.
  get blank() { return !this.items.length && !this.busy && !this.missed.length; }
  // À garder en mémoire : le disque ne contient que les messages.
  get held() { return this.busy || this.pending.length > 0 || this.missed.length > 0; }

  // Affichée, la conversation écrit dans le panneau ; cachée, elle garde de quoi se redessiner.
  post(m) {
    if (this.live) this.track(m);
    if (this.host.current === this) return this.host.post(m);
    if (m.type === 'error' || m.type === 'restore') this.missed.push(m.restore ? { ...m, restore: { ...m.restore, force: true } } : m);
  }
  track(m) {
    const live = this.live;
    if (['slot', 'deciding', 'start'].includes(m.type)) {
      Object.assign(live, { stage: m, text: '', tools: new Map(), notes: [] });
      // Une autre IA prend le relais : son texte repart de zéro, les sous-agents déjà lancés restent en tête.
      for (const s of this.turn?.subs || []) s.at = 0;
    } else if (m.type === 'text') live.text += m.text;
    else if (m.type === 'tool') {
      const { at, n } = live.tools.get(m.id) || this.place();
      live.tools.set(m.id, { ...m, at, n });
    } else if (m.type === 'agent-note') live.notes.push({ ...m, ...this.place() });
    else if (m.type === 'context') live.context = m;
  }
  // L'endroit du fil où l'on en est : « at », la position dans le texte ; « n », l'ordre d'arrivée.
  place() { return this.live ? { at: this.live.text.length, n: ++this.live.n } : { at: 0, n: 0 }; }
  // Les actions de la réponse, à leur place dans le texte, pour la conversation enregistrée.
  steps(fates = new Map()) {
    return [...(this.live?.tools.values() || [])].filter((t) => !t.hidden).map(({ id, at, n, kind, title, command, status, answer }) => ({
      at, n, kind, title, command: command?.slice(0, 2000), status, answer, fate: fates.get(id) }));
  }
  // Redessine tout : les messages, puis la réponse là où elle en est.
  show({ carry } = {}) {
    const send = (m) => this.host.post(m), live = this.live;
    send({ type: 'load', id: this.id, items: this.items, busy: this.busy, since: live?.since, carry });
    // Avant la réponse en cours : un message d'erreur efface celle qui est affichée.
    for (const m of this.missed.splice(0)) send(m);
    if (live?.stage) {
      send(live.stage);
      // Dans l'ordre où tout est arrivé : un bout de texte, ce qui s'est passé là, la suite du texte.
      const events = [...live.tools.values(), ...live.notes, ...(this.turn?.subs || []).map((sub) => ({ type: 'sub', sub, at: sub.at, n: sub.n }))]
        .sort((a, b) => a.at - b.at || a.n - b.n);
      let from = 0;
      const upTo = (at) => { if (at > from) send({ type: 'text', text: live.text.slice(from, at) }); from = Math.max(from, at); };
      for (const m of events) { upTo(m.at); send(m); }
      upTo(live.text.length);
    }
    for (const { payload } of this.asks.values()) send(payload);
    if (live?.context) send(live.context);
    this.postPending(); this.postQueue();
  }

  save() {
    try {
      this.host.history.save(this.id, this.items, { sessions: this.sessions, opened: this.opened, tool: this.tool });
      return true;
    } catch (e) {
      this.post({ type: 'error', text: `Conversation non enregistrée : ${e.message}` });
      return false;
    }
  }
  postPending() { this.post({ type: 'pending', files: this.pending.map(({ id, name, kind }) => ({ id, name, kind })) }); }
  addPiece(make) {
    try {
      if (this.pending.length >= F.LIMITS.count) throw new Error(`Pas plus de ${F.LIMITS.count} pièces par question.`);
      this.pending.push(make());
    } catch (e) { this.post({ type: 'error', text: e.code === 'ENOENT' ? 'Fichier introuvable.' : e.message }); }
    this.postPending();
  }
  addSources(sources) { for (const s of sources) this.addPiece(() => F.makePiece(s, { dir: this.host.pieces, root: folder() })); }
  detach(id) {
    F.discard(this.pending.filter((p) => p.id === id), this.host.pieces);
    this.pending = this.pending.filter((p) => p.id !== id);
    this.postPending();
  }
  async pick() {
    const uris = await vscode.window.showOpenDialog({ canSelectMany: true, canSelectFiles: true, canSelectFolders: false, openLabel: 'Joindre' });
    this.addSources((uris || []).filter((u) => u.scheme === 'file').map((u) => ({ path: u.fsPath })));
  }
  askUser(call, root, provider, sub, reason) {
    const key = grantKey(call);
    if (key && this.grants.has(key)) return Promise.resolve(true);
    const id = ++this.host.askId, payload = { type: 'permission', id, provider, sub, reason, ...describe(call, root) };
    return new Promise((resolve) => { this.asks.set(id, { resolve, payload, key, call, root }); this.post(payload); this.host.attention(this); });
  }
  // En libre, Claude et Codex ont leur propre juge. Pour Ollama, qui n'en a pas, et Antigravity, dont le filtre hésite, celui-ci
  // répond quand l'action est sans danger. Sinon, ou s'il se tait, la question te revient avec sa raison.
  async consent(call, { root, provider, sub, c, signal }) {
    const key = grantKey(call);
    if (key && this.grants.has(key)) return true;
    let reason;
    if (c.level === 'libre' && c.reviewModel && c.enabled.ollama && ['ollama', 'antigravity'].includes(provider)) {
      try {
        const action = reviewable(call, { root, rules: A.restrictions(root) });
        const secret = action && await this.host.ctx.secrets.get(KEY);
        if (secret) {
          const v = await R.review({ key: secret, model: c.reviewModel, action, signal,
            asked: this.items.filter((i) => i.role === 'user').map((i) => i.text), previous: [...(this.live?.tools.values() || [])].map((t) => t.command || t.title || '') });
          this.host.quota.addOllama(c.reviewModel, v.usage || { input: 0, output: 0 }, c.resetDay);
          if (v.allow) return true;
          reason = v.reason;
        }
      } catch { /* pas de verdict : on demande */ }
      if (signal?.aborted) return false;
    }
    return this.askUser(call, root, provider, sub, reason);
  }
  reply(id, ok, always) {
    const ask = this.asks.get(id);
    if (!ask) return;
    if (ok === true && always === true && ask.key) this.grants.add(ask.key);
    if (!ask.payload.sub) this.answered(id, ask, ok === true);
    this.close(id, ok === true);
  }
  close(id, ok) { const ask = this.asks.get(id); this.asks.delete(id); ask.resolve(ok); this.host.attention(this); }
  // Ta réponse reste dans le fil, sur la ligne de l'action.
  answered(askId, { call, root }, ok) {
    if (!this.live) return;
    const id = call.toolCallId || `accord:${askId}`, answer = ok ? 'autorisé par toi' : 'refusé par toi';
    this.live.answers.set(id, answer);
    const local = (f) => (insideProject(root, f) ? path.relative(root, path.resolve(root, f)) || f : f);
    const known = this.live.tools.get(id) || { type: 'tool', id, kind: call.kind, ...phrase(call, local) };
    if (!known.hidden) this.post({ ...known, answer });
  }
  // « Arrêter » ferme les demandes : ce n'est pas un refus de ta part.
  denyAll() { for (const id of [...this.asks.keys()]) this.close(id, false); }
  attach() {
    const ed = vscode.window.activeTextEditor || vscode.window.visibleTextEditors[0];
    const error = (text) => this.post({ type: 'error', text });
    if (!ed) return error('Aucun fichier ouvert.');
    const sel = !ed.selection.isEmpty;
    const code = ed.document.getText(sel ? ed.selection : undefined);
    if (code.length > F.LIMITS.textChars) return error('Trop long (50 000 caractères au plus). Sélectionne un extrait.');
    this.addPiece(() => ({ id: F.newId(), kind: 'text', name: path.basename(ed.document.fileName) + (sel ? ' (sélection)' : ''), lang: ed.document.languageId, code }));
  }

  async ask({ text, forced, model }) {
    if (!String(text).trim()) return;
    const question = { text, forced, model, files: this.pending };
    this.pending = [];
    this.postPending();
    // Une réponse est en cours : la question attend son tour, avec ses pièces et l'IA choisie.
    if (this.abort) { this.queue.push({ id: ++this.queueId, ...question }); return this.postQueue(); }
    await this.execute(this.enter(question));
  }
  // La question entre dans la conversation et s'affiche.
  enter({ text, files, forced, model }) {
    const item = { role: 'user', text, files };
    this.items.push(item);
    this.post({ type: 'user', item });
    return { forced, model };
  }
  postQueue() { this.post({ type: 'queue', items: this.queue.map(({ id, text, files }) => ({ id, text, files: files.map((f) => f.name) })) }); }
  // Rend des questions non envoyées : leurs pièces à la prochaine question, leur texte au champ de saisie.
  giveBack(questions) {
    this.pending = [...questions.flatMap((q) => q.files), ...this.pending];
    this.postPending();
    this.postQueue();
  }
  unqueue(id) {
    const found = this.queue.find((q) => q.id === id);
    if (!found) return;
    this.queue = this.queue.filter((q) => q !== found);
    this.giveBack([found]);
    this.post({ type: 'restore', text: found.text });
  }
  async retry() {
    const last = this.items[this.items.length - 1];
    // Relancer après des modifications les ferait une seconde fois.
    if (this.abort || last?.role !== 'assistant' || last.acted) return;
    this.items.pop();
    // Une session qui a vu la réponse écartée la prendrait pour acquise.
    for (const [p, s] of Object.entries(this.sessions)) if (s.seen > this.items.length) delete this.sessions[p];
    this.post({ type: 'load', items: this.items });
    await this.execute({ minTier: last.tier });
  }

  async resume(forced, model) {
    if (this.abort || !this.items[this.items.length - 1]?.interrupted) return;
    this.items.push({ role: 'user', text: RESUME, handoff: true });
    this.post({ type: 'load', items: this.items });
    await this.execute({ forced, model });
  }

  async execute({ forced, model, minTier }) {
    const abort = (this.abort = new AbortController());
    this.live = { since: Date.now(), text: '', tools: new Map(), notes: [], answers: new Map(), n: 0 };
    this.touched.clear(); this.warnings.clear();
    abort.signal.addEventListener('abort', () => this.denyAll(), { once: true });
    this.post({ type: 'busy', busy: true });
    const user = this.items[this.items.length - 1];
    const prev = this.items.slice(0, -1).reverse().find((i) => i.role === 'assistant');
    // La dernière vraie question : ni « oui », ni « Continuer ».
    const prevUser = this.items.slice(0, -1).reverse().find((i) => i.role === 'user' && !i.handoff && !isReply(i.text));
    const stopped = user.handoff ? this.items[this.items.length - 2] : undefined;
    let room = REPORTS;
    const reports = this.items.map((i, n) => ({ n, text: reportOf(i) })).reverse()
      .filter(({ text }) => text && (room -= text.length) >= 0).reduce((all, { n, text }) => all.set(n, text), new Map());
    const messages = this.items.map((i, n) => {
      const files = F.piecesOf(i);
      const content = [i.handoff ? handoff(NAMES[this.items[n - 1].provider]) : i.text, ...files.map(F.describePiece),
        ...(i.cancelled ? ['[Réponse à ce message arrêtée par l’utilisateur avant la fin.]'] : []),
        ...(i.changed?.length ? [`[Fichiers modifiés par l'agent : ${i.changed.join(', ')}]`] : []),
        ...(reports.has(n) ? [reports.get(n)] : []),
        ...(i.subs?.length ? [`[Missions confiées à des sous-agents :\n${i.subs.map((s) => `${s.objectif.slice(0, 200)} : ${STATES[s.state]}`).join('\n')}]`] : [])].join('\n\n');
      return { role: i.role, content, media: F.mediaOf(files) };
    });
    const texts = F.piecesOf(user).filter((f) => f.kind === 'text');
    const chars = texts.reduce((n, f) => n + f.code.length, 0);
    try {
      if (this.host.slots.full) this.post({ type: 'slot' });
      this.slot = await this.host.slots.take(abort.signal);
      // Lus après l'attente : les réglages et les quotas ont pu changer.
      const c = cfg();
      await this.host.prepare();
      const status = this.host.quota.status(c);
      const decide = stopped ? undefined : this.decider(c, status, abort.signal,
        { text: user.text, pieces: F.piecesOf(user), previousQuestion: prevUser?.text, previousTier: prev?.tier,
          // Un message court s'appuie souvent sur ce qui précède ; un long se suffit.
          previousAnswer: user.text.length < 200 ? prev?.text : undefined });
      // Les sous-agents de cette question, et ce qu'ils ont modifié.
      const turn = (this.turn = { subs: [], changed: new Set(), acted: false, messages });
      const asked = D.ASKED.test(user.text);
      let tier;
      if (F.piecesOf(user).some((f) => f.kind === 'other') && (!projectRoot() || !c.enabled.claude)) {
        throw new Error('Ce type de fichier (ou un texte de plus de 50 000 caractères) demande l’agent : ouvre un dossier approuvé, avec Claude Code activé.');
      }
      const r = await answer({ decide,
        messages, text: user.text, attachedChars: chars, previousTier: prev?.tier,
        judgeOllama: c.decisionMode === 'modele',
        resume: stopped && { tier: stopped.tier, exclude: stopped.provider },
        direct: asked && c.delegation && !!projectRoot(),
        forced: forced || undefined, model: forced && typeof model === 'string' ? model : undefined,
        minTier, status, reserve: c.reserve, order: c.order, enabled: c.enabled, defaults: c.defaults,
        reads: (step, piece) => this.reads(step, piece, c),
        emit: (e) => { if (e.type === 'start') tier = e.tier; this.post(e); },
        onLimit: (p, at, fam) => this.host.quota.block(p, at ? at * 1000 : undefined, fam),
        ask: (step, msgs, onText) => this.orchestrate(step, msgs, onText, c, abort.signal, { turn, give: tier === 'difficile' || asked }),
      });
      this.settle(turn);
      const steps = this.steps();
      const item = { role: 'assistant', text: r.text, tier: r.tier, provider: r.provider, model: r.model, reasons: r.reasons, notes: [...(r.notes || []), ...this.warnings.values()], fallback: r.fallback, agent: r.agent, acted: r.acted, changed: r.changed, context: r.context, dropped: r.dropped, resumed: r.resumed, session: !!r.kept, report: r.report, ...(steps.length ? { steps } : {}), ...(turn.subs.length ? { subs: turn.subs } : {}) };
      this.items.push(item);
      if (r.kept) this.sessions[r.provider] = { ...r.kept, seen: this.items.length };
      this.post({ type: 'done', item });
    } catch (e) {
      this.settle(this.turn);
      const halted = abort.signal.aborted; // « Arrêter », et non une panne
      // Après une panne, la file ne part pas à l'aveugle : elle revient dans le champ de saisie.
      const back = halted ? [] : this.queue.splice(0);
      if (e.acted) {
        // L'agent a déjà agi : la question reste, avec ce qui a changé.
        const why = e.kind === 'cancel' ? 'arrêt demandé' : e.kind === 'limit' ? 'limite atteinte' : e.message;
        if (e.kind === 'limit') this.host.quota.block(e.provider, e.resetsAt ? e.resetsAt * 1000 : undefined, e.family);
        this.items.push({ role: 'assistant', text: `${e.text ? `${e.text}\n\n` : ''}**Interrompu :** ${why}. Vérifie ce qui a été fait avant de continuer.`,
          tier: e.tier, provider: e.provider, reasons: e.reasons, agent: true, acted: true, interrupted: true, notes: [...this.warnings.values()], changed: e.changed, actions: e.actions, steps: this.steps(new Map((e.steps || []).map((s) => [s.id, s.fate]))), read: e.read, ...(this.turn?.subs.length ? { subs: this.turn.subs } : {}) });
        this.post({ type: 'load', items: this.items });
        if (back.length) {
          this.giveBack(back);
          this.post({ type: 'restore', text: back.map((q) => q.text).join('\n\n') });
          this.post({ type: 'error', text: 'Message en attente remis dans le champ de saisie, sans être envoyé.' });
        }
      } else if (halted && this.queue.length && !user.handoff) {
        // La suite part aussitôt : la question arrêtée reste, pour qu'elle garde son contexte.
        user.cancelled = true;
        this.post({ type: 'load', items: this.items });
      } else {
        this.items.pop(); // la question revient dans le champ de saisie, ou le bouton « Continuer » reparaît
        this.post({ type: 'load', items: this.items });
        this.giveBack([{ files: F.piecesOf(user) }, ...back]);
        const text = [user.handoff ? '' : user.text, ...back.map((q) => q.text)].filter(Boolean).join('\n\n');
        // « force » : les messages de la file s'ajoutent au brouillon au lieu d'être perdus.
        this.post({ type: 'error', text: e.kind === 'cancel' ? 'Arrêté.' : e.message, restore: text ? { text, force: back.length > 0 } : undefined });
      }
    } finally {
      this.denyAll();
      this.abort = undefined;
      this.turn = undefined;
      this.live = undefined;
      this.touched.clear();
      if (this.slot !== undefined) this.host.slots.give(this.slot);
      this.slot = undefined;
      this.post({ type: 'busy', busy: false });
      this.save();
      this.host.sendQuota();
      this.host.refresh();
    }
    const next = this.queue.shift();
    if (!next) return this.host.finished(this);
    this.postQueue();
    await this.execute(this.enter(next));
  }

  // La carte d'un sous-agent interne au programme qui répond.
  internal(sub, provider) {
    if (!this.turn) return;
    let card = this.turn.subs.find((s) => s.id === sub.id);
    if (!card) this.turn.subs.push((card = { interne: true, provider, ...this.place() }));
    Object.assign(card, sub);
    this.post({ type: 'sub', sub: card });
  }
  // Une autre conversation en cours a modifié le même fichier. Vrai la première fois.
  warn(file, other) {
    const key = `${file}\0${other.id}`;
    if (this.warnings.has(key)) return false;
    const text = `⚠ « ${path.basename(file)} » a aussi été modifié par la conversation « ${other.title} », encore en cours : vérifie que rien n’a été écrasé.`;
    this.warnings.set(key, text);
    this.post({ type: 'agent-note', text });
    return true;
  }
  // La réponse est finie : plus rien ne tourne.
  settle(turn) { for (const s of turn?.subs || []) if (s.state === 'running' || s.state === 'waiting') Object.assign(s, { state: s.background ? 'launched' : 'stopped', action: undefined, command: undefined }); }

  // Qui juge la difficulté, pour une question comme pour une mission.
  decider(c, status, signal, { pieces = [], ...question }) {
    if (c.decisionMode === 'adresse') {
      // Un autre service ne reçoit ni le nom ni le contenu des pièces.
      return async () => J.decideElsewhere({ ...question, attachments: (await preview(pieces, { content: false })).attachments, url: c.decisionUrl, model: c.decisionCustomModel,
        key: await this.host.ctx.secrets.get(J.keyName(c.decisionUrl)), signal, timeoutMs: c.decisionTimeoutMs });
    }
    // Clef tourne sur Ollama : désactiver Ollama le coupe aussi.
    if (c.decisionMode !== 'modele' || !c.enabled.ollama || status.ollama.blocked) return undefined;
    return async () => {
      const d = await P.decideTier({ ...question, ...await preview(pieces), model: c.decisionModel, key: await this.host.ctx.secrets.get(KEY), signal, timeoutMs: c.decisionTimeoutMs });
      this.host.quota.addOllama(c.decisionModel, d.usage, c.resetDay);
      return d;
    };
  }

  // La session à rouvrir chez cette IA, s'il y en a une d'utilisable.
  session(provider, root) {
    const s = this.sessions[provider];
    return s && s.root === root && s.seen < this.items.length ? s : undefined;
  }

  // Ferme la session de la dernière IA, sans quitter la conversation. La prochaine question en ouvre une neuve.
  async endSession() {
    const last = this.items[this.items.length - 1];
    if (this.busy || !last?.session || last.ended) return;
    const yes = 'Fermer la session', name = NAMES[last.provider];
    const choice = await vscode.window.showWarningMessage(`Aiguilleur : fermer la session de ${name} ?`,
      { modal: true, detail: `La conversation reste. À la prochaine question, ${name} repartira de l’historique et du relevé de ses actions, sans le contenu des fichiers lus.` }, yes);
    // Une question a pu partir pendant la confirmation.
    if (choice !== yes || this.busy || this.items[this.items.length - 1] !== last) return;
    delete this.sessions[last.provider];
    last.ended = true;
    this.save();
    this.post({ type: 'load', items: this.items });
  }

  // L'agent principal, avec l'outil « deleguer » s'il y a droit. Ollama ne dirige pas : ses petits modèles exécutent.
  async orchestrate(step, messages, onText, c, signal, { turn, give }) {
    // Une session ouverte avec l'outil le garde : l'ôter ferait relire tout son contexte au plein tarif.
    if (!(give || this.session(step.provider, projectRoot())?.delegated) || !c.delegation || !projectRoot() || step.provider === 'ollama') return this.call(step, messages, onText, c, signal);
    let hold;
    const delegation = await D.startDelegation({ node: A.command(), signal, name: this.tool, handle: (mission, stop) => this.delegate(mission, c, stop, turn, hold) });
    let r;
    try {
      r = await this.call(step, messages, onText, c, signal, { delegation, hold: (h) => { hold = h; } });
    } catch (e) {
      await delegation.close();
      // Un sous-agent a modifié quelque chose : pas de relais automatique, qui le referait.
      if (turn.acted) Object.assign(e, { acted: true, changed: [...new Set([...(e.changed || []), ...turn.changed])] });
      throw e;
    }
    await delegation.close();
    if (turn.acted) Object.assign(r, { acted: true, changed: [...new Set([...(r.changed || []), ...turn.changed])] });
    return r;
  }

  // Une mission : mêmes niveaux, ordre, quotas et accords qu'une question, sans le droit de déléguer.
  async delegate(mission, c, signal, turn, hold) {
    const card = { id: ++this.subId, state: 'running', objectif: mission.objectif, fichiers: mission.fichiers, limites: mission.limites, attendu: mission.reponse_attendue, ...this.place() };
    const update = (patch) => { Object.assign(card, patch); this.post({ type: 'sub', sub: card }); };
    const keep = ({ acted, changed }) => { turn.acted = turn.acted || !!acted; for (const f of changed || []) turn.changed.add(f); };
    turn.subs.push(card);
    update({});
    hold?.pause();
    try {
      const status = this.host.quota.status(c);
      const r = await answer({
        decide: this.decider(c, status, signal, { text: mission.objectif }),
        messages: [{ role: 'user', content: D.prompt(mission) }], text: mission.objectif,
        status, reserve: c.reserve, order: c.order, enabled: c.enabled, defaults: c.defaults, judgeOllama: c.decisionMode === 'modele',
        emit: (e) => { if (e.type === 'start') update({ provider: e.provider, model: e.model, tier: e.tier, action: undefined, command: undefined }); },
        onLimit: (p, at, fam) => this.host.quota.block(p, at ? at * 1000 : undefined, fam),
        ask: async (step, msgs, onText) => {
          const done = await this.call(step, msgs, onText, c, signal, { sub: card, update });
          // Une réponse vide ne sert à rien : l'IA suivante prend la mission.
          if (done.empty && !done.acted) throw new Error('réponse vide');
          return done;
        },
      });
      keep(r);
      // Arrêté sur un refus : la mission n'est pas faite.
      update({ state: r.halted ? 'failed' : 'done', error: r.halted ? 'arrêté sur une action refusée' : undefined,
        provider: r.provider, model: r.model, action: undefined, command: undefined, changed: r.changed, result: r.text.slice(0, 4000) });
      const who = `${NAMES[r.provider]}${r.model ? ` (${r.model})` : ''}`;
      return { isError: !!r.halted, text: `Sous-agent : ${who}.${r.halted ? ' Mission non terminée : une action a été refusée.' : ''}\n\n${r.text}\n\nFichiers modifiés, relevés par Aiguilleur : ${r.changed?.join(', ') || 'aucun'}.` };
    } catch (e) {
      keep(e);
      const why = e.kind === 'cancel' ? 'arrêt demandé' : e.message;
      update({ state: signal.aborted ? 'stopped' : 'failed', action: undefined, command: undefined, error: why, changed: e.changed });
      return { isError: true, text: `Le sous-agent a échoué : ${why}.${e.changed?.length ? ` Il avait déjà modifié : ${e.changed.join(', ')}. Vérifie avant de refaire.` : ''}` };
    } finally { hold?.resume(); }
  }

  async call(step, messages, onText, c, signal, { delegation, hold, sub, update } = {}) {
    const base = { messages, onText, signal, cwd: this.host.cwd, timeoutMs: c.timeoutMs,
      // Le menu du panneau l'emporte ; sur « auto », c'est le niveau écrit dans l'ordre des modèles.
      effort: c.effort || step.effort };
    let r;
    // Dans un dossier approuvé, chaque IA agit ; sinon, elle ne fait que répondre.
    const root = projectRoot();
    // Les agents Claude et Ollama passent par le SDK d'Anthropic, téléchargé à la première demande.
    if (root && (step.provider === 'claude' || step.provider === 'ollama')) await SDK.ensure(vscode, signal, this.host.components);
    // Antigravity et Ollama ont un dossier par conversation, avec leurs sessions, effacé avec elle.
    // Celui de Codex, trop lourd (36 Mo d'extensions), est commun.
    const home = (name) => path.join(name === 'codex' ? this.host.store : this.host.sessionsDir(this.id), `${name}${sub ? '-sous-agent' : ''}`);
    // Quel que soit son remplissage : c'est toi qui fermes une session, par le compteur de contexte.
    const known = root && !sub ? this.session(step.provider, root) : undefined;
    // « turn.messages » n'est pas coupé : « seen » compte tous les messages.
    const missed = known && trim(this.turn.messages.slice(known.seen));
    const resume = known && { id: known.id, messages: missed, delegated: known.delegated,
      media: await this.media(step, missed, c) };
    const agent = { root, level: c.level, delegation, hold, resume,
      onSession: (id) => { if (root && ['claude', 'codex'].includes(step.provider)) this.opened.push({ provider: step.provider, id, root, ...(sub ? { sub: true } : {}) }); },
      onChange: (files) => this.host.touch(this, files.map((f) => realPath(path.resolve(root, f)))),
      onSubagent: sub ? undefined : (s) => this.internal(s, step.provider),
      onTool: sub ? (tool) => { if (!tool.hidden) update({ action: tool.title, command: A.runningCommand(sub.command, tool) }); } : (tool) => this.post({ type: 'tool', ...tool, answer: this.live?.answers.get(tool.id) }),
      onNote: sub ? (note) => update({ note }) : (text) => this.post({ type: 'agent-note', text }),
      onContext: sub ? () => {} : (context) => this.post({ type: 'context', context }),
      onPermission: sub ? async (call) => {
        update({ state: 'waiting' });
        try { return await this.consent(call, { root, provider: step.provider, sub: sub.id, c, signal }); } finally { update({ state: 'running' }); }
      } : (call) => this.consent(call, { root, provider: step.provider, c, signal }) };
    try { r = await this.launch(step, c, { base, agent, root, home }); }
    catch (e) { if (e.spoiled && !sub) delete this.sessions[step.provider]; throw e; }
    if (root && !sub && r.session) r.kept = { id: r.session, root, delegated: !!delegation };
    return r;
  }

  ollamaModel(step, c) { return step.model || (step.size === 'small' ? c.small : c.large); }
  // Cette IA lit-elle cette pièce jointe ?
  async reads(step, piece, c) {
    const sees = step.provider === 'ollama' && !!piece.mime && await P.ollamaSees(this.ollamaModel(step, c));
    return F.reads(step.provider, piece, { agent: !!projectRoot(), sees });
  }
  // Les images et PDF de ces messages, sans ceux que cette IA ne lirait pas.
  async media(step, messages, c) {
    const pieces = messages.flatMap((m) => m.media || []), kept = await Promise.all(pieces.map((p) => this.reads(step, p, c)));
    return F.loadMedia(pieces.filter((_, n) => kept[n]));
  }

  // Lance le programme de l'IA choisie.
  async launch(step, c, { base, agent, root, home }) {
    base = { ...base, media: await this.media(step, base.messages, c) };
    let r;
    if (step.provider === 'claude') {
      let overage = false;
      const onQuota = (i) => {
        this.host.quota.fromClaude(i);
        if (i.isUsingOverage && !overage) { overage = true; vscode.window.showWarningMessage('Aiguilleur : Claude puise dans ton usage supplémentaire payant. Le mode Auto l’évite jusqu’à la remise à zéro.'); }
      };
      const claude = { ...base, cmd: c.claudePath, model: step.model || c.claudeModel, onQuota };
      // Les fichiers que l'agent doit ouvrir lui-même : leur copie est lisible sans demande.
      const extraDirs = this.items.flatMap(F.piecesOf).filter((f) => f.kind === 'other' && f.path.startsWith(this.host.pieces + path.sep)).map((f) => path.dirname(f.path));
      r = root ? await A.askClaudeAgent({ ...claude, ...agent, extraDirs }) : await P.askClaude(claude);
      if (overage) return r;
    } else if (step.provider === 'antigravity') {
      const agy = { ...base, cmd: c.agyPath, model: step.model };
      // En chat, Antigravity ne dit pas la taille de sa fenêtre : demandée à part, pendant la réponse.
      const size = root ? undefined : A.antigravityContextSize({ cmd: c.agyPath, cwd: this.host.cwd, home: home('antigravity'), model: agy.model });
      r = root ? await A.askAntigravityAgent({ ...agy, ...agent, home: home('antigravity'), cacheDir: path.join(this.host.store, 'cache-paquets') }) : await P.askAntigravity(agy);
      if (r.context && !r.context.size) r.context.size = await size;
    } else if (step.provider === 'codex') {
      const codex = { ...base, cmd: c.codexPath, model: step.model, home: home('codex') };
      r = await A.askCodexAgent(root ? { ...codex, ...agent }
        : { ...codex, root: this.host.cwd, level: 'chat', system: P.SYSTEM, onPermission: async () => false });
    } else {
      const ollama = { ...base, model: this.ollamaModel(step, c), key: await this.host.ctx.secrets.get(KEY) };
      r = root ? await A.askOllamaAgent({ ...ollama, ...agent, cmd: c.claudePath, configDir: home('ollama'), cacheDir: path.join(this.host.store, 'cache-paquets') }) : await P.askOllama(ollama);
      if (r.usage) this.host.quota.addOllama(r.model, r.usage, c.resetDay);
      // La taille annoncée par le programme de Claude ne vaut pas pour ces modèles.
      if (r.context) r.context.size = await P.ollamaContextSize(r.model);
    }
    this.host.quota.unblock(step.provider, step.model);
    return r;
  }
}

module.exports = { Conversation };
