'use strict';
const vscode = require('vscode');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { fileURLToPath } = require('url');
const F = require('./pieces');
const P = require('./providers');
const A = require('./agent');
const { Quota } = require('./quota');
const { USABLE, TIERS, ORDER } = require('./router');
const { ComposeEditor, PRESETS, presetOrder, profileOrder, sanitizeOrder, sanitizeProfiles, sameEffectiveOrder } = require('./compose');
const { History, pickConversation, newId } = require('./history');
const { Conversation } = require('./conversation');
const { Slots } = require('./slots');
const SDK = require('./sdk');
const Setup = require('./setup');
const { Dictation } = require('./dictation');
const J = require('./decision');
const { KEY, PANEL, cfg, folder } = require('./config');

// Ce que le chat affiche : l'agent est-il actif, et sinon pourquoi.
function agentState(c) {
  const dir = folder();
  if (!Object.values(c.enabled).some(Boolean)) return { state: 'disabled' };
  if (!dir) return { state: 'nofolder' };
  return { state: vscode.workspace.isTrusted === false ? 'untrusted' : 'active', folder: path.basename(dir) };
}

// Le panneau : une conversation affichée, d'autres qui peuvent travailler derrière, et ce qu'elles partagent.
class Chat {
  constructor(ctx) {
    this.ctx = ctx;
    this.quota = new Quota(ctx.globalState);
    this.store = ctx.globalStorageUri.fsPath;
    this.cwd = path.join(this.store, 'vide');
    this.components = path.join(this.store, 'composants');
    this.askId = 0;
    this.dictation = new Dictation({ vscode, store: path.join(this.store, 'dictee'), post: (m) => this.post(m), settings: () => cfg().dictation });
    const data = (ctx.storageUri || ctx.globalStorageUri).fsPath;
    this.pieces = path.join(data, 'pieces');
    this.history = new History(path.join(data, 'conversations'));
    this.slots = new Slots();
    this.conversations = new Map(); // celles en mémoire : l'affichée, et celles qui ont quelque chose en cours
    this.unread = new Set(); // finies sans avoir été vues
    this.restore();
  }
  // La conversation ouverte la dernière fois. Jusqu'à la 0.7.2, la seule gardée était dans l'état de l'éditeur.
  restore() {
    const id = this.ctx.workspaceState.get('conversation');
    const found = id && this.history.read(id);
    const old = found ? undefined : this.ctx.workspaceState.get('chat');
    this.current = new Conversation(this, found ? id : newId(), found?.items || old || [], found);
    this.conversations.set(this.current.id, this.current);
    this.ctx.workspaceState.update('conversation', this.current.id);
    if (old?.length && this.current.save()) this.ctx.workspaceState.update('chat', undefined);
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
<div id="quota" aria-label="Quotas"></div><main id="log" aria-live="polite" aria-label="Conversation" tabindex="0"></main>
<div id="queue" aria-label="Messages en attente" hidden></div>
<div id="busy" hidden><span class="rail" aria-hidden="true"><svg viewBox="0 0 34 14" width="34" height="14" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"><path d="M2 10h30M10 10c6 0 6-6 12-6h10"/></svg><i></i><i></i></span><span id="busy-text" role="status"></span><span id="busy-time"></span></div>
<div id="long" hidden><code></code><span></span></div>
<div id="dictation" hidden><span role="status"></span><time aria-hidden="true"></time></div>
<form id="form"><div id="chips" hidden></div><textarea id="input" rows="3" placeholder="Pose ta question… (Maj + glisser un fichier)" aria-label="Question"></textarea>
<div class="bar"><select id="who" aria-label="Service" title="IA qui répond"><option value="">Auto</option><option value="ollama">Ollama Cloud</option><option value="antigravity">Antigravity</option><option value="codex">Codex</option><option value="claude">Claude Code</option></select>
<select id="model" aria-label="Modèle" title="Modèle de cette IA. « Modèle auto » suit l’ordre des modèles." hidden></select>
<button type="button" id="order" class="ghost icon" title="Composer l’ordre des modèles" aria-label="Composer l’ordre des modèles"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 4h11M2.5 8h7M2.5 12h4.5"/><path d="M12.5 7.5v5M10.7 10.7 12.5 12.5l1.8-1.8"/></svg></button>
<select id="cost" aria-label="Coût" title="Profil de coût : charge l’ordre des modèles mémorisé pour Éco, Équilibré ou Max. Chaque profil se modifie dans « Composer l’ordre des modèles »."><option value="econome">Éco</option><option value="equilibre">Équilibré</option><option value="qualite">Max</option></select>
<select id="effort" aria-label="Réflexion" title="Niveau de réflexion, à partir de la prochaine question. « Auto » suit l’ordre des modèles."><option value="auto">Réfl. auto</option><option value="low">Réfl. légère</option><option value="medium">Réfl. moyenne</option><option value="high">Réfl. forte</option><option value="xhigh">Réfl. très forte</option><option value="max">Réfl. maximale</option></select>
<select id="level" aria-label="Permissions" title="Permissions : ce que l’agent fait sans demander"><option value="equilibre">Équilibré</option><option value="prudent">Prudent</option><option value="libre">Libre (filtré)</option></select>
<button type="button" id="pick" class="ghost icon" title="Joindre un fichier de l’ordinateur" aria-label="Joindre un fichier"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><path d="M12.5 7.5 8 12a3 3 0 0 1-4.2-4.2l5-5a2 2 0 0 1 2.8 2.8l-5 5a1 1 0 0 1-1.4-1.4L9.5 5"/></svg></button>
<button type="button" id="attach" class="ghost icon" title="Joindre la sélection, ou le fichier ouvert" aria-label="Joindre le code">&lt;/&gt;</button>
<button type="button" id="mic" class="ghost icon" title="Dicter" aria-label="Dicter" hidden><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="1.8" width="4" height="7.4" rx="2"/><path d="M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2.2"/></svg></button>
<button id="send" type="submit" class="icon" title="Envoyer" aria-label="Envoyer">↑</button></div>
<div id="foot"><div id="agent" aria-live="polite"></div><button type="button" id="context" disabled></button></div></form>
<script nonce="${nonce}" src="${uri('markdown.js')}"></script><script nonce="${nonce}" src="${uri('chat.js')}"></script></body></html>`;
    view.webview.onDidReceiveMessage((m) => this.onMessage(m).catch((e) => this.post({ type: 'error', text: e.message })));
    view.onDidDispose(() => { this.view = undefined; this.dictation.cancel(); for (const conv of this.conversations.values()) conv.denyAll(); });
    view.onDidChangeVisibility(() => { if (view.visible) this.look(); else this.dictation.stop(); this.badge(); });
    this.badge();
  }

  async onMessage(m) {
    // Un message peut arriver juste après un changement de conversation : il dit d'où il vient.
    const conv = this.conversations.get(m.conv) || this.current;
    if (m.type === 'ready') { this.current.show(); this.look(); this.badge(); this.dictation.show(); this.sendQuota(); this.refresh(); }
    else if (m.type === 'permission-answer') conv.reply(m.id, m.ok, m.always);
    else if (m.type === 'trust') await vscode.commands.executeCommand('workbench.trust.manage');
    else if (m.type === 'ask') await conv.ask(m);
    else if (m.type === 'retry') await conv.retry();
    else if (m.type === 'continue') await conv.resume(m.forced, m.model);
    else if (m.type === 'stop') conv.abort?.abort();
    else if (m.type === 'end-session') await conv.endSession();
    else if (m.type === 'unqueue') conv.unqueue(m.id);
    else if (m.type === 'attach') conv.attach();
    else if (m.type === 'pick') await conv.pick();
    else if (m.type === 'dictate') await this.dictation.toggle();
    else if (m.type === 'dictate-cancel') this.dictation.cancel();
    else if (m.type === 'drop-uris') conv.addSources(m.uris.filter((u) => String(u).startsWith('file:')).map((u) => ({ path: fileURLToPath(u) })));
    else if (m.type === 'drop') conv.addSources(m.files.map((f) => ({ name: String(f.name), data: Buffer.from(String(f.data), 'base64') })));
    else if (m.type === 'detach') conv.detach(m.id);
    else if (m.type === 'set') await this.set(m.key, m.value);
    else if (m.type === 'preset') await this.applyPreset(m.id);
    else if (m.type === 'models') this.post({ type: 'models', provider: m.provider, models: await this.listModels(m.provider).catch(() => []) });
    else if (m.type === 'compose') await vscode.commands.executeCommand('aiguilleur.composeOrder');
    else if (m.type === 'setup') await vscode.commands.executeCommand('aiguilleur.configure');
    else if (m.type === 'copy') await vscode.env.clipboard.writeText(String(m.text));
  }

  // Deux réponses peuvent finir ensemble : une seule lecture à la fois, refaite si on la redemande.
  refresh() {
    this.stale = true;
    this.refreshing = this.refreshing || (async () => {
      try { while (this.stale) { this.stale = false; await this.readQuotas(); } } finally { this.refreshing = undefined; }
    })();
    return this.refreshing;
  }
  async readQuotas() {
    const c = cfg();
    if (c.enabled.ollama) {
      try { this.quota.fromOllama(await P.ollamaBalance(await this.ctx.secrets.get(KEY))); } catch { /* sans clé ou injoignable : la dernière lecture reste */ }
    }
    if (c.enabled.antigravity) {
      try { await this.prepare(); this.quota.fromAntigravity(await P.antigravityUsage(c.agyPath, this.cwd)); } catch { /* agy absent ou trop ancien */ }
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
  show(conv, { carry } = {}) {
    const left = this.current;
    if (left !== conv && left.blank) {
      // On quitte une conversation vide : la question commencée et ses pièces suivent.
      carry = true;
      conv.pending.push(...left.pending.splice(0));
    }
    this.current = conv;
    this.conversations.set(conv.id, conv);
    if (left !== conv && !left.held) this.release(left);
    this.ctx.workspaceState.update('conversation', conv.id);
    conv.show({ carry });
    this.look();
    this.badge();
  }
  // Une réponse en cours continue derrière.
  newChat() { this.show(this.current.blank ? this.current : new Conversation(this, newId(), [])); }
  // Reprendre ne coûte rien : l'historique repart avec la prochaine question, quelle que soit l'IA.
  open(id) {
    let conv = this.conversations.get(id);
    if (!conv) {
      const found = this.history.read(id);
      if (!found) return this.post({ type: 'error', text: 'Cette conversation est illisible.' });
      conv = new Conversation(this, id, found.items, found);
    }
    this.show(conv);
    vscode.commands.executeCommand('aiguilleur.chat.focus');
  }
  // Plus rien à garder en mémoire. Sans message, elle n'est pas sur le disque : ses sessions partent aussi.
  release(conv) {
    this.conversations.delete(conv.id);
    if (!conv.items.length) this.erase(conv.id, conv.opened);
  }
  // Où Antigravity et Ollama rangent les sessions d'une conversation.
  sessionsDir(id) { return path.join(this.store, 'sessions', id); }
  // Efface les sessions des IA, en arrière-plan.
  async erase(id, opened = []) {
    const c = cfg(), left = [];
    try { fs.rmSync(this.sessionsDir(id), { recursive: true, force: true }); } catch { left.push('Antigravity ou Ollama'); }
    const groups = new Map();
    for (const s of opened) {
      const key = JSON.stringify([s.provider, s.root, !!s.sub]);
      groups.set(key, [...(groups.get(key) || []), s]);
    }
    for (const list of groups.values()) {
      const { provider, root, sub } = list[0], ids = list.map((s) => s.id);
      try {
        if (provider === 'claude' && !SDK.ready(this.components)) throw new Error('composant Claude absent');
        const cwd = fs.existsSync(root) ? root : this.store;
        const kept = await A.eraseSessions({ provider, ids, root: cwd, cmd: provider === 'codex' ? c.codexPath : c.claudePath, home: path.join(this.store, `codex${sub ? '-sous-agent' : ''}`) });
        if (kept.length) throw new Error('refusé');
      } catch { left.push(provider === 'codex' ? 'Codex' : 'Claude Code'); }
    }
    if (left.length) vscode.window.showWarningMessage(`Aiguilleur : conversation supprimée, mais des sessions sont restées chez ${[...new Set(left)].join(' et ')}.`);
  }
  forget(id) {
    const conv = this.conversations.get(id);
    if (conv?.busy) return vscode.window.showInformationMessage('Aiguilleur : une réponse est en cours dans cette conversation. Ouvre-la et arrête-la avant de la supprimer.');
    const saved = conv || this.history.read(id);
    const items = saved?.items || [];
    F.discard([...items.flatMap(F.piecesOf), ...(conv?.pending || [])], this.pieces);
    this.history.remove(id);
    this.erase(id, saved?.opened);
    this.unread.delete(id);
    if (conv) Object.assign(conv, { items: [], pending: [], missed: [], opened: [], sessions: {} });
    if (conv === this.current) this.show(new Conversation(this, newId(), []));
    else this.conversations.delete(id);
    this.badge();
  }
  // Celles du disque, plus celles qui n'y sont pas encore. En cours d'abord, puis non lues.
  list() {
    const all = new Map(this.history.list().map((c) => [c.id, c]));
    const now = new Date().toISOString();
    for (const conv of this.conversations.values()) {
      if (!conv.busy && !conv.missed.length) continue;
      const saved = all.get(conv.id);
      all.set(conv.id, { id: conv.id, title: conv.title, date: conv.busy || !saved ? now : saved.date, busy: conv.busy, working: conv.working });
    }
    for (const c of all.values()) if (this.unread.has(c.id) && !c.working) c.unread = true;
    const rank = (c) => (c.working ? 2 : c.unread ? 1 : 0);
    return [...all.values()].sort((a, b) => rank(b) - rank(a) || String(b.date).localeCompare(String(a.date)));
  }
  openHistory() {
    return pickConversation({ vscode, list: () => this.list(), current: () => this.current.id,
      open: (id) => this.open(id), remove: (id) => this.forget(id) });
  }

  seen(conv) { return this.current === conv && !!this.view && this.view.visible !== false; }
  look() { if (this.seen(this.current)) { this.unread.delete(this.current.id); this.current.notified = false; } }
  // Sur l'icône : combien de conversations attendent un accord ou ont une réponse non lue.
  badge() {
    if (!this.view) return;
    const ids = new Set(this.unread);
    for (const conv of this.conversations.values()) if (conv.asks.size && !this.seen(conv)) ids.add(conv.id);
    const n = ids.size;
    this.view.badge = n ? { value: n, tooltip: `${n} conversation${n > 1 ? 's' : ''} à regarder` } : undefined;
  }
  finished(conv) {
    if (!this.seen(conv)) this.unread.add(conv.id);
    if (conv !== this.current && !conv.held) this.release(conv);
    this.badge();
  }
  // Appelé quand une demande d'accord arrive ou se ferme : une seule notification tant qu'on n'est pas allé voir.
  attention(conv) {
    this.badge();
    if (!conv.asks.size) { conv.notified = false; return; }
    if (this.seen(conv) || conv.notified) return;
    conv.notified = true;
    const go = 'Ouvrir';
    vscode.window.showInformationMessage(`Aiguilleur : « ${conv.title} » attend ton accord.`, go).then((choice) => { if (choice === go) this.open(conv.id); });
  }
  // Une conversation vient de modifier ces fichiers : une autre, encore en cours, l'a-t-elle fait aussi ?
  touch(conv, files) {
    for (const file of files) {
      conv.touched.add(file);
      for (const other of this.conversations.values()) {
        if (other === conv || !other.touched.has(file)) continue;
        const first = conv.warn(file, other);
        if (other.warn(file, conv) || first) {
          vscode.window.showWarningMessage(`Aiguilleur : « ${conv.title} » et « ${other.title} », toutes deux en cours, ont modifié « ${path.basename(file)} ». Vérifie que rien n’a été écrasé.`);
        }
      }
    }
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
  chat.listModels = (provider) => compose.modelsOf(provider);
  const reg = (id, fn) => ctx.subscriptions.push(vscode.commands.registerCommand(id, fn));
  ctx.subscriptions.push(vscode.window.registerWebviewViewProvider('aiguilleur.chat', chat, { webviewOptions: { retainContextWhenHidden: true } }));
  ctx.subscriptions.push(chat.dictation);
  ctx.subscriptions.push({ dispose: () => { for (const conv of chat.conversations.values()) { conv.queue = []; conv.abort?.abort(); } compose.panel?.dispose?.(); } });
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
    chat.current.addSources(uris.filter((u) => u?.scheme === 'file').map((u) => ({ path: u.fsPath })));
  });
  reg('aiguilleur.refresh', () => chat.refresh());
  // Canal de sortie « Aiguilleur », créé au premier bilan seulement.
  let channel;
  const out = () => (channel ||= vscode.window.createOutputChannel('Aiguilleur'));
  ctx.subscriptions.push({ dispose: () => channel?.dispose() });
  // Bilan de connexion : sondes locales uniquement, aucun appel aux services.
  const checkSetup = async () => {
    const c = cfg();
    const folderPath = folder();
    const trusted = vscode.workspace.isTrusted !== false;
    const key = await ctx.secrets.get(KEY);
    const bilan = Setup.collect({ cfg: c, key, sdkReady: SDK.ready(chat.components), folderPath, trusted });
    out().clear();
    out().appendLine(Setup.render(bilan, new Date().toLocaleString('fr-FR')));
    const voir = 'Voir le détail';
    const cle = 'Enregistrer une clé Ollama';
    const choices = c.enabled.ollama && !key ? [voir, cle] : [voir];
    const summary = bilan.total ? `Aiguilleur : ${bilan.ready} IA sur ${bilan.total} prêtes.` : 'Aiguilleur : aucune IA activée.';
    const picked = await vscode.window.showInformationMessage(summary, ...choices);
    if (picked === voir) out().show();
    else if (picked === cle) await vscode.commands.executeCommand('aiguilleur.setKey');
  };
  reg('aiguilleur.checkSetup', checkSetup);
  // Assistant de départ : choisir ses IA, puis guider l'installation des manquantes.
  const configureAgents = async () => {
    const c = cfg();
    const key = await ctx.secrets.get(KEY);
    const list = Setup.probes(c, { key, sdkReady: SDK.ready(chat.components) });
    const picked = await vscode.window.showQuickPick(
      list.map((p) => ({ label: p.name, description: p.enabled ? 'activée' : 'désactivée',
        detail: p.ok ? 'déjà en place' : p.missingText, picked: p.enabled, id: p.id })),
      { canPickMany: true, title: 'Quelles IA veux-tu utiliser ?',
        placeHolder: 'Décoche celles que tu ne veux pas ; les autres seront installées ou connectées ensuite.' });
    if (!picked) return;
    const keep = new Set(picked.map((p) => p.id));
    const conf = vscode.workspace.getConfiguration('aiguilleur');
    for (const p of list) {
      const want = keep.has(p.id);
      if (p.enabled !== want) await conf.update(`${p.id}.enabled`, want, vscode.ConfigurationTarget.Global);
    }
    for (const p of list) {
      if (!keep.has(p.id) || p.ok !== false) continue;
      if (p.id === 'ollama') {
        const open = 'Ouvrir ollama.com', save = 'Enregistrer une clé';
        const choice = await vscode.window.showInformationMessage('Ollama Cloud : crée une clé sur ollama.com/settings/keys.', open, save);
        if (choice === open) vscode.env.openExternal(vscode.Uri.parse(Setup.GUIDES.ollama.url));
        else if (choice === save) await vscode.commands.executeCommand('aiguilleur.setKey');
        continue;
      }
      const choice = await vscode.window.showInformationMessage(`${p.name} n’est pas prêt. ${p.missingText}`, 'Ouvrir le guide');
      if (choice === 'Ouvrir le guide') vscode.env.openExternal(vscode.Uri.parse(Setup.GUIDES[p.id].url));
    }
    await checkSetup();
  };
  reg('aiguilleur.configure', configureAgents);
  reg('aiguilleur.setKey', async () => {
    const k = await vscode.window.showInputBox({ title: 'Clé Ollama', prompt: 'À créer sur ollama.com/settings/keys. Elle reste dans le stockage sécurisé de l’éditeur.', password: true, ignoreFocusOut: true });
    if (k?.trim()) { await ctx.secrets.store(KEY, k.trim()); chat.quota.unblock('ollama'); chat.refresh(); vscode.window.showInformationMessage('Clé Ollama enregistrée.'); }
  });
  reg('aiguilleur.clearKey', async () => { await ctx.secrets.delete(KEY); vscode.window.showInformationMessage('Clé Ollama supprimée.'); });
  reg('aiguilleur.configureDecision', () => J.configure({ vscode, secrets: ctx.secrets }));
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
  // Premier lancement : une seule invitation, jamais deux fois.
  if (!ctx.globalState.get('aiguilleur.accueil')) {
    ctx.globalState.update('aiguilleur.accueil', true);
    const choisir = 'Configurer les IA';
    vscode.window.showInformationMessage('Aiguilleur est installé. Choisis les IA que tu veux utiliser ; l’assistant t’aide à les connecter.', choisir, 'Plus tard')
      .then((choice) => { if (choice === choisir) return vscode.commands.executeCommand('aiguilleur.configure'); });
  }
}
module.exports = { activate, deactivate() {} };
