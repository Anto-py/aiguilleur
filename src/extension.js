'use strict';
const vscode = require('vscode');
const crypto = require('crypto');
const path = require('path');
const P = require('./providers');
const A = require('./agent');
const { editedPaths, insideProject } = require('./policy');
const { Quota } = require('./quota');
const { answer } = require('./engine');
const { USABLE, TIERS, excluded } = require('./router');
const { composeOrder } = require('./compose');

const KEY = 'aiguilleur.ollamaKey';
const cfg = () => {
  const c = vscode.workspace.getConfiguration('aiguilleur');
  return {
    claudePath: c.get('claude.path'), claudeModel: c.get('claude.model'),
    agyPath: c.get('antigravity.path'), agyModel: c.get('antigravity.model'),
    small: c.get('ollama.smallModel'), large: c.get('ollama.largeModel'),
    budget: c.get('ollama.monthlyBudgetUsd'), resetDay: c.get('ollama.resetDay'), prices: c.get('ollama.prices') || {},
    decisionMode: c.get('decision.mode'), decisionModel: c.get('decision.model'),
    reserve: c.get('reservePercent') / 100, timeoutMs: c.get('timeoutSeconds') * 1000,
    level: c.get('agent.level') === 'prudent' ? 'prudent' : 'equilibre',
    enabled: Object.fromEntries(USABLE.map((p) => [p, c.get(`${p}.enabled`) !== false])),
    order: Object.fromEntries(TIERS.map((t) => [t, c.get(`order.${t}`)])),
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
  if (!c.enabled.claude) return { state: 'disabled' };
  if (!dir) return { state: 'nofolder' };
  return { state: vscode.workspace.isTrusted === false ? 'untrusted' : 'active', folder: path.basename(dir) };
}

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
    this.items = ctx.workspaceState.get('chat') || [];
    this.cwd = path.join(ctx.globalStorageUri.fsPath, 'vide');
    this.asks = new Map();
    this.askId = 0;
  }
  askUser(call, root) {
    const id = ++this.askId, payload = { type: 'permission', id, ...describe(call, root) };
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
<div id="quota" aria-label="Quotas"></div><div id="agent" aria-live="polite"></div><main id="log" aria-live="polite"></main>
<form id="form"><div id="chip" hidden></div><textarea id="input" rows="3" placeholder="Pose ta question…" aria-label="Question"></textarea>
<div class="bar"><select id="who" aria-label="Service"><option value="">Auto</option><option value="ollama">Ollama Cloud</option><option value="antigravity">Antigravity</option><option value="claude">Claude Code</option></select>
<button type="button" id="attach" class="ghost" title="Joindre la sélection, ou le fichier ouvert">Joindre le code</button><button id="send" type="submit">Envoyer</button></div></form>
<script nonce="${nonce}" src="${uri('chat.js')}"></script></body></html>`;
    view.webview.onDidReceiveMessage((m) => this.onMessage(m).catch((e) => this.post({ type: 'error', text: e.message })));
    view.onDidDispose(() => { this.view = undefined; this.denyAll(); });
  }

  async onMessage(m) {
    if (m.type === 'ready') {
      this.post({ type: 'load', items: this.items, busy: !!this.abort });
      for (const { payload } of this.asks.values()) this.post(payload);
      this.sendQuota(); this.refresh();
    }
    else if (m.type === 'permission-answer') this.reply(m.id, m.ok);
    else if (m.type === 'trust') await vscode.commands.executeCommand('workbench.trust.manage');
    else if (m.type === 'ask') await this.ask(m);
    else if (m.type === 'retry') await this.retry();
    else if (m.type === 'stop') this.abort?.abort();
    else if (m.type === 'attach') this.attach();
    else if (m.type === 'copy') await vscode.env.clipboard.writeText(String(m.text));
  }

  attach() {
    const ed = vscode.window.activeTextEditor || vscode.window.visibleTextEditors[0];
    if (!ed) return this.post({ type: 'attached', error: 'Aucun fichier ouvert.' });
    const sel = !ed.selection.isEmpty;
    const code = ed.document.getText(sel ? ed.selection : undefined);
    if (code.length > 50000) return this.post({ type: 'attached', error: 'Trop long (50 000 caractères au plus). Sélectionne un extrait.' });
    this.post({ type: 'attached', name: path.basename(ed.document.fileName) + (sel ? ' (sélection)' : ''), lang: ed.document.languageId, code });
  }

  async ask({ text, file, forced }) {
    if (this.abort || !String(text).trim()) return;
    this.items.push({ role: 'user', text, file });
    await this.run({ forced });
  }
  async retry() {
    const last = this.items[this.items.length - 1];
    // Relancer après des modifications les ferait une seconde fois.
    if (this.abort || last?.role !== 'assistant' || last.acted) return;
    this.items.pop();
    this.post({ type: 'load', items: this.items });
    await this.run({ minTier: last.tier });
  }

  async run({ forced, minTier }) {
    const c = cfg();
    const abort = (this.abort = new AbortController());
    abort.signal.addEventListener('abort', () => this.denyAll(), { once: true });
    this.post({ type: 'busy', busy: true });
    const user = this.items[this.items.length - 1];
    const prev = this.items.slice(0, -1).reverse().find((i) => i.role === 'assistant');
    const prevUser = this.items.slice(0, -1).reverse().find((i) => i.role === 'user');
    const messages = this.items.map((i) => ({ role: i.role, content: i.file ? `${i.text}\n\nFichier ${i.file.name} :\n\`\`\`${i.file.lang}\n${i.file.code}\n\`\`\``
      : i.changed?.length ? `${i.text}\n\n[Fichiers modifiés par l'agent : ${i.changed.join(', ')}]` : i.text }));
    try {
      await this.prepare();
      const status = this.quota.status(c);
      // Le modèle de décision tourne sur Ollama : désactiver Ollama le coupe aussi.
      const decide = c.decisionMode === 'modele' && c.enabled.ollama && !status.ollama.blocked ? async () => {
        const d = await P.decideTier({ text: user.text, attached: user.file, previousQuestion: prevUser?.text, previousTier: prev?.tier,
          model: c.decisionModel, key: await this.ctx.secrets.get(KEY), signal: abort.signal });
        this.quota.addOllama(c.decisionModel, d.usage, c.resetDay);
        return d;
      } : undefined;
      const r = await answer({ decide,
        messages, text: user.text, attachedChars: user.file?.code.length || 0, previousTier: prev?.tier,
        forced: forced || undefined, minTier, status, reserve: c.reserve, order: c.order, enabled: c.enabled,
        emit: (e) => this.post(e),
        onLimit: (p, at, fam) => this.quota.block(p, at ? at * 1000 : undefined, fam),
        ask: (step, msgs, onText) => this.call(step, msgs, onText, c, abort.signal),
      });
      const item = { role: 'assistant', text: r.text, tier: r.tier, provider: r.provider, model: r.model, reasons: r.reasons, notes: r.notes, fallback: r.fallback, agent: r.agent, acted: r.acted, changed: r.changed };
      this.items.push(item);
      this.post({ type: 'done', item });
    } catch (e) {
      if (e.acted) {
        // L'agent a déjà agi : la question reste, avec ce qui a changé.
        const why = e.kind === 'cancel' ? 'arrêt demandé' : e.kind === 'limit' ? 'limite atteinte' : e.message;
        if (e.kind === 'limit') this.quota.block(e.provider, e.resetsAt ? e.resetsAt * 1000 : undefined, e.family);
        this.items.push({ role: 'assistant', text: `${e.text ? `${e.text}\n\n` : ''}**Interrompu :** ${why}. Vérifie ce qui a été fait avant de continuer.`,
          tier: e.tier, provider: e.provider, reasons: e.reasons, agent: true, acted: true, changed: e.changed });
        this.post({ type: 'load', items: this.items });
      } else {
        this.items.pop(); // la question revient dans le champ de saisie
        this.post({ type: 'load', items: this.items });
        this.post({ type: 'error', text: e.kind === 'cancel' ? 'Arrêté.' : e.message, restore: user });
      }
    } finally {
      this.denyAll();
      this.abort = undefined;
      this.post({ type: 'busy', busy: false });
      await this.ctx.workspaceState.update('chat', this.items.slice(-60));
      this.sendQuota();
      this.refresh();
    }
  }

  async call(step, messages, onText, c, signal) {
    const base = { messages, onText, signal, cwd: this.cwd, timeoutMs: c.timeoutMs };
    let r;
    if (step.provider === 'claude') {
      let overage = false;
      const onQuota = (i) => {
        this.quota.fromClaude(i);
        if (i.isUsingOverage && !overage) { overage = true; vscode.window.showWarningMessage('Aiguilleur : Claude puise dans ton usage supplémentaire payant. Le mode Auto l’évite jusqu’à la remise à zéro.'); }
      };
      const claude = { ...base, cmd: c.claudePath, model: step.model || c.claudeModel, onQuota };
      const root = projectRoot();
      r = root ? await A.askClaudeAgent({ ...claude, root, level: c.level,
        onTool: (tool) => this.post({ type: 'tool', ...tool }),
        onNote: (text) => this.post({ type: 'agent-note', text }),
        onPermission: (call) => this.askUser(call, root),
      }) : await P.askClaude(claude);
      if (overage) return r;
    } else if (step.provider === 'antigravity') {
      const model = step.model || c.agyModel;
      r = await P.askAntigravity({ ...base, cmd: c.agyPath, model: excluded('antigravity', model) ? '' : model });
    }
    else {
      r = await P.askOllama({ ...base, model: step.model || (step.size === 'small' ? c.small : c.large), key: await this.ctx.secrets.get(KEY) });
      this.quota.addOllama(r.model, r.usage, c.resetDay);
    }
    this.quota.unblock(step.provider, step.model);
    return r;
  }

  async refresh() {
    const c = cfg();
    if (c.enabled.antigravity) {
      try { await this.prepare(); this.quota.fromAntigravity(await P.antigravityUsage(c.agyPath, this.cwd), c.agyModel); } catch { /* agy absent ou trop ancien */ }
    }
    this.sendQuota();
  }
  sendQuota() {
    const c = cfg();
    this.post({ type: 'quota', status: this.quota.status(c), services: USABLE.filter((p) => c.enabled[p]), agent: agentState(c) });
  }
  newChat() { this.abort?.abort(); this.denyAll(); this.items = []; this.ctx.workspaceState.update('chat', []); this.post({ type: 'load', items: [] }); }
}

async function activate(ctx) {
  const chat = new Chat(ctx);
  const reg = (id, fn) => ctx.subscriptions.push(vscode.commands.registerCommand(id, fn));
  ctx.subscriptions.push(vscode.window.registerWebviewViewProvider('aiguilleur.chat', chat, { webviewOptions: { retainContextWhenHidden: true } }));
  ctx.subscriptions.push({ dispose: () => chat.abort?.abort() });
  ctx.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration('aiguilleur')) chat.refresh(); }));
  for (const event of ['onDidChangeWorkspaceFolders', 'onDidGrantWorkspaceTrust']) {
    const listener = vscode.workspace[event]?.(() => chat.sendQuota());
    if (listener) ctx.subscriptions.push(listener);
  }
  reg('aiguilleur.composeOrder', async () => {
    const c = cfg();
    await chat.prepare();
    await composeOrder({ vscode, P, c, cwd: chat.cwd, key: await ctx.secrets.get(KEY) });
  });
  reg('aiguilleur.newChat', () => chat.newChat());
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
