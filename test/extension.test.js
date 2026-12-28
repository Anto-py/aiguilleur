'use strict';
// Charge l'extension avec un faux VSCodium et de faux services, pour compter les appels réels.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

const settings = {}, commands = {}, picks = [], menus = [];
let provider;
const vscode = {
  workspace: {
    getConfiguration: () => ({ get: (k) => settings[k], update: async (k, v) => { settings[k] = v; } }),
    fs: { createDirectory: async () => {} },
    onDidChangeConfiguration: () => ({}),
  },
  window: {
    registerWebviewViewProvider: (_, p) => { provider = p; return {}; }, showWarningMessage: () => {},
    // Répond avec le prochain choix prévu ; undefined vaut Échap.
    showQuickPick: async (items) => { menus.push(items); const want = picks.shift(); return items.find((i) => (i.label || i) === want); },
  },
  commands: { registerCommand: (id, fn) => { commands[id] = fn; return {}; } },
  ConfigurationTarget: { Global: 1 },
  Uri: { file: (f) => f },
};
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'vscode' ? vscode : load.call(this, request, ...rest); };

const P = require('../src/providers');
const { activate } = require('../src/extension');

async function chat(changes, fail = []) {
  const calls = [];
  Object.assign(settings, {
    'claude.enabled': true, 'antigravity.enabled': true, 'ollama.enabled': true, 'ollama.prices': {},
    'order.simple': undefined, 'order.moyenne': undefined, 'order.difficile': undefined,
    'decision.mode': 'modele', reservePercent: 10, timeoutSeconds: 10,
  }, changes);
  const asked = [];
  const fake = (name) => async (args) => {
    calls.push(name);
    asked.push(args.model);
    if (fail.includes(name)) throw new Error('panne');
    return { text: 'ok', model: 'faux', usage: { input: 1, output: 1 } };
  };
  Object.assign(P, {
    askClaude: fake('claude'), askAntigravity: fake('antigravity'), askOllama: fake('ollama'),
    decideTier: async () => { calls.push('décision'); return { tier: 'difficile', reasons: ['jugée'], usage: { input: 1, output: 0 } }; },
    antigravityUsage: async () => { calls.push('quota agy'); },
    listAntigravityModels: async () => ['gemini-4-neon-high', 'claude-opus-5-5-high'],
    listOllamaModels: async () => ['petit:1'],
  });
  const state = () => { const d = {}; return { get: (k) => d[k], update: async (k, v) => { d[k] = v; } }; };
  await activate({ subscriptions: [], globalState: state(), workspaceState: state(), globalStorageUri: { fsPath: '/x' }, secrets: { get: async () => 'clé' } });
  const posted = [];
  provider.view = { webview: { postMessage: (m) => posted.push(m) } };
  return { calls, asked, posted, ask: (forced) => provider.onMessage({ type: 'ask', text: 'question', forced }) };
}

test('Ollama désactivé : ni réponse, ni modèle de décision', async () => {
  const c = await chat({ 'ollama.enabled': false, 'order.simple': ['ollama', 'claude'] });
  await c.ask();
  assert.ok(!c.calls.includes('ollama'));
  assert.ok(!c.calls.includes('décision'));
  assert.ok(c.calls.includes('claude'));
});

test('Antigravity désactivé : pas même interrogé sur son quota, ni après une panne', async () => {
  const c = await chat({ 'antigravity.enabled': false }, ['claude']);
  await c.ask();
  assert.ok(!c.calls.some((name) => name.includes('agy') || name === 'antigravity'));
});

test('le menu et les jauges ne montrent que les IA activées', async () => {
  const c = await chat({ 'claude.enabled': false });
  await c.ask();
  assert.deepEqual(c.posted.filter((m) => m.type === 'quota').at(-1).services, ['ollama', 'antigravity']);
});

test("l'ordre des réglages arrive jusqu'aux appels", async () => {
  const c = await chat({ 'order.difficile': ['antigravity', 'claude'] });
  await c.ask();
  assert.deepEqual(c.calls.filter((n) => ['claude', 'antigravity', 'ollama'].includes(n)), ['antigravity']);
});

test('le modèle de l’entrée est celui qui est demandé au service', async () => {
  for (const [entry, expected] of [['claude:haiku', 'haiku'], ['antigravity:gemini-4-neon-low', 'gemini-4-neon-low'], ['ollama:petit:1', 'petit:1']]) {
    const c = await chat({ 'order.difficile': [entry] });
    await c.ask();
    assert.deepEqual(c.asked, [expected]);
  }
});

test('un modèle Claude réglé pour Antigravity n’est pas utilisé', async () => {
  const c = await chat({ 'order.difficile': ['antigravity'], 'antigravity.model': 'claude-opus-5-5-high' });
  await c.ask();
  assert.deepEqual(c.asked, ['']);
});

test('composer un ordre : les choix sont enregistrés dans l’ordre, sans les Claude d’Antigravity', async () => {
  await chat({});
  menus.length = 0;
  picks.push('difficile', 'Claude Code · opus', 'Antigravity · gemini-4-neon-high', '$(check) Enregistrer');
  await commands['aiguilleur.composeOrder']();
  assert.deepEqual(settings['order.difficile'], ['claude:opus', 'antigravity:gemini-4-neon-high']);
  assert.ok(!menus[1].some((i) => i.entry?.startsWith('antigravity:claude')));
});

test('composer puis Échap ne change rien', async () => {
  await chat({});
  picks.push('simple', 'Claude Code · opus');
  await commands['aiguilleur.composeOrder']();
  assert.equal(settings['order.simple'], undefined);
});

test('la liste de « agy models » est lue, sans sa ligne d’attente', () => {
  assert.deepEqual(P.parseAntigravityModels('Fetching available models...\ngemini-4-neon-high\tGemini Neon (High)\n'), ['gemini-4-neon-high']);
});
