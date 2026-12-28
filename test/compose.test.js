'use strict';
// Tests de l'éditeur visuel d'ordre des modèles, des préréglages et du cache.
const test = require('node:test');
const assert = require('node:assert/strict');
const { ComposeEditor, available, presetOrder, currentPreset, sanitizeOrder, CACHE_TTL_MS } = require('../src/compose');

test('préréglages : filtrent les services désactivés et respectent les trois profils', () => {
  const eco = presetOrder('econome', { ollama: true, antigravity: true, codex: true, claude: true });
  assert.equal(eco.simple[0], 'ollama:inkling-2-small');
  assert.equal(eco.moyenne[0], 'ollama');
  assert.equal(eco.difficile[0], 'antigravity:gemini-4-neon-high');

  const noOllama = presetOrder('econome', { ollama: false, antigravity: true, codex: true, claude: true });
  assert.ok(!noOllama.simple.some((e) => e.startsWith('ollama')));
  assert.ok(!noOllama.moyenne.some((e) => e.startsWith('ollama')));

  const max = presetOrder('qualite', { ollama: true, antigravity: true, codex: true, claude: true });
  assert.equal(max.difficile[0], 'claude:opus');
  assert.equal(max.simple[0], 'antigravity:gemini-4-neon-medium');
});

test('currentPreset : reconnaît l’ordre par défaut et les préréglages, même avec un service désactivé', () => {
  const all = { ollama: true, antigravity: true, codex: true, claude: true };
  assert.equal(currentPreset({}, all), 'equilibre');
  assert.equal(currentPreset({ simple: presetOrder('econome', all).simple, moyenne: presetOrder('econome', all).moyenne, difficile: presetOrder('econome', all).difficile }, all), 'econome');
  assert.equal(currentPreset({ difficile: presetOrder('qualite', all).difficile }, all), '');
  const noOllama = { ...all, ollama: false };
  assert.equal(currentPreset({}, noOllama), 'equilibre');
  assert.equal(currentPreset({ simple: ['codex'] }, all), '');
});

test('sanitizeOrder : retire doublons, services inconnus et modèles Claude sur Antigravity', () => {
  const clean = sanitizeOrder({
    simple: [' ollama:gemma4:31b ', 'ollama:gemma4:31b', 'inconnu:x', 'antigravity:claude-opus', 'codex'],
    moyenne: ['claude:sonnet'],
    difficile: [],
  });
  assert.deepEqual(clean, {
    simple: ['ollama:gemma4:31b', 'codex'],
    moyenne: ['claude:sonnet'],
    difficile: [],
  });
});

test('sanitizeOrder : un modèle Antigravity ne figure qu’une fois, quel que soit son niveau', () => {
  const clean = sanitizeOrder({
    simple: ['antigravity:gemini-4-neon-high', 'antigravity:gemini-4-neon-low', 'antigravity:gemini-4-carbon-low'],
    moyenne: [],
    difficile: [],
  });
  assert.deepEqual(clean.simple, ['antigravity:gemini-4-neon-high', 'antigravity:gemini-4-carbon-low']);
});

test('available : les variantes Antigravity sont regroupées en un modèle avec leurs niveaux', async () => {
  const res = await available({
    P: {
      listAntigravityModels: async () => [
        'gemini-4-neon-high', 'gemini-4-neon-xhigh', 'gemini-4-neon-medium', 'gemini-4-neon-low',
        'gemini-pro-orchestrator-neon', 'claude-opus-5-5-high',
      ],
    },
    c: { enabled: { antigravity: true }, agyPath: 'agy' },
    cwd: '/tmp', key: 'k', codexModels: async () => [],
  });
  const agy = res.groups.find((g) => g.provider === 'antigravity');
  const neon = agy.items.filter((i) => i.model?.startsWith('gemini-4-neon'));
  assert.equal(neon.length, 1);
  assert.deepEqual(neon[0].efforts, ['low', 'medium', 'high', 'xhigh']);
  assert.equal(neon[0].entry, 'antigravity:gemini-4-neon-low');
  const orchestrator = agy.items.find((i) => i.model === 'gemini-pro-orchestrator-neon');
  assert.equal(orchestrator.efforts, undefined);
  assert.equal(orchestrator.entry, 'antigravity:gemini-pro-orchestrator-neon');
  assert.ok(!agy.items.some((i) => i.entry?.includes('claude-opus')));
});

test('available : interroge les services en parallèle et regroupe par fournisseur', async () => {
  let active = 0, maxActive = 0;
  const slow = (result) => async () => {
    active += 1; maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, 20));
    active -= 1;
    return result;
  };
  const res = await available({
    P: {
      listOllamaModels: slow(['gemma4:31b']),
      listAntigravityModels: slow(['gemini-4-neon-low', 'claude-sonnet-4']),
    },
    c: { enabled: { ollama: true, antigravity: true, codex: true, claude: true }, agyPath: 'agy' },
    cwd: '/tmp',
    key: 'k',
    codexModels: slow([]),
  });
  assert.ok(maxActive >= 2, 'les appels doivent se chevaucher');
  assert.deepEqual(res.missing, ['Codex']);
  assert.deepEqual(res.groups.map((g) => g.provider), ['ollama', 'antigravity', 'codex', 'claude']);
  const agy = res.groups.find((g) => g.provider === 'antigravity');
  assert.ok(!agy.items.some((i) => i.entry.includes('claude')));
});

test('ComposeEditor : met en cache les modèles et recharge seulement après TTL ou actualisation forcée', async () => {
  let clock = 1000, calls = 0;
  const updates = [];
  let panel;
  const vscode = {
    ViewColumn: { One: 1 },
    ConfigurationTarget: { Global: 1 },
    Uri: { joinPath: (...p) => p.join('/') },
    workspace: { getConfiguration: () => ({ update: async (k, v) => updates.push([k, v]) }) },
    window: {
      createWebviewPanel: () => {
        const posted = [];
        let onMsg, onDispose;
        panel = {
          posted, revealed: 0,
          webview: {
            cspSource: 'vscode-webview:',
            asWebviewUri: (u) => String(u),
            postMessage: (m) => posted.push(m),
            onDidReceiveMessage: (fn) => { onMsg = fn; },
          },
          reveal: () => { panel.revealed += 1; },
          onDidDispose: (fn) => { onDispose = fn; },
          receive: (m) => onMsg(m),
          dispose: () => onDispose?.(),
        };
        return panel;
      },
    },
  };
  const editor = new ComposeEditor({
    vscode,
    ctx: { extensionUri: '/ext' },
    P: {
      listOllamaModels: async () => { calls += 1; return ['gemma4:31b']; },
      listAntigravityModels: async () => ['gemini-4-neon-high'],
    },
    getConfig: () => ({
      enabled: { ollama: true, antigravity: true, codex: false, claude: true },
      order: { simple: ['ollama'], moyenne: ['antigravity'], difficile: ['claude:opus'] },
      prices: { 'gemma4:31b': [0.14, 0.4] },
      small: 'gemma4:31b',
      large: 'deepseek-v4-pro',
      agyPath: 'agy',
      codexPath: 'codex',
    }),
    getStatus: () => ({ ollama: { remaining: 0.8 }, antigravity: {}, claude: {} }),
    getKey: async () => 'k',
    getCwd: async () => '/tmp',
    getCodexModels: async () => [],
    now: () => clock,
  });

  await editor.open();
  await panel.receive({ type: 'ready' });
  assert.equal(calls, 1);

  // Dans la fenêtre de cache : aucun nouvel appel réseau.
  clock += CACHE_TTL_MS - 1000;
  await editor.open();
  assert.equal(panel.revealed, 1);
  assert.equal(calls, 1);

  // Actualisation forcée : relance le chargement.
  await panel.receive({ type: 'refresh-models' });
  assert.equal(calls, 2);

  // Enregistrement explicite : écrit les 3 niveaux et confirme.
  await panel.receive({ type: 'save', order: { simple: ['ollama:gemma4:31b'], moyenne: ['claude:sonnet'], difficile: ['claude:opus'] } });
  assert.deepEqual(updates, [
    ['order.simple', ['ollama:gemma4:31b']],
    ['order.moyenne', ['claude:sonnet']],
    ['order.difficile', ['claude:opus']],
  ]);
  assert.equal(panel.posted.at(-1).type, 'saved');
});

test('réflexion : écrite dans l’entrée pour Claude et Codex, transmise à l’IA choisie', async () => {
  const { parseEntry, candidates } = require('../src/router');
  const { answer } = require('../src/engine');
  assert.deepEqual(parseEntry('codex@low'), { provider: 'codex', model: undefined, effort: 'low' });
  assert.deepEqual(parseEntry('claude:opus@max'), { provider: 'claude', model: 'opus', effort: 'max' });
  assert.equal(parseEntry('ollama:gemma4:31b').effort, undefined);
  assert.deepEqual(sanitizeOrder({ simple: ['claude:opus@high', 'claude:opus@low', 'codex@medium'] }).simple,
    ['claude:opus@high', 'codex@medium']);
  const order = { simple: ['codex:m@high'], moyenne: ['codex:m@high'], difficile: ['codex:m@high'] };
  assert.equal(candidates('simple', { order })[0].effort, 'high');
  for (const forced of [undefined, 'codex']) {
    let step;
    await answer({ messages: [{ role: 'user', content: 'bonjour' }], text: 'bonjour', forced, order, enabled: {}, status: {},
      ask: async (s) => { step = s; return { text: 'ok' }; }, onLimit() {}, emit() {} });
    assert.equal(step.effort, 'high');
  }
});

test('available : niveaux annoncés par Codex, tous pour Claude, aucun pour Ollama', async () => {
  const res = await available({
    P: { listOllamaModels: async () => ['gemma4:31b'] },
    c: { enabled: { ollama: true, codex: true, claude: true } },
    codexModels: async () => [{ id: 'a', efforts: ['low', 'high', 'ultra'], current: true }, { id: 'b', efforts: [] }],
  });
  const of = (entry) => res.items.find((i) => i.entry === entry).efforts;
  assert.deepEqual(of('codex'), ['low', 'high']);
  assert.deepEqual(of('codex:b'), []);
  assert.equal(of('claude:opus').length, 5);
  assert.equal(of('ollama:gemma4:31b'), undefined);
});
