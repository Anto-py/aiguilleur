'use strict';
// Onglet dédié pour composer l'ordre des modèles par niveau, avec préréglages et cache.
const crypto = require('crypto');
const { ORDER, TIERS, USABLE, EFFORTS, parseEntry, baseModel, AGY_LEVEL } = require('./router');

const NAMES = { ollama: 'Ollama Cloud', antigravity: 'Antigravity', codex: 'Codex', claude: 'Claude Code' };
// Claude Code n'a pas de commande qui liste ses modèles : ce sont ses alias.
const CLAUDE_MODELS = ['haiku', 'sonnet', 'opus', 'fable'];
const CACHE_TTL_MS = 5 * 60 * 1000;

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
const dedupeKey = (provider, model) => `${provider}:${baseModel(provider, model)}`;

const PRESETS = {
  econome: {
    label: 'Éco',
    description: 'Économe : petits modèles et Ollama Cloud en tête.',
    order: {
      simple: ['ollama:inkling-2-small', 'antigravity:gemini-4-neon-low', 'claude:haiku', 'codex'],
      moyenne: ['ollama', 'antigravity:gemini-4-neon-medium', 'codex', 'claude:sonnet'],
      difficile: ['antigravity:gemini-4-neon-high', 'codex', 'claude:sonnet', 'claude:opus'],
    },
  },
  equilibre: {
    label: 'Équilibré',
    description: 'Équilibré : ordre par défaut de l’Aiguilleur.',
    order: {
      simple: [...ORDER.simple],
      moyenne: [...ORDER.moyenne],
      difficile: [...ORDER.difficile],
    },
  },
  qualite: {
    label: 'Max',
    description: 'Qualité maximale : modèles les plus forts d’abord.',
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
    if (!USABLE.includes(provider) || seen.has(key)) continue;
    seen.add(key);
    out.push(effort ? `${base}@${effort}` : base);
  }
  return out;
}

function sanitizeOrder(raw = {}) {
  return Object.fromEntries(TIERS.map((t) => [t, sanitizeList(raw[t])]));
}

function sanitizeProfiles(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const id of Object.keys(PRESETS)) {
    const entry = raw[id];
    if (!entry || typeof entry !== 'object' || !TIERS.some((t) => Array.isArray(entry[t]))) continue;
    out[id] = Object.fromEntries(TIERS.map((t) => [
      t,
      sanitizeList(Array.isArray(entry[t]) ? entry[t] : PRESETS[id].order[t]),
    ]));
  }
  return out;
}

function presetOrder(id, enabled = {}) {
  const preset = PRESETS[id];
  if (!preset) return undefined;
  return Object.fromEntries(TIERS.map((t) => [
    t,
    sanitizeList(preset.order[t]).filter((entry) => enabled[parseEntry(entry).provider] !== false),
  ]));
}

// Ordre d'un profil de coût : celui que l'utilisateur a enregistré, sinon le préréglage par défaut.
function profileOrder(id, { profiles, enabled = {} } = {}) {
  if (!Object.hasOwn(PRESETS, id)) return undefined;
  const saved = sanitizeProfiles(profiles)[id];
  return saved || presetOrder(id, enabled);
}

const sameOrder = (a, b) => TIERS.every((t) => {
  const la = a?.[t] || [], lb = b?.[t] || [];
  return la.length === lb.length && la.every((v, i) => v === lb[i]);
});

const effectiveOrder = (order, enabled = {}) => {
  const keep = (entry) => enabled[parseEntry(entry).provider] !== false;
  return Object.fromEntries(TIERS.map((t) => {
    const list = Array.isArray(order?.[t]) ? order[t] : ORDER[t];
    return [t, sanitizeList(list).filter(keep)];
  }));
};

// Compare deux ordres en ignorant les services désactivés.
const sameEffectiveOrder = (a, b, enabled = {}) => sameOrder(effectiveOrder(a, enabled), effectiveOrder(b, enabled));

// Le profil dont l'ordre correspond aux réglages actuels, ou '' si aucun ne correspond.
// Les services désactivés sont écartés des deux côtés : désactiver une IA ne change pas le profil.
function currentPreset(order, enabled = {}, profiles) {
  const effective = effectiveOrder(order, enabled);
  return Object.keys(PRESETS).find((id) => sameOrder(effective, effectiveOrder(profileOrder(id, { profiles, enabled }), enabled))) || '';
}

// Profil actif : celui qui est mémorisé, sinon celui qui correspond à l'ordre actuel (reprise avant 0.10.2), sinon Équilibré.
function resolveCost({ cost, order, profiles, enabled = {} } = {}) {
  if (Object.hasOwn(PRESETS, cost)) return cost;
  return currentPreset(order, enabled, profiles) || 'equilibre';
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
      if (found?.id) known.set(found.id, found);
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
    // Le modèle par défaut. « agy models » ne dit pas lequel c'est : sans réglage, tous les niveaux annoncés.
    const preset = provider === 'antigravity' && c.defaults?.antigravity;
    const usual = preset ? models.find((m) => m.id === baseModel(provider, preset))
      : provider === 'antigravity' ? { efforts: EFFORTS.filter((e) => models.some((m) => m.efforts.includes(e))) }
        : models.find((m) => m.current);
    const groupItems = [
      { label: `${NAMES[provider]} · modèle par défaut`, model: '', provider, entry: provider, ...levels(usual) },
      ...models.map((m) => ({ label: `${NAMES[provider]} · ${m.id}`, model: m.id, provider, entry: `${provider}:${m.id}`, ...levels(m) })),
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
    <p class="sub">Chaque profil de coût (Éco, Équilibré, Max) mémorise son propre ordre. En mode Auto, l’Aiguilleur essaie chaque colonne de haut en bas selon la difficulté.</p>
  </div>
  <div class="actions">
    <span id="status" aria-live="polite"></span>
    <button type="button" id="refresh" class="ghost" title="Recharger la liste des modèles disponibles">Actualiser les modèles</button>
    <button type="button" id="cancel" class="ghost" disabled>Annuler</button>
    <button type="button" id="save" disabled>Enregistrer</button>
  </div>
</header>
<section class="presets" aria-label="Profils de coût">
  <span class="presets-label">Profil de coût :</span>
  <div id="preset-buttons" class="preset-buttons"></div>
  <button type="button" id="reset-preset" class="ghost preset-btn" disabled title="Revenir à l’ordre par défaut pour ce profil (à enregistrer)">Réinitialiser ce profil</button>
  <span id="loading" class="loading" hidden>Chargement des modèles…</span>
</section>
<div id="warning" class="warning" hidden role="status"></div>
<main id="board" class="board" aria-label="Niveaux de tâche"></main>
<script nonce="${nonce}" src="${uri('compose.js')}"></script>
</body></html>`;
}

class ComposeEditor {
  constructor({ vscode, ctx, P, getConfig, getStatus, getKey, getCwd, getCodexModels, onSaved, now = Date.now }) {
    this.vscode = vscode;
    this.ctx = ctx;
    this.P = P;
    this.getConfig = getConfig;
    this.getStatus = getStatus;
    this.getKey = getKey;
    this.getCwd = getCwd;
    this.getCodexModels = getCodexModels;
    this.onSaved = onSaved;
    this.now = now;
    this.panel = undefined;
    this.cache = undefined;
    this.single = {}; // { [ia]: { key, at, names } }
    this.loading = undefined;
    this.saving = false;
  }

  post(m) { this.panel?.webview.postMessage(m); }

  presetsPayload({ cost, order, profiles, enabled }) {
    const saved = sanitizeProfiles(profiles);
    return Object.entries(PRESETS).map(([id, p]) => {
      const factory = presetOrder(id, enabled);
      // Pour le profil actif, on affiche l'ordre effectif (qui peut avoir été retouché dans settings.json).
      const shown = id === cost ? order : (saved[id] || factory);
      return { id, label: p.label, description: p.description, order: shown, defaultOrder: factory };
    });
  }

  statePayload() {
    const c = this.getConfig();
    const order = Object.fromEntries(TIERS.map((t) => [t, Array.isArray(c.order[t]) ? [...c.order[t]] : [...ORDER[t]]]));
    const cost = resolveCost({ cost: c.cost, order, profiles: c.profiles, enabled: c.enabled });
    return {
      type: 'state',
      cost,
      order,
      enabled: c.enabled,
      status: this.getStatus(c),
      prices: c.prices || {},
      ollamaDefaults: { small: c.small, large: c.large },
      presets: this.presetsPayload({ cost, order, profiles: c.profiles, enabled: c.enabled }),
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
    if (!this.panel || this.saving) return;
    this.post(this.statePayload());
  }

  cacheKey(c) { return JSON.stringify([c.enabled, c.agyPath, c.codexPath, c.defaults]); }
  fresh(cache, key) { return !!cache && cache.key === key && (this.now() - cache.at) < CACHE_TTL_MS; }

  // Les modèles d'une seule IA, pour le menu du chat : les autres, parfois lentes, ne sont pas interrogées.
  async modelsOf(provider) {
    const c = this.getConfig(), key = this.cacheKey(c);
    if (!USABLE.includes(provider) || !c.enabled[provider]) return [];
    const names = (data) => (data.groups.find((g) => g.provider === provider)?.items || []).map((i) => i.model).filter(Boolean);
    if (this.fresh(this.cache, key)) { const all = names(this.cache.data); if (all.length) return all; }
    if (this.fresh(this.single[provider], key)) return this.single[provider].names;
    const cwd = await this.getCwd();
    const found = names(await available({ P: this.P, c: { ...c, enabled: { [provider]: true } }, cwd, key: await this.getKey(), codexModels: () => this.getCodexModels(c, cwd) }));
    // Une liste vide est une panne : on redemandera.
    if (found.length) this.single[provider] = { key, at: this.now(), names: found };
    return found;
  }

  async loadModels(force = false) {
    const c = this.getConfig();
    const cacheKey = this.cacheKey(c);
    if (!force && this.fresh(this.cache, cacheKey)) {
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
      const c = this.getConfig();
      const cost = resolveCost({ cost: Object.hasOwn(PRESETS, m.cost) ? m.cost : c.cost, order: c.order, profiles: c.profiles, enabled: c.enabled });
      const nextProfiles = sanitizeProfiles(c.profiles);
      const store = (id, order) => {
        const clean = sanitizeOrder(order);
        if (sameEffectiveOrder(clean, presetOrder(id, c.enabled), c.enabled)) delete nextProfiles[id];
        else nextProfiles[id] = clean;
        return clean;
      };
      if (m.profiles && typeof m.profiles === 'object') {
        for (const id of Object.keys(PRESETS)) {
          if (m.profiles[id]) store(id, m.profiles[id]);
        }
      }
      const activeOrder = m.order ? store(cost, m.order) : profileOrder(cost, { profiles: nextProfiles, enabled: c.enabled });
      const conf = this.vscode.workspace.getConfiguration('aiguilleur');
      this.saving = true;
      try {
        await conf.update('cost', cost, this.vscode.ConfigurationTarget.Global);
        await conf.update('profiles', nextProfiles, this.vscode.ConfigurationTarget.Global);
        for (const tier of TIERS) {
          await conf.update(`order.${tier}`, activeOrder[tier], this.vscode.ConfigurationTarget.Global);
        }
      } finally {
        this.saving = false;
      }
      this.post({
        type: 'saved',
        cost,
        order: activeOrder,
        presets: this.presetsPayload({ cost, order: activeOrder, profiles: nextProfiles, enabled: c.enabled }),
      });
      this.onSaved?.();
    }
  }
}

module.exports = {
  ComposeEditor, available, PRESETS, presetOrder, profileOrder, currentPreset,
  resolveCost, sanitizeOrder, sanitizeProfiles, sameEffectiveOrder,
  NAMES, CLAUDE_MODELS, CACHE_TTL_MS, groupAntigravity,
};
