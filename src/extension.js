'use strict';
const vscode = require('vscode');
const crypto = require('crypto');
const path = require('path');
const { fileURLToPath } = require('url');
const F = require('./pieces');
const P = require('./providers');
const A = require('./agent');
const SDK = require('./sdk');
const D = require('./delegation');
const { editedPaths, insideProject } = require('./policy');
const { Quota } = require('./quota');
const { answer, NAMES } = require('./engine');
const { USABLE, TIERS, ORDER, excluded, isReply } = require('./router');
const { ComposeEditor, PRESETS, presetOrder, profileOrder, resolveCost, sanitizeOrder, sanitizeProfiles, sameEffectiveOrder } = require('./compose');
const { History, pickConversation, newId } = require('./history');

const KEY = 'aiguilleur.ollamaKey';
const EFFORTS = ['auto', 'low', 'medium', 'high', 'xhigh', 'max'];
// Les seuls réglages que le panneau peut changer, avec leurs valeurs permises.
const PANEL = { effort: ['reasoning', EFFORTS], level: ['agent.level', ['equilibre', 'prudent', 'libre']] };
const cfg = () => {
  const c = vscode.workspace.getConfiguration('aiguilleur');
  const enabled = Object.fromEntries(USABLE.map((p) => [p, c.get(`${p}.enabled`) !== false]));
  const order = Object.fromEntries(TIERS.map((t) => [t, c.get(`order.${t}`)]));
  const profiles = sanitizeProfiles(c.get('profiles'));
  // Si « aiguilleur.cost » n'est pas encore enregistré, on le déduit de l'ordre existant (reprise avant 0.10.2).
  const inspected = typeof c.inspect === 'function' ? c.inspect('cost') : undefined;
  const rawCost = inspected
    ? (inspected.workspaceFolderValue ?? inspected.workspaceValue ?? inspected.globalValue)
    : c.get('cost');
  return {
    claudePath: c.get('claude.path'), claudeModel: c.get('claude.model'),
    agyPath: c.get('antigravity.path'), agyModel: c.get('antigravity.model'),
    codexPath: c.get('codex.path') || 'codex',
    small: c.get('ollama.smallModel'), large: c.get('ollama.largeModel'),
    budget: c.get('ollama.monthlyBudgetUsd'), resetDay: c.get('ollama.resetDay'), prices: c.get('ollama.prices') || {},
    decisionMode: c.get('decision.mode'), decisionModel: c.get('decision.model'),
    reserve: c.get('reservePercent') / 100, timeoutMs: c.get('timeoutSeconds') * 1000,
    level: PANEL.level[1].includes(c.get('agent.level')) ? c.get('agent.level') : 'equilibre',
    effort: EFFORTS.includes(c.get('reasoning')) && c.get('reasoning') !== 'auto' ? c.get('reasoning') : undefined,
    delegation: c.get('delegation.enabled') !== false,
    enabled,
    order,
    profiles,
    cost: resolveCost({ cost: rawCost, order, profiles, enabled }),
  };
};

// Le dossier où l'agent peut agir : ouvert, local et approuvé. Sinon, simple chat.
function folder() {
  const active = vscode.window.activeTextEditor?.document.uri;
  const found = (active && vscode.workspace.getWorkspaceFolder?.(active)) || vscode.workspace.workspaceFolders?.[0];
  return found?.uri.scheme === 'file' ? found.uri.fsPath : undefined;
}
const projectRoot = () => (vscode.workspace.isTrusted === false ? undefined : folder());

// Ce que le chat affiche : l'agent est-il actif, et sinon pourquoi.
function agentState(c) {
  const dir = folder();
  if (!Object.values(c.enabled).some(Boolean)) return { state: 'disabled' };
  if (!dir) return { state: 'nofolder' };
  return { state: vscode.workspace.isTrusted === false ? 'untrusted' : 'active', folder: path.basename(dir) };
}

const RESUME = 'Continuer la tâche interrompue.';
const STATES = { running: 'en cours', waiting: 'attend un accord', done: 'terminé', failed: 'échec', stopped: 'arrêté', launched: 'lancé' };
// Ce que reçoit l'IA qui reprend. Les fichiers et actions de la précédente figurent dans l'historique.
const handoff = (name) => `Un autre agent (${name}) a été interrompu avant d'avoir fini la demande ci-dessus. Termine-la à sa place.
Avant d'agir, lis les fichiers concernés pour vérifier leur état réel : ne refais pas ce qui est fait et n'annule rien.
Une action au résultat inconnu a pu aboutir : vérifie avant de la relancer. Une action refusée reste refusée.`;

// Ce que l'interface montre avant que tu répondes.
function describe(call, root) {
  const raw = call.rawInput || {};
  const files = editedPaths(call).map((p) => ({ path: path.resolve(root, p), outside: !insideProject(root, p) }));
  const preview = (call.content || []).filter((c) => c.type === 'diff').map((c) => c.newText || '').join('\n…\n');
  const command = call.kind === 'execute' ? raw.command : undefined;
  const other = !command && !files.length ? JSON.stringify(raw, null, 2) : undefined;
  return { kind: call.kind, title: call.title, command, files, other,
    preview: preview.length > 4000 ? `${preview.slice(0, 4000)}\n… ${preview.length - 4000} caractères de plus, non affichés` : preview };
}

class Chat {
  constructor(ctx) {
    this.ctx = ctx;
    this.quota = new Quota(ctx.globalState);
    this.store = ctx.globalStorageUri.fsPath;
    this.cwd = path.join(this.store, 'vide');
    this.asks = new Map();
    this.askId = 0;
    this.subId = 0;
    const data = (ctx.storageUri || ctx.globalStorageUri).fsPath;
    this.pieces = path.join(data, 'pieces');
    this.pending = []; // pièces jointes à la prochaine question
    this.queue = []; // questions envoyées pendant une réponse
    this.queueId = 0;
    this.history = new History(path.join(data, 'conversations'));
    this.restore();
  }
  // La conversation ouverte la dernière fois. Jusqu'à la 0.7.2, la seule gardée était dans l'état de l'éditeur.
  restore() {
    const id = this.ctx.workspaceState.get('conversation');
    const found = id && this.history.read(id);
    this.id = found ? id : newId();
    this.items = found ? found.items : [];
    const old = this.ctx.workspaceState.get('chat');
    if (!old?.length || found) return;
    this.items = old;
    if (this.save()) this.ctx.workspaceState.update('chat', undefined);
  }
  save() {
    try {
      this.history.save(this.id, this.items);
      this.ctx.workspaceState.update('conversation', this.id);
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
  addSources(sources) { for (const s of sources) this.addPiece(() => F.makePiece(s, { dir: this.pieces, root: folder() })); }
  detach(id) {
    F.discard(this.pending.filter((p) => p.id === id), this.pieces);
    this.pending = this.pending.filter((p) => p.id !== id);
    this.postPending();
  }
  async pick() {
    const uris = await vscode.window.showOpenDialog({ canSelectMany: true, canSelectFiles: true, canSelectFolders: false, openLabel: 'Joindre' });
    this.addSources((uris || []).filter((u) => u.scheme === 'file').map((u) => ({ path: u.fsPath })));
  }
  async set(key, value) {
    const allowed = Object.hasOwn(PANEL, key) ? PANEL[key] : undefined;
    if (!allowed?.[1].includes(value)) return;
    await vscode.workspace.getConfiguration('aiguilleur').update(allowed[0], value, vscode.ConfigurationTarget.Global);
    this.sendQuota();
  }
  // Le sélecteur de coût charge le profil mémorisé (ou ses valeurs par défaut) sans écraser les autres profils.
  async applyPreset(id) {
    const c = cfg();
    if (!Object.hasOwn(PRESETS, id)) return this.sendQuota();
    const profiles = sanitizeProfiles(c.profiles);
    const prev = c.cost;
    const currentOrder = Object.fromEntries(TIERS.map((t) => [t, Array.isArray(c.order[t]) ? c.order[t] : ORDER[t]]));
    const prevSaved = profileOrder(prev, { profiles, enabled: c.enabled });
    let profilesChanged = false;
    // Si l'ordre courant a été retouché à la main dans settings.json, on le garde dans le profil quitté.
    if (prev && prev !== id && !sameEffectiveOrder(currentOrder, prevSaved, c.enabled)) {
      const cleanPrev = sanitizeOrder(currentOrder);
      if (sameEffectiveOrder(cleanPrev, presetOrder(prev, c.enabled), c.enabled)) {
        if (profiles[prev]) { delete profiles[prev]; profilesChanged = true; }
      } else {
        profiles[prev] = cleanPrev;
        profilesChanged = true;
      }
    }
    const nextOrder = profileOrder(id, { profiles, enabled: c.enabled });
    const conf = vscode.workspace.getConfiguration('aiguilleur');
    this.applying = true;
    try {
      if (profilesChanged) await conf.update('profiles', profiles, vscode.ConfigurationTarget.Global);
      await conf.update('cost', id, vscode.ConfigurationTarget.Global);
      for (const tier of TIERS) await conf.update(`order.${tier}`, nextOrder[tier], vscode.ConfigurationTarget.Global);
    } finally {
      this.applying = false;
    }
    this.sendQuota();
    this.onPresetApplied?.();
  }
  askUser(call, root, provider, sub) {
    const id = ++this.askId, payload = { type: 'permission', id, provider, sub, ...describe(call, root) };
    return new Promise((resolve) => { this.asks.set(id, { resolve, payload }); this.post(payload); });
  }
  reply(id, ok) { const ask = this.asks.get(id); if (ask) { this.asks.delete(id); ask.resolve(ok === true); } }
  denyAll() { for (const id of [...this.asks.keys()]) this.reply(id, false); }
  post(m) { this.view?.webview.postMessage(m); }
  async prepare() { await vscode.workspace.fs.createDirectory(vscode.Uri.file(this.cwd)); }

  resolveWebviewView(view) {
    this.view = view;
    const media = vscode.Uri.joinPath(this.ctx.extensionUri, 'media');
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    const uri = (f) => view.webview.asWebviewUri(vscode.Uri.joinPath(media, f));
    const nonce = crypto.randomBytes(16).toString('hex');
    view.webview.html = `<!DOCTYPE html><html lang="fr"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${view.webview.cspSource}; script-src 'nonce-${nonce}'">
<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="${uri('chat.css')}"></head><body>
<div id="quota" aria-label="Quotas"></div><main id="log" aria-live="polite"></main>
<div id="queue" aria-label="Messages en attente" hidden></div>
<div id="busy" hidden><span class="rail" aria-hidden="true"><svg viewBox="0 0 34 14" width="34" height="14" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"><path d="M2 10h30M10 10c6 0 6-6 12-6h10"/></svg><i></i><i></i></span><span id="busy-text" role="status"></span><span id="busy-time"></span></div>
<form id="form"><div id="chips" hidden></div><textarea id="input" rows="3" placeholder="Pose ta question… (Maj + glisser un fichier)" aria-label="Question"></textarea>
<div class="bar"><select id="who" aria-label="Service" title="IA qui répond"><option value="">Auto</option><option value="ollama">Ollama Cloud</option><option value="antigravity">Antigravity</option><option value="codex">Codex</option><option value="claude">Claude Code</option></select>
<button type="button" id="order" class="ghost icon" title="Composer l’ordre des modèles" aria-label="Composer l’ordre des modèles"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 4h11M2.5 8h7M2.5 12h4.5"/><path d="M12.5 7.5v5M10.7 10.7 12.5 12.5l1.8-1.8"/></svg></button>
<select id="cost" aria-label="Coût" title="Profil de coût : charge l’ordre des modèles mémorisé pour Éco, Équilibré ou Max. Chaque profil se modifie dans « Composer l’ordre des modèles »."><option value="econome">Éco</option><option value="equilibre">Équilibré</option><option value="qualite">Max</option></select>
<select id="effort" aria-label="Réflexion" title="Niveau de réflexion, à partir de la prochaine question. « Auto » suit l’ordre des modèles."><option value="auto">Réfl. auto</option><option value="low">Réfl. légère</option><option value="medium">Réfl. moyenne</option><option value="high">Réfl. forte</option><option value="xhigh">Réfl. très forte</option><option value="max">Réfl. maximale</option></select>
<select id="level" aria-label="Permissions" title="Permissions : ce que l’agent fait sans demander"><option value="equilibre">Équilibré</option><option value="prudent">Prudent</option><option value="libre">Libre (filtré)</option></select>
<button type="button" id="pick" class="ghost icon" title="Joindre un fichier de l’ordinateur" aria-label="Joindre un fichier"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><path d="M12.5 7.5 8 12a3 3 0 0 1-4.2-4.2l5-5a2 2 0 0 1 2.8 2.8l-5 5a1 1 0 0 1-1.4-1.4L9.5 5"/></svg></button>
<button type="button" id="attach" class="ghost icon" title="Joindre la sélection, ou le fichier ouvert" aria-label="Joindre le code">&lt;/&gt;</button>
<button id="send" type="submit" class="icon" title="Envoyer" aria-label="Envoyer">↑</button></div>
<div id="foot"><div id="agent" aria-live="polite"></div><div id="context" title="Place occupée dans la mémoire de travail du modèle au dernier échange"></div></div></form>
<script nonce="${nonce}" src="${uri('chat.js')}"></script></body></html>`;
    view.webview.onDidReceiveMessage((m) => this.onMessage(m).catch((e) => this.post({ type: 'error', text: e.message })));
    view.onDidDispose(() => { this.view = undefined; this.denyAll(); });
  }

  async onMessage(m) {
    if (m.type === 'ready') {
      this.post({ type: 'load', items: this.items, busy: !!this.abort });
      for (const sub of this.turn?.subs || []) this.post({ type: 'sub', sub });
      for (const { payload } of this.asks.values()) this.post(payload);
      this.postPending(); this.postQueue(); this.sendQuota(); this.refresh();
    }
    else if (m.type === 'permission-answer') this.reply(m.id, m.ok);
    else if (m.type === 'trust') await vscode.commands.executeCommand('workbench.trust.manage');
    else if (m.type === 'ask') await this.ask(m);
    else if (m.type === 'retry') await this.retry();
    else if (m.type === 'continue') await this.resume(m.forced);
    else if (m.type === 'stop') this.abort?.abort();
    else if (m.type === 'unqueue') this.unqueue(m.id);
    else if (m.type === 'attach') this.attach();
    else if (m.type === 'pick') await this.pick();
    else if (m.type === 'drop-uris') this.addSources(m.uris.filter((u) => String(u).startsWith('file:')).map((u) => ({ path: fileURLToPath(u) })));
    else if (m.type === 'drop') this.addSources(m.files.map((f) => ({ name: String(f.name), data: Buffer.from(String(f.data), 'base64') })));
    else if (m.type === 'detach') this.detach(m.id);
    else if (m.type === 'set') await this.set(m.key, m.value);
    else if (m.type === 'preset') await this.applyPreset(m.id);
    else if (m.type === 'compose') await vscode.commands.executeCommand('aiguilleur.composeOrder');
    else if (m.type === 'copy') await vscode.env.clipboard.writeText(String(m.text));
  }

  attach() {
    const ed = vscode.window.activeTextEditor || vscode.window.visibleTextEditors[0];
    const error = (text) => this.post({ type: 'error', text });
    if (!ed) return error('Aucun fichier ouvert.');
    const sel = !ed.selection.isEmpty;
    const code = ed.document.getText(sel ? ed.selection : undefined);
    if (code.length > F.LIMITS.textChars) return error('Trop long (50 000 caractères au plus). Sélectionne un extrait.');
    this.addPiece(() => ({ id: F.newId(), kind: 'text', name: path.basename(ed.document.fileName) + (sel ? ' (sélection)' : ''), lang: ed.document.languageId, code }));
  }

  async ask({ text, forced }) {
    if (!String(text).trim()) return;
    const question = { text, forced, files: this.pending };
    this.pending = [];
    this.postPending();
    // Une réponse est en cours : la question attend son tour, avec ses pièces et l'IA choisie.
    if (this.abort) { this.queue.push({ id: ++this.queueId, ...question }); return this.postQueue(); }
    await this.run(this.enter(question));
  }
  // La question entre dans la conversation et s'affiche.
  enter({ text, files, forced }) {
    const item = { role: 'user', text, files };
    this.items.push(item);
    this.post({ type: 'user', item });
    return { forced };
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
    this.post({ type: 'load', items: this.items });
    await this.run({ minTier: last.tier });
  }

  async resume(forced) {
    if (this.abort || !this.items[this.items.length - 1]?.interrupted) return;
    this.items.push({ role: 'user', text: RESUME, handoff: true });
    this.post({ type: 'load', items: this.items });
    await this.run({ forced });
  }

  // La promesse est gardée : on attend la fin de la réponse avant de changer de conversation.
  run(options) { return (this.running = this.execute(options)); }
  async execute({ forced, minTier }) {
    const c = cfg();
    const abort = (this.abort = new AbortController());
    abort.signal.addEventListener('abort', () => this.denyAll(), { once: true });
    this.post({ type: 'busy', busy: true });
    const user = this.items[this.items.length - 1];
    const prev = this.items.slice(0, -1).reverse().find((i) => i.role === 'assistant');
    // La dernière vraie question : ni « oui », ni « Continuer ».
    const prevUser = this.items.slice(0, -1).reverse().find((i) => i.role === 'user' && !i.handoff && !isReply(i.text));
    const stopped = user.handoff ? this.items[this.items.length - 2] : undefined;
    const messages = this.items.map((i, n) => {
      const files = F.piecesOf(i);
      const content = [i.handoff ? handoff(NAMES[this.items[n - 1].provider]) : i.text, ...files.map(F.describePiece),
        ...(i.cancelled ? ['[Réponse à ce message arrêtée par l’utilisateur avant la fin.]'] : []),
        ...(i.changed?.length ? [`[Fichiers modifiés par l'agent : ${i.changed.join(', ')}]`] : []),
        ...(i.actions?.length ? [`[Actions de l'agent :\n${i.actions.join('\n')}]`] : []),
        ...(i.subs?.length ? [`[Missions confiées à des sous-agents :\n${i.subs.map((s) => `${s.objectif.slice(0, 200)} : ${STATES[s.state]}`).join('\n')}]`] : [])].join('\n\n');
      return { role: i.role, content, media: F.mediaOf(files) };
    });
    const texts = F.piecesOf(user).filter((f) => f.kind === 'text');
    const chars = texts.reduce((n, f) => n + f.code.length, 0);
    const attached = chars ? { lang: texts[0].lang, code: { length: chars } } : undefined;
    try {
      await this.prepare();
      const status = this.quota.status(c);
      const decide = stopped ? undefined : this.decider(c, status, abort.signal,
        { text: user.text, attached, previousQuestion: prevUser?.text, previousTier: prev?.tier,
          // Un message court s'appuie souvent sur ce qui précède ; un long se suffit.
          previousAnswer: user.text.length < 200 ? prev?.text : undefined });
      // Les sous-agents de cette question, et ce qu'ils ont modifié.
      const turn = (this.turn = { subs: [], changed: new Set(), acted: false });
      const asked = D.ASKED.test(user.text);
      let tier;
      if (F.piecesOf(user).some((f) => f.kind === 'other') && (!projectRoot() || !c.enabled.claude)) {
        throw new Error('Ce type de fichier (ou un texte de plus de 50 000 caractères) demande l’agent : ouvre un dossier approuvé, avec Claude Code activé.');
      }
      const r = await answer({ decide,
        messages, text: user.text, attachedChars: chars, previousTier: prev?.tier,
        resume: stopped && { tier: stopped.tier, exclude: stopped.provider },
        direct: asked && c.delegation && !!projectRoot(),
        forced: forced || undefined, minTier, status, reserve: c.reserve, order: c.order, enabled: c.enabled,
        emit: (e) => { if (e.type === 'start') tier = e.tier; this.post(e); },
        onLimit: (p, at, fam) => this.quota.block(p, at ? at * 1000 : undefined, fam),
        ask: (step, msgs, onText) => this.orchestrate(step, msgs, onText, c, abort.signal, { turn, give: tier === 'difficile' || asked }),
      });
      this.settle(turn);
      const item = { role: 'assistant', text: r.text, tier: r.tier, provider: r.provider, model: r.model, reasons: r.reasons, notes: r.notes, fallback: r.fallback, agent: r.agent, acted: r.acted, changed: r.changed, context: r.context, dropped: r.dropped, ...(turn.subs.length ? { subs: turn.subs } : {}) };
      this.items.push(item);
      this.post({ type: 'done', item });
    } catch (e) {
      this.settle(this.turn);
      const halted = abort.signal.aborted; // « Arrêter », et non une panne
      // Après une panne, la file ne part pas à l'aveugle : elle revient dans le champ de saisie.
      const back = halted ? [] : this.queue.splice(0);
      if (e.acted) {
        // L'agent a déjà agi : la question reste, avec ce qui a changé.
        const why = e.kind === 'cancel' ? 'arrêt demandé' : e.kind === 'limit' ? 'limite atteinte' : e.message;
        if (e.kind === 'limit') this.quota.block(e.provider, e.resetsAt ? e.resetsAt * 1000 : undefined, e.family);
        this.items.push({ role: 'assistant', text: `${e.text ? `${e.text}\n\n` : ''}**Interrompu :** ${why}. Vérifie ce qui a été fait avant de continuer.`,
          tier: e.tier, provider: e.provider, reasons: e.reasons, agent: true, acted: true, interrupted: true, changed: e.changed, actions: e.actions, ...(this.turn?.subs.length ? { subs: this.turn.subs } : {}) });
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
      this.post({ type: 'busy', busy: false });
      this.save();
      this.sendQuota();
      this.refresh();
    }
    // Le message suivant de la file part ici : la promesse gardée le couvre aussi.
    const next = this.queue.shift();
    if (!next) return;
    this.postQueue();
    await this.execute(this.enter(next));
  }

  // La carte d'un sous-agent interne au programme qui répond.
  internal(sub, provider) {
    if (!this.turn) return;
    let card = this.turn.subs.find((s) => s.id === sub.id);
    if (!card) this.turn.subs.push((card = { interne: true, provider }));
    Object.assign(card, sub);
    this.post({ type: 'sub', sub: card });
  }
  // La réponse est finie : plus rien ne tourne.
  settle(turn) { for (const s of turn?.subs || []) if (s.state === 'running' || s.state === 'waiting') Object.assign(s, { state: s.background ? 'launched' : 'stopped', action: undefined }); }

  // Qui juge la difficulté, pour une question comme pour une mission.
  decider(c, status, signal, question) {
    // Le modèle de décision tourne sur Ollama : désactiver Ollama le coupe aussi.
    if (c.decisionMode !== 'modele' || !c.enabled.ollama || status.ollama.blocked) return undefined;
    return async () => {
      const d = await P.decideTier({ ...question, model: c.decisionModel, key: await this.ctx.secrets.get(KEY), signal });
      this.quota.addOllama(c.decisionModel, d.usage, c.resetDay);
      return d;
    };
  }

  // L'agent principal, avec l'outil « deleguer » s'il y a droit. Ollama ne dirige pas : ses petits modèles exécutent.
  async orchestrate(step, messages, onText, c, signal, { turn, give }) {
    if (!give || !c.delegation || !projectRoot() || step.provider === 'ollama') return this.call(step, messages, onText, c, signal);
    let hold;
    const delegation = await D.startDelegation({ node: A.command(), signal, handle: (mission, stop) => this.delegate(mission, c, stop, turn, hold) });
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
    const card = { id: ++this.subId, state: 'running', objectif: mission.objectif, fichiers: mission.fichiers, limites: mission.limites, attendu: mission.reponse_attendue };
    const update = (patch) => { Object.assign(card, patch); this.post({ type: 'sub', sub: card }); };
    const keep = ({ acted, changed }) => { turn.acted = turn.acted || !!acted; for (const f of changed || []) turn.changed.add(f); };
    turn.subs.push(card);
    update({});
    hold?.pause();
    try {
      const status = this.quota.status(c);
      const r = await answer({
        decide: this.decider(c, status, signal, { text: mission.objectif }),
        messages: [{ role: 'user', content: D.prompt(mission) }], text: mission.objectif,
        status, reserve: c.reserve, order: c.order, enabled: c.enabled,
        emit: (e) => { if (e.type === 'start') update({ provider: e.provider, model: e.model, tier: e.tier, action: undefined }); },
        onLimit: (p, at, fam) => this.quota.block(p, at ? at * 1000 : undefined, fam),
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
        provider: r.provider, model: r.model, action: undefined, changed: r.changed, result: r.text.slice(0, 4000) });
      const who = `${NAMES[r.provider]}${r.model ? ` (${r.model})` : ''}`;
      return { isError: !!r.halted, text: `Sous-agent : ${who}.${r.halted ? ' Mission non terminée : une action a été refusée.' : ''}\n\n${r.text}\n\nFichiers modifiés, relevés par Aiguilleur : ${r.changed?.join(', ') || 'aucun'}.` };
    } catch (e) {
      keep(e);
      const why = e.kind === 'cancel' ? 'arrêt demandé' : e.message;
      update({ state: signal.aborted ? 'stopped' : 'failed', action: undefined, error: why, changed: e.changed });
      return { isError: true, text: `Le sous-agent a échoué : ${why}.${e.changed?.length ? ` Il avait déjà modifié : ${e.changed.join(', ')}. Vérifie avant de refaire.` : ''}` };
    } finally { hold?.resume(); }
  }

  async call(step, messages, onText, c, signal, { delegation, hold, sub, update } = {}) {
    const base = { messages, onText, signal, cwd: this.cwd, timeoutMs: c.timeoutMs,
      // Le menu du panneau l'emporte ; sur « auto », c'est le niveau écrit dans l'ordre des modèles.
      effort: c.effort || step.effort };
    let r;
    // Dans un dossier approuvé, chaque IA agit ; sinon, elle ne fait que répondre.
    const root = projectRoot();
    // Les agents Claude et Ollama passent par le SDK d'Anthropic, téléchargé à la première demande.
    if (root && (step.provider === 'claude' || step.provider === 'ollama')) await SDK.ensure(vscode, signal);
    // Un sous-agent écrit dans sa carte, pas dans la réponse, et a ses propres dossiers de réglages.
    const home = (name) => path.join(this.store, sub ? `${name}-sous-agent` : name);
    const agent = { root, level: c.level, delegation, hold,
      onSubagent: sub ? undefined : (s) => this.internal(s, step.provider),
      onTool: sub ? (tool) => { if (!tool.hidden) update({ action: tool.title }); } : (tool) => this.post({ type: 'tool', ...tool }),
      onNote: sub ? (note) => update({ note }) : (text) => this.post({ type: 'agent-note', text }),
      onContext: sub ? () => {} : (context) => this.post({ type: 'context', context }),
      onPermission: sub ? async (call) => {
        update({ state: 'waiting' });
        try { return await this.askUser(call, root, step.provider, sub.id); } finally { update({ state: 'running' }); }
      } : (call) => this.askUser(call, root, step.provider) };
    if (step.provider === 'claude') {
      let overage = false;
      const onQuota = (i) => {
        this.quota.fromClaude(i);
        if (i.isUsingOverage && !overage) { overage = true; vscode.window.showWarningMessage('Aiguilleur : Claude puise dans ton usage supplémentaire payant. Le mode Auto l’évite jusqu’à la remise à zéro.'); }
      };
      const claude = { ...base, cmd: c.claudePath, model: step.model || c.claudeModel, onQuota, media: F.loadMedia(messages.flatMap((m) => m.media || [])) };
      // Les fichiers que l'agent doit ouvrir lui-même : leur copie est lisible sans demande.
      const extraDirs = this.items.flatMap(F.piecesOf).filter((f) => f.kind === 'other' && f.path.startsWith(this.pieces + path.sep)).map((f) => path.dirname(f.path));
      r = root ? await A.askClaudeAgent({ ...claude, ...agent, extraDirs }) : await P.askClaude(claude);
      if (overage) return r;
    } else if (step.provider === 'antigravity') {
      const chosen = step.model || c.agyModel;
      const agy = { ...base, cmd: c.agyPath, model: excluded('antigravity', chosen) ? '' : chosen };
      r = root ? await A.askAntigravityAgent({ ...agy, ...agent, home: home('antigravity') }) : await P.askAntigravity(agy);
    } else if (step.provider === 'codex') {
      const codex = { ...base, cmd: c.codexPath, model: step.model, home: home('codex') };
      r = await A.askCodexAgent(root ? { ...codex, ...agent }
        : { ...codex, root: this.cwd, level: 'chat', system: P.SYSTEM, onPermission: async () => false });
    } else {
      const ollama = { ...base, model: step.model || (step.size === 'small' ? c.small : c.large), key: await this.ctx.secrets.get(KEY) };
      r = root ? await A.askOllamaAgent({ ...ollama, ...agent, cmd: c.claudePath, configDir: home('ollama') }) : await P.askOllama(ollama);
      if (r.usage) this.quota.addOllama(r.model, r.usage, c.resetDay);
      // La taille annoncée par le programme de Claude ne vaut pas pour ces modèles.
      if (r.context) r.context.size = await P.ollamaContextSize(r.model);
    }
    this.quota.unblock(step.provider, step.model);
    return r;
  }

  async refresh() {
    const c = cfg();
    if (c.enabled.antigravity) {
      try { await this.prepare(); this.quota.fromAntigravity(await P.antigravityUsage(c.agyPath, this.cwd), c.agyModel); } catch { /* agy absent ou trop ancien */ }
    }
    if (c.enabled.codex) {
      try { await this.prepare(); this.quota.fromCodex(await A.codexUsage({ cmd: c.codexPath, root: this.cwd, home: path.join(this.store, 'codex-quota') })); } catch { /* codex absent, trop ancien ou non connecté */ }
    }
    this.sendQuota();
  }
  sendQuota() {
    const c = cfg();
    this.post({ type: 'quota', status: this.quota.status(c), services: USABLE.filter((p) => c.enabled[p]), agent: agentState(c), settings: { effort: c.effort || 'auto', level: c.level, cost: c.cost } });
  }
  show(id, items) {
    this.id = id; this.items = items;
    this.ctx.workspaceState.update('conversation', id);
    this.post({ type: 'load', items });
  }
  async newChat() {
    const dropped = this.queue.splice(0); // avant l'arrêt, qui les ferait partir
    this.postQueue();
    this.abort?.abort(); this.denyAll();
    // La réponse arrêtée s'enregistre dans son ancienne conversation, pas dans la nouvelle.
    await this.running?.catch(() => {});
    F.discard([...this.pending, ...dropped.flatMap((q) => q.files)], this.pieces);
    this.pending = [];
    this.show(newId(), []);
    this.postPending();
  }
  // Reprendre ne coûte rien : l'historique repart avec la prochaine question, quelle que soit l'IA.
  open(id) {
    if (this.abort) return;
    const found = this.history.read(id);
    if (!found) return this.post({ type: 'error', text: 'Cette conversation est illisible.' });
    this.show(id, found.items);
    vscode.commands.executeCommand('aiguilleur.chat.focus');
  }
  forget(id) {
    if (this.abort) return;
    const items = id === this.id ? this.items : this.history.read(id)?.items || [];
    F.discard(items.flatMap(F.piecesOf), this.pieces);
    this.history.remove(id);
    if (id === this.id) this.show(newId(), []);
  }
  openHistory() {
    if (this.abort) return vscode.window.showInformationMessage('Aiguilleur : attends la fin de la réponse, ou arrête-la, avant de changer de conversation.');
    return pickConversation({ vscode, history: this.history, current: () => this.id,
      open: (id) => this.open(id), remove: (id) => this.forget(id) });
  }
}

async function activate(ctx) {
  const chat = new Chat(ctx);
  const compose = new ComposeEditor({
    vscode, ctx, P,
    getConfig: cfg,
    getStatus: (c) => chat.quota.status(c),
    getKey: () => ctx.secrets.get(KEY),
    getCwd: async () => { await chat.prepare(); return chat.cwd; },
    getCodexModels: (c, cwd) => A.listCodexModels({ cmd: c.codexPath, root: cwd, home: path.join(chat.store, 'codex') }),
    onSaved: () => chat.sendQuota(),
  });
  chat.onPresetApplied = () => compose.sync();
  const reg = (id, fn) => ctx.subscriptions.push(vscode.commands.registerCommand(id, fn));
  ctx.subscriptions.push(vscode.window.registerWebviewViewProvider('aiguilleur.chat', chat, { webviewOptions: { retainContextWhenHidden: true } }));
  ctx.subscriptions.push({ dispose: () => { chat.queue = []; chat.abort?.abort(); compose.panel?.dispose?.(); } });
  ctx.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
    if (!chat.applying && !compose.saving && e.affectsConfiguration('aiguilleur')) { chat.refresh(); compose.sync(); }
  }));
  for (const event of ['onDidChangeWorkspaceFolders', 'onDidGrantWorkspaceTrust']) {
    const listener = vscode.workspace[event]?.(() => chat.sendQuota());
    if (listener) ctx.subscriptions.push(listener);
  }
  reg('aiguilleur.composeOrder', () => compose.open());
  reg('aiguilleur.newChat', () => chat.newChat());
  reg('aiguilleur.history', () => chat.openHistory());
  // Clic droit dans l'explorateur : VSCodium passe le fichier cliqué, puis toute la sélection.
  reg('aiguilleur.attachFile', async (uri, selected) => {
    const uris = selected?.length ? selected : uri ? [uri] : [vscode.window.activeTextEditor?.document.uri];
    await vscode.commands.executeCommand('aiguilleur.chat.focus');
    chat.addSources(uris.filter((u) => u?.scheme === 'file').map((u) => ({ path: u.fsPath })));
  });
  reg('aiguilleur.refresh', () => chat.refresh());
  reg('aiguilleur.setKey', async () => {
    const k = await vscode.window.showInputBox({ title: 'Clé Ollama', prompt: 'À créer sur ollama.com/settings/keys. Elle reste dans le stockage sécurisé de l’éditeur.', password: true, ignoreFocusOut: true });
    if (k?.trim()) { await ctx.secrets.store(KEY, k.trim()); chat.quota.unblock('ollama'); vscode.window.showInformationMessage('Clé Ollama enregistrée.'); }
  });
  reg('aiguilleur.clearKey', async () => { await ctx.secrets.delete(KEY); vscode.window.showInformationMessage('Clé Ollama supprimée.'); });
  reg('aiguilleur.pickModels', async () => {
    try {
      const models = await P.listOllamaModels(await ctx.secrets.get(KEY));
      const conf = vscode.workspace.getConfiguration('aiguilleur');
      for (const [k, title] of [['ollama.smallModel', 'Modèle pour les tâches simples'], ['ollama.largeModel', 'Modèle pour les tâches plus lourdes']]) {
        const m = await vscode.window.showQuickPick(models, { title, placeHolder: `Actuel : ${conf.get(k)}` });
        if (!m) return;
        await conf.update(k, m, vscode.ConfigurationTarget.Global);
      }
    } catch (e) { vscode.window.showErrorMessage(`Liste des modèles indisponible : ${e.message}`); }
  });
}
module.exports = { activate, deactivate() {} };
