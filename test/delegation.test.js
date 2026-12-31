'use strict';
// La chaîne complète : un faux agent principal lance le vrai serveur « deleguer » et l'appelle.
const test = require('node:test');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const Module = require('module');

const settings = {};
let provider;
const vscode = {
  workspace: {
    getConfiguration: () => ({ get: (k) => settings[k], update: async () => {} }),
    fs: { createDirectory: async () => {} },
    onDidChangeConfiguration: () => ({}),
    workspaceFolders: [{ uri: { scheme: 'file', fsPath: __dirname } }],
  },
  window: { registerWebviewViewProvider: (_, p) => { provider = p; return {}; }, showWarningMessage: () => {}, showInformationMessage: async () => undefined },
  commands: { registerCommand: () => ({}), executeCommand: async () => {} },
  ConfigurationTarget: { Global: 1 },
  Uri: { file: (f) => f, joinPath: (...p) => p.join('/') },
};
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'vscode' ? vscode : load.call(this, request, ...rest); };

const P = require('../src/providers');
const A = require('../src/agent');
const { delegationCall } = require('../src/policy');
const { startDelegation } = require('../src/delegation');
const { activate } = require('../src/extension');

// Ce que ferait une IA : lancer le serveur d'outil reçu et appeler « deleguer ».
function mcpClient({ command, args, env }) {
  const child = spawn(command, args, { env: { ...process.env, ...Object.fromEntries(env.map((e) => [e.name, e.value])) } });
  const waiting = new Map();
  let buffer = '', id = 0;
  child.stdout.on('data', (d) => {
    buffer += d;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) { const m = JSON.parse(line); waiting.get(m.id)?.(m.result); }
  });
  const call = (method, params) => new Promise((resolve) => { waiting.set(++id, resolve); child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); });
  return { call, close: () => child.kill() };
}
const MISSION = { objectif: 'trouver les délais', fichiers: 'src/a.js', limites: 'lecture seule', reponse_attendue: 'une liste' };

async function chat({ agents, changes = {}, question = 'question', forced }) {
  Object.assign(settings, {
    'claude.enabled': true, 'antigravity.enabled': true, 'ollama.enabled': true, 'codex.enabled': true, 'ollama.prices': {},
    'order.simple': ['claude'], 'order.moyenne': ['antigravity'], 'order.difficile': ['claude', 'codex'],
    'decision.mode': 'regles', reservePercent: 10, timeoutSeconds: 10, 'delegation.enabled': true,
  }, changes);
  Object.assign(P, { antigravityUsage: async () => {} });
  const none = async () => { throw new Error('non prévu'); };
  Object.assign(A, { askClaudeAgent: none, askCodexAgent: none, askAntigravityAgent: none, askOllamaAgent: none, codexUsage: async () => {}, ...agents });
  const state = () => { const d = { 'aiguilleur.accueil': true }; return { get: (k) => d[k], update: async (k, v) => { d[k] = v; } }; };
  await activate({ subscriptions: [], globalState: state(), workspaceState: state(), globalStorageUri: { fsPath: fs.mkdtempSync(path.join(os.tmpdir(), 'aiguilleur-')) }, extensionUri: '/ext', secrets: { get: async () => 'clé' } });
  const posted = [];
  provider.view = { webview: { postMessage: (m) => posted.push(structuredClone(m)) } };
  await provider.onMessage({ type: 'ask', text: question, forced });
  return { posted, item: posted.findLast((m) => m.type === 'done')?.item, error: posted.find((m) => m.type === 'error'), items: provider.current.items };
}
const DIFFICILE = 'J’ai un deadlock dans mon code';

test('seuls les trois formats observés de notre outil passent sans demander', () => {
  const s = 'aiguilleur_abc123';
  assert.ok(delegationCall({ kind: 'other', title: `${s}: deleguer` }, s));
  assert.ok(delegationCall({ kind: 'execute', rawInput: { server: s, tool: 'deleguer' } }, s));
  assert.ok(delegationCall({ kind: 'execute', rawInput: { ServerName: s, ToolName: 'deleguer' } }, s));
  assert.ok(!delegationCall({ kind: 'execute', title: `${s}: deleguer`, rawInput: { command: 'rm -rf .' } }, s));
  assert.ok(!delegationCall({ kind: 'execute', rawInput: { server: s, tool: 'deleguer', CommandLine: 'rm x' } }, s));
  assert.ok(!delegationCall({ kind: 'other', title: 'aiguilleur: deleguer' }, s));
  assert.ok(!delegationCall({ kind: 'other', title: `${s}: deleguer` }, undefined));
});

test('une mission part vers une autre IA, son état s’affiche et sa conclusion revient', async () => {
  let report, tools, sub;
  const c = await chat({ question: DIFFICILE, agents: {
    askClaudeAgent: async ({ delegation }) => {
      const mcp = mcpClient(delegation.mcpServers[0]);
      await mcp.call('initialize', { protocolVersion: '2025-06-18' });
      tools = (await mcp.call('tools/list')).tools.map((t) => t.name);
      report = await mcp.call('tools/call', { name: 'deleguer', arguments: MISSION });
      mcp.close();
      return { text: 'fini', model: 'fort' };
    },
    askAntigravityAgent: async (args) => {
      sub = args;
      args.onTool({ id: '1', kind: 'read', title: 'Lit src/a.js' });
      args.onTool({ id: '2', kind: 'execute', title: 'npm test', since: 5 });
      return { text: '30 secondes', model: 'neon', changed: [] };
    },
  } });
  assert.deepEqual(tools, ['deleguer', 'attendre']);
  assert.equal(report.isError, false);
  assert.match(report.content[0].text, /Antigravity \(neon\)[\s\S]*30 secondes[\s\S]*aucun/);
  assert.equal(sub.delegation, undefined, 'un sous-agent ne délègue pas');
  assert.match(sub.messages[0].content, /trouver les délais[\s\S]*src\/a\.js/);
  assert.match(sub.home, /antigravity-sous-agent$/);
  const states = c.posted.filter((m) => m.type === 'sub').map((m) => m.sub);
  assert.ok(states.some((s) => s.provider === 'antigravity' && s.action === 'Lit src/a.js'));
  assert.ok(!c.item.subs[0].command, 'mission finie, commande oubliée');
  assert.equal(c.item.subs.length, 1);
  assert.equal(c.item.subs[0].state, 'done');
});

test('mission incomplète, puis réponse vide : l’échec est dit, et l’IA suivante prend la mission', async () => {
  let refused, report;
  const calls = [];
  const c = await chat({ question: DIFFICILE, changes: { 'order.moyenne': ['antigravity', 'codex'] }, agents: {
    askClaudeAgent: async ({ delegation }) => {
      const mcp = mcpClient(delegation.mcpServers[0]);
      refused = await mcp.call('tools/call', { name: 'deleguer', arguments: { objectif: 'x' } });
      report = await mcp.call('tools/call', { name: 'deleguer', arguments: MISSION });
      mcp.close();
      return { text: 'fini', model: 'fort' };
    },
    askAntigravityAgent: async () => { calls.push('antigravity'); return { text: 'Aucune réponse de l’agent.', empty: true }; },
    askCodexAgent: async () => { calls.push('codex'); return { text: 'trouvé', model: 'luna' }; },
  } });
  assert.ok(refused.isError);
  assert.match(refused.content[0].text, /fichiers, limites, reponse_attendue/);
  assert.deepEqual(calls, ['antigravity', 'codex']);
  assert.match(report.content[0].text, /trouvé/);
  assert.equal(c.item.subs.length, 1);
});

test('un sous-agent a modifié un fichier puis l’agent principal tombe : pas de relais automatique', async () => {
  let fallbackCalled = false;
  const c = await chat({ question: DIFFICILE, agents: {
    askClaudeAgent: async ({ delegation }) => {
      const mcp = mcpClient(delegation.mcpServers[0]);
      await mcp.call('tools/call', { name: 'deleguer', arguments: MISSION });
      mcp.close();
      throw new Error('panne');
    },
    askAntigravityAgent: async () => ({ text: 'fait', model: 'neon', acted: true, changed: ['a.js'] }),
    askCodexAgent: async () => { fallbackCalled = true; return { text: 'non' }; },
  } });
  const last = c.items.at(-1);
  assert.equal(fallbackCalled, false);
  assert.equal(last.interrupted, true);
  assert.deepEqual(last.changed, ['a.js']);
  assert.equal(last.subs[0].state, 'done');
});

test('pas d’outil pour une tâche moyenne, sauf si la demande parle de sous-agents ; jamais pour Ollama', async () => {
  const given = async (provider, question, order) => {
    let got;
    const agent = async ({ delegation }) => { got = !!delegation; return { text: 'ok', model: 'm' }; };
    await chat({ question, changes: { 'order.moyenne': [order] }, agents: { [provider]: agent } });
    return got;
  };
  assert.equal(await given('askAntigravityAgent', 'explique ce module', 'antigravity'), false);
  assert.equal(await given('askAntigravityAgent', 'explique ce module avec un sous-agent', 'antigravity'), true);
  assert.equal(await given('askOllamaAgent', 'délègue la lecture', 'ollama'), false);
});

test('délégation décochée : l’outil n’est pas donné', async () => {
  let got;
  await chat({ question: DIFFICILE, changes: { 'delegation.enabled': false }, agents: {
    askClaudeAgent: async ({ delegation }) => { got = delegation; return { text: 'ok' }; },
  } });
  assert.equal(got, undefined);
});

test('mission longue : l’outil rend la main, puis « attendre » apporte la conclusion', async () => {
  const d = await startDelegation({ node: A.command(), waitMs: 100, handle: () => new Promise((ok) => setTimeout(() => ok({ text: 'enfin' }), 250)) });
  const mcp = mcpClient(d.mcpServers[0]);
  const first = await mcp.call('tools/call', { name: 'deleguer', arguments: MISSION });
  assert.match(first.content[0].text, /travaille encore sur la mission n° 1/);
  let next = first;
  while (/travaille encore/.test(next.content[0].text)) next = await mcp.call('tools/call', { name: 'attendre', arguments: { numero: 1 } });
  assert.equal(next.content[0].text, 'enfin');
  assert.ok((await mcp.call('tools/call', { name: 'attendre', arguments: { numero: 9 } })).isError);
  mcp.close();
  await d.close();
});

test('sous-agent arrêté sur un refus : la mission n’est pas dite terminée', async () => {
  let report;
  const c = await chat({ question: DIFFICILE, agents: {
    askClaudeAgent: async ({ delegation }) => {
      const mcp = mcpClient(delegation.mcpServers[0]);
      report = await mcp.call('tools/call', { name: 'deleguer', arguments: MISSION });
      mcp.close();
      return { text: 'fini' };
    },
    askAntigravityAgent: async () => ({ text: 'Action refusée', halted: true }),
  } });
  assert.ok(report.isError);
  assert.equal(c.item.subs[0].state, 'failed');
});

test('sous-agents demandés : Ollama ne dirige pas, l’IA suivante reçoit l’outil', async () => {
  let got;
  const c = await chat({ question: 'Avec un sous-agent, trouve les délais.', changes: { 'order.moyenne': ['ollama', 'antigravity'], 'order.simple': ['ollama'] }, agents: {
    askAntigravityAgent: async ({ delegation, onSubagent }) => {
      got = !!delegation;
      onSubagent({ id: 'x', objectif: 'Lecteur', state: 'launched' });
      return { text: 'ok' };
    },
  } });
  assert.equal(got, true);
  assert.equal(c.item.provider, 'antigravity');
  assert.match(c.item.notes.join(), /Ollama ne les dirige pas/);
  assert.deepEqual([c.item.subs[0].interne, c.item.subs[0].provider, c.item.subs[0].state], [true, 'antigravity', 'launched']);
});
