'use strict';
// Onglet dédié pour composer l'ordre des modèles par niveau, avec préréglages et cache.
const crypto = require('crypto');
const { ORDER, TIERS, USABLE, EFFORTS, parseEntry, excluded } = require('./router');

const NAMES = { ollama: 'Ollama Cloud', antigravity: 'Antigravity', codex: 'Codex', claude: 'Claude Code' };
// Claude Code n'a pas de commande qui liste ses modèles : ce sont ses alias.
const CLAUDE_MODELS = ['haiku', 'sonnet', 'opus', 'fable'];
const CACHE_TTL_MS = 5 * 60 * 1000;
// Chez Antigravity, le niveau de réflexion fait partie du nom du modèle (« gemini-4-neon-high »).
const AGY_LEVEL = /^(.+)-(low|medium|high|xhigh|max)$/;

// Regroupe les variantes d'un modèle Antigravity en un seul modèle, avec les niveaux qu'il propose.
function groupAntigravity(models) {
  const byBase = new Map();
  for (const m of models) {
    const hit = AGY_LEVEL.exec(m.id);
    const base = hit ? hit[1] : m.id;
    const cur = byBase.get(base) || { id: base, efforts: [], current: m.current };
    if (hit && !cur.efforts.includes(hit[2])) cur.efforts.push(hit[2]);
    if (!cur.current && m.current) cur.current = true;
    byBase.set(base, cur);
  }
  return [...byBase.values()].map((m) => ({
    id: m.id, current: m.current, efforts: EFFORTS.filter((e) => m.efforts.includes(e)),
  }));
}

// Un même modèle Antigravity ne compte qu'une fois, quel que soit son niveau de réflexion.
const dedupeKey = (provider, model) => (provider === 'antigravity' && model
  ? `${provider}:${model.replace(AGY_LEVEL, '$1')}`
  : `${provider}:${model || ''}`);

const PRESETS = {
  econome: {
    label: 'Économe',
    description: 'Petits modèles et Ollama Cloud en tête.',
    order: {
      simple: ['ollama:inkling-2-small', 'antigravity:gemini-4-neon-low', 'claude:haiku', 'codex'],
      moyenne: ['ollama', 'antigravity:gemini-4-neon-medium', 'codex', 'claude:sonnet'],
      difficile: ['antigravity:gemini-4-neon-high', 'codex', 'claude:sonnet', 'claude:opus'],
    },
  },
  equilibre: {
    label: 'Équilibré',
    description: 'Ordre par défaut de l’Aiguilleur.',
    order: {
      simple: [...ORDER.simple],
      moyenne: [...ORDER.moyenne],
      difficile: [...ORDER.difficile],
    },
  },
  qualite: {
    label: 'Qualité maximale',
    description: 'Modèles les plus forts d’abord.',
    order: {
      simple: ['antigravity:gemini-4-neon-medium', 'codex', 'claude:sonnet', 'ollama'],
      moyenne: ['claude:sonnet', 'antigravity:gemini-4-neon-high', 'codex', 'claude:opus'],
      difficile: ['claude:opus', 'antigravity:gemini-4-neon-high', 'codex', 'claude:sonnet'],
    },
  },
};

function sanitizeList(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set(), out = [];
  for (const raw of list) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) continue;
    const { provider, model, effort } = parseEntry(trimmed);
    const base = model ? `${provider}:${model}` : provider;
    const key = dedupeKey(provider, model);
    if (!USABLE.includes(provider) || excluded(provider, model) || seen.has(key)) continue;
    seen.add(key);
    out.push(effort ? `${base}@${effort}` : base);
  }
  return out;
}

function sanitizeOrder(raw = {}) {
  return Object.fromEntries(TIERS.map((t) => [t, sanitizeList(raw[t])]));
}

function presetOrder(id, enabled = {}) {
  const preset = PRESETS[id];
  if (!preset) return undefined;
  return Object.fromEntries(TIERS.map((t) => [
    t,
    sanitizeList(preset.order[t]).filter((entry) => enabled[parseEntry(entry).provider] !== false),
  ]));
}

const sameOrder = (a, b) => TIERS.every((t) => {
  const la = a?.[t] || [], lb = b?.[t] || [];
  return la.length === lb.length && la.every((v, i) => v === lb[i]);
});

// Le préréglage dont l'ordre correspond aux réglages actuels, ou '' quand l'ordre est personnalisé.
// Les services désactivés sont écartés des deux côtés : désactiver une IA ne change pas le préréglage.
function currentPreset(order, enabled = {}) {
  const keep = (entry) => enabled[parseEntry(entry).provider] !== false;
  const effective = Object.fromEntries(TIERS.map((t) => {
    const list = Array.isArray(order?.[t]) ? order[t] : ORDER[t];
    return [t, sanitizeList(list).filter(keep)];
  }));
  return Object.keys(PRESETS).find((id) => sameOrder(effective, presetOrder(id, enabled))) || '';
}

async function available({ P, c, cwd, key, codexModels }) {
  const sources = {
    ollama: () => P.listOllamaModels(key),
    antigravity: () => P.listAntigravityModels(c.agyPath, cwd),
    codex: () => codexModels(),
    claude: async () => CLAUDE_MODELS,
  };
  const entries = Object.entries(sources).filter(([p]) => c.enabled[p]);
  const results = await Promise.all(entries.map(async ([provider, list]) => {
    let models = [];
    try { models = (await list()) || []; } catch { /* signalé ci-dessous */ }
    const known = new Map();
    for (const m of models) {
      const found = typeof m === 'string' ? { id: m } : m;
      if (found?.id && !excluded(provider, found.id)) known.set(found.id, found);
    }
    return { provider, models: [...known.values()] };
  }));
  const items = [], groups = [], missing = [];
  for (const { provider, models: listed } of results) {
    const models = provider === 'antigravity' ? groupAntigravity(listed) : listed;
    if (!models.length) missing.push(NAMES[provider]);
    // Les niveaux proposés : ceux que Codex annonce ; les alias de Claude Code les acceptent tous ;
    // chez Antigravity, les variantes du modèle (« …-low », « …-high »).
    const levels = (found) => {
      if (provider === 'claude') return { efforts: EFFORTS };
      if (provider === 'antigravity') return found?.efforts?.length ? { efforts: found.efforts } : {};
      if (provider !== 'codex') return {};
      return { efforts: found?.efforts ? EFFORTS.filter((e) => found.efforts.includes(e)) : EFFORTS };
    };
    // Antigravity n'a pas d'identifiant de chat sans niveau : on ajoute le plus bas annoncé.
    const entryOf = (m) => (provider === 'antigravity' && m.efforts?.length
      ? `${provider}:${m.id}-${m.efforts[0]}`
      : `${provider}:${m.id}`);
    const groupItems = [
      { label: `${NAMES[provider]} · modèle par défaut`, model: '', provider, entry: provider, ...levels(models.find((m) => m.current)) },
      ...models.map((m) => ({ label: `${NAMES[provider]} · ${m.id}`, model: m.id, provider, entry: entryOf(m), ...levels(m) })),
    ];
    items.push(...groupItems);
    groups.push({ provider, name: NAMES[provider], items: groupItems });
  }
  return { items, groups, missing };
}

function html({ webview, extensionUri, vscode }) {
  const media = vscode.Uri.joinPath(extensionUri, 'media');
  const uri = (f) => webview.asWebviewUri(vscode.Uri.joinPath(media, f));
  const nonce = crypto.randomBytes(16).toString('hex');
  return `<!DOCTYPE html><html lang="fr"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Aiguilleur : Ordre des modèles</title>
<link rel="stylesheet" href="${uri('compose.css')}"></head><body>
<header class="top">
  <div class="title">
    <h1>Ordre des modèles</h1>
    <p class="sub">En mode Auto, l’Aiguilleur essaie chaque colonne de haut en bas selon la difficulté.</p>
  </div>
  <div class="actions">
    <span id="status" aria-live="polite"></span>
    <button type="button" id="refresh" class="ghost" title="Recharger la liste des modèles disponibles">Actualiser les modèles</button>
    <button type="button" id="cancel" class="ghost" disabled>Annuler</button>
    <button type="button" id="save" disabled>Enregistrer</button>
  </div>
</header>
<section class="presets" aria-label="Préréglages">
  <span class="presets-label">Préréglages :</span>
  <div id="preset-buttons" class="preset-buttons"></div>
  <span id="loading" class="loading" hidden>Chargement des modèles…</span>
</section>
<div id="warning" class="warning" hidden role="status"></div>
<main id="board" class="board" aria-label="Niveaux de tâche"></main>
<script nonce="${nonce}" src="${uri('compose.js')}"></script>
</body></html>`;
}

class ComposeEditor {
  constructor({ vscode, ctx, P, getConfig, getStatus, getKey, getCwd, getCodexModels, now = Date.now }) {
    this.vscode = vscode;
    this.ctx = ctx;
    this.P = P;
    this.getConfig = getConfig;
    this.getStatus = getStatus;
    this.getKey = getKey;
    this.getCwd = getCwd;
    this.getCodexModels = getCodexModels;
    this.now = now;
    this.panel = undefined;
    this.cache = undefined;
    this.loading = undefined;
  }

  post(m) { this.panel?.webview.postMessage(m); }

  statePayload() {
    const c = this.getConfig();
    const order = Object.fromEntries(TIERS.map((t) => [t, Array.isArray(c.order[t]) ? [...c.order[t]] : [...ORDER[t]]]));
    const presets = Object.entries(PRESETS).map(([id, p]) => ({
      id, label: p.label, description: p.description, order: presetOrder(id, c.enabled),
    }));
    return {
      type: 'state',
      order,
      enabled: c.enabled,
      status: this.getStatus(c),
      prices: c.prices || {},
      ollamaDefaults: { small: c.small, large: c.large },
      presets,
    };
  }

  async open() {
    if (this.panel) {
      this.panel.reveal(this.vscode.ViewColumn?.One ?? 1);
      this.post(this.statePayload());
      this.loadModels(false);
      return;
    }
    const media = this.vscode.Uri.joinPath(this.ctx.extensionUri, 'media');
    const panel = this.vscode.window.createWebviewPanel(
      'aiguilleur.composeOrder',
      'Aiguilleur : Ordre des modèles',
      this.vscode.ViewColumn?.One ?? 1,
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [media] },
    );
    this.panel = panel;
    panel.webview.html = html({ webview: panel.webview, extensionUri: this.ctx.extensionUri, vscode: this.vscode });
    panel.webview.onDidReceiveMessage((m) => this.onMessage(m).catch((e) => this.post({ type: 'error', text: e.message })));
    panel.onDidDispose(() => { this.panel = undefined; });
  }

  sync() {
    if (!this.panel) return;
    this.post(this.statePayload());
  }

  async loadModels(force = false) {
    const c = this.getConfig();
    const cacheKey = JSON.stringify([c.enabled, c.agyPath, c.codexPath]);
    if (!force && this.cache && this.cache.key === cacheKey && (this.now() - this.cache.at) < CACHE_TTL_MS) {
      this.post({ type: 'models', groups: this.cache.data.groups, missing: this.cache.data.missing });
      return this.cache.data;
    }
    if (this.loading) return this.loading;
    this.post({ type: 'models-loading', loading: true });
    this.loading = (async () => {
      try {
        const cwd = await this.getCwd();
        const key = await this.getKey();
        const data = await available({ P: this.P, c, cwd, key, codexModels: () => this.getCodexModels(c, cwd) });
        this.cache = { key: cacheKey, at: this.now(), data };
        this.post({ type: 'models', groups: data.groups, missing: data.missing });
        return data;
      } finally {
        this.loading = undefined;
        this.post({ type: 'models-loading', loading: false });
      }
    })();
    return this.loading;
  }

  async onMessage(m) {
    if (m.type === 'ready') {
      this.post(this.statePayload());
      await this.loadModels(false);
    } else if (m.type === 'refresh-models') {
      await this.loadModels(true);
    } else if (m.type === 'save') {
      const clean = sanitizeOrder(m.order);
      const conf = this.vscode.workspace.getConfiguration('aiguilleur');
      for (const tier of TIERS) {
        await conf.update(`order.${tier}`, clean[tier], this.vscode.ConfigurationTarget.Global);
      }
      this.post({ type: 'saved', order: clean });
    }
  }
}

module.exports = { ComposeEditor, available, PRESETS, presetOrder, currentPreset, sanitizeOrder, NAMES, CLAUDE_MODELS, CACHE_TTL_MS, groupAntigravity };
