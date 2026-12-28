'use strict';
// Charge l'extension avec un faux VSCodium et de faux services, pour compter les appels réels.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

const settings = {};
let provider;
const vscode = {
  workspace: {
    getConfiguration: () => ({ get: (k) => settings[k] }),
    fs: { createDirectory: async () => {} },
    onDidChangeConfiguration: () => ({}),
  },
  window: { registerWebviewViewProvider: (_, p) => { provider = p; return {}; }, showWarningMessage: () => {} },
  commands: { registerCommand: () => ({}) },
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
  const fake = (name) => async () => {
    calls.push(name);
    if (fail.includes(name)) throw new Error('panne');
    return { text: 'ok', model: 'faux', usage: { input: 1, output: 1 } };
  };
  Object.assign(P, {
    askClaude: fake('claude'), askAntigravity: fake('antigravity'), askOllama: fake('ollama'),
    decideTier: async () => { calls.push('décision'); return { tier: 'difficile', reasons: ['jugée'], usage: { input: 1, output: 0 } }; },
    antigravityUsage: async () => { calls.push('quota agy'); },
  });
  const state = () => { const d = {}; return { get: (k) => d[k], update: async (k, v) => { d[k] = v; } }; };
  await activate({ subscriptions: [], globalState: state(), workspaceState: state(), globalStorageUri: { fsPath: '/x' }, secrets: { get: async () => 'clé' } });
  const posted = [];
  provider.view = { webview: { postMessage: (m) => posted.push(m) } };
  return { calls, posted, ask: (forced) => provider.onMessage({ type: 'ask', text: 'question', forced }) };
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
