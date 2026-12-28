'use strict';
// Charge l'extension avec un faux VSCodium et de faux services, pour compter les appels réels.
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const Module = require('module');

const settings = {}, commands = {}, executed = [], panels = [];
let provider;
const vscode = {
  workspace: {
    getConfiguration: () => ({ get: (k) => settings[k], update: async (k, v) => { settings[k] = v; } }),
    fs: { createDirectory: async () => {} },
    onDidChangeConfiguration: () => ({}),
  },
  window: {
    registerWebviewViewProvider: (_, p) => { provider = p; return {}; }, showWarningMessage: () => {},
    createWebviewPanel: (viewType, title) => {
      const posted = [];
      let onMsg, onDispose;
      const panel = {
        viewType, title, revealed: 0, disposed: false, posted,
        webview: {
          cspSource: 'vscode-webview:',
          asWebviewUri: (u) => String(u),
          postMessage: (m) => posted.push(m),
          onDidReceiveMessage: (fn) => { onMsg = fn; return {}; },
        },
        reveal: () => { panel.revealed += 1; },
        onDidDispose: (fn) => { onDispose = fn; return {}; },
        dispose: () => { panel.disposed = true; onDispose?.(); },
        receive: (m) => onMsg(m),
      };
      panels.push(panel);
      return panel;
    },
  },
  ViewColumn: { One: 1 },
  commands: { registerCommand: (id, fn) => { commands[id] = fn; return {}; }, executeCommand: async (id) => { executed.push(id); } },
  ConfigurationTarget: { Global: 1 },
  Uri: { file: (f) => f, joinPath: (...p) => p.join('/') },
};
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'vscode' ? vscode : load.call(this, request, ...rest); };

const P = require('../src/providers');
const A = require('../src/agent');
const { activate } = require('../src/extension');

async function chat(changes, fail = []) {
  const calls = [];
  Object.assign(settings, {
    'claude.enabled': true, 'antigravity.enabled': true, 'ollama.enabled': true, 'ollama.prices': {},
    cost: undefined, profiles: undefined,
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
  // Aucun agent réel : chacun est remplacé, sauf celui que le test fournit.
  Object.assign(A, { askCodexAgent: fake('codex'), askAntigravityAgent: fake('antigravity'), askOllamaAgent: fake('ollama'), listCodexModels: async () => [{ id: 'codex-1' }] });
  await activate({ subscriptions: [], globalState: state(), workspaceState: state(), globalStorageUri: { fsPath: fs.mkdtempSync(path.join(os.tmpdir(), 'aiguilleur-')) }, extensionUri: '/ext', secrets: { get: async () => 'clé' } });
  const posted = [];
  provider.view = { webview: { postMessage: (m) => posted.push(m) } };
  return { calls, asked, posted, ask: (forced) => provider.onMessage({ type: 'ask', text: 'question', forced }) };
}

test('Ollama désactivé : ni réponse, ni modèle de décision', async () => {
  const c = await chat({ 'ollama.enabled': false, 'order.moyenne': ['ollama', 'claude'] });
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
  assert.deepEqual(c.posted.filter((m) => m.type === 'quota').at(-1).services, ['ollama', 'antigravity', 'codex']);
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

test('composer l’ordre : ouvre un onglet dédié, réutilisé ensuite, et enregistre sur demande', async () => {
  await chat({});
  panels.length = 0;
  await commands['aiguilleur.composeOrder']();
  assert.equal(panels.length, 1);
  const panel = panels[0];
  await panel.receive({ type: 'ready' });
  const modelsMsg = panel.posted.find((m) => m.type === 'models');
  const allEntries = modelsMsg.groups.flatMap((g) => g.items.map((i) => i.entry));
  assert.ok(!allEntries.some((e) => e.startsWith('antigravity:claude')));
  await panel.receive({ type: 'save', order: { simple: ['ollama:petit:1'], moyenne: ['codex'], difficile: ['claude:opus', 'antigravity:gemini-4-neon-high'] } });
  assert.deepEqual(settings['order.difficile'], ['claude:opus', 'antigravity:gemini-4-neon-high']);
  await commands['aiguilleur.composeOrder']();
  assert.equal(panels.length, 1);
  assert.equal(panel.revealed, 1);
});

test('fermer l’onglet sans enregistrer ne modifie rien ; le bouton du chat lance la commande', async () => {
  await chat({});
  panels.length = 0;
  await commands['aiguilleur.composeOrder']();
  panels[0].dispose();
  assert.equal(settings['order.simple'], undefined);
  await provider.onMessage({ type: 'compose' });
  assert.deepEqual(executed.slice(-1), ['aiguilleur.composeOrder']);
});

test('la liste de « agy models » est lue, sans sa ligne d’attente', () => {
  assert.deepEqual(P.parseAntigravityModels('Fetching available models...\ngemini-4-neon-high\tGemini Neon (High)\n'), ['gemini-4-neon-high']);
});

const FOLDER = { uri: { scheme: 'file', fsPath: '/projet' } };

async function agentChat(behaviour, changes = {}) {
  vscode.workspace.workspaceFolders = [FOLDER];
  A.askClaudeAgent = behaviour;
  return chat({ 'order.difficile': ['claude:opus', 'antigravity'], ...changes });
}
const soon = () => new Promise((r) => setImmediate(r));

test.afterEach(() => { delete vscode.workspace.workspaceFolders; delete vscode.workspace.isTrusted; });

test('avec un dossier approuvé, Claude agit en agent ; la demande passe par le chat', async () => {
  let answer;
  const c = await agentChat(async (o) => {
    answer = await o.onPermission({ kind: 'execute', title: 'rm x', rawInput: { command: 'rm x' } });
    return { text: 'fini', model: 'opus', agent: true, acted: false, changed: [] };
  }, { 'agent.level': 'prudent' });
  const running = c.ask();
  let request;
  while (!(request = c.posted.find((m) => m.type === 'permission'))) await soon();
  assert.equal(request.command, 'rm x');
  await provider.onMessage({ type: 'permission-answer', id: request.id, ok: true });
  await running;
  assert.equal(answer, true);
  assert.ok(!c.calls.includes('claude'), 'le chat simple ne doit pas être appelé');
});

test('Arrêter refuse la demande en attente', async () => {
  let answer;
  const c = await agentChat(async (o) => {
    answer = await o.onPermission({ kind: 'execute', rawInput: { command: 'rm x' } });
    throw Object.assign(new Error('Arrêté'), { kind: 'cancel' });
  });
  const running = c.ask();
  while (!c.posted.some((m) => m.type === 'permission')) await soon();
  await provider.onMessage({ type: 'stop' });
  await running;
  assert.equal(answer, false);
});

test('sans dossier approuvé : simple chat', async () => {
  const c = await agentChat(async () => { throw new Error('ne doit pas être appelé'); });
  vscode.workspace.isTrusted = false;
  await c.ask();
  assert.ok(c.calls.includes('claude'));
});

test('interrompu après des modifications : la question reste, avec les fichiers, sans relance', async () => {
  const c = await agentChat(async () => { throw Object.assign(new Error('panne'), { kind: 'error', acted: true, changed: ['a.txt'] }); });
  await c.ask();
  const items = c.posted.filter((m) => m.type === 'load').at(-1).items;
  assert.equal(items.length, 2);
  assert.deepEqual(items[1].changed, ['a.txt']);
  assert.ok(!c.calls.includes('antigravity'));
  const before = c.posted.length;
  await provider.onMessage({ type: 'retry' });
  assert.equal(c.posted.length, before);
});

test('le chat dit si l’agent est actif, et sinon pourquoi', async () => {
  const state = async (changes, setup) => {
    const c = await chat(changes); setup?.(); c.posted.length = 0;
    await commands['aiguilleur.refresh']();
    return c.posted.find((m) => m.type === 'quota').agent;
  };
  assert.deepEqual(await state({}), { state: 'nofolder' });
  const open = () => { vscode.workspace.workspaceFolders = [FOLDER]; };
  assert.deepEqual(await state({}, open), { state: 'active', folder: 'projet' });
  assert.deepEqual(await state({ 'claude.enabled': false }, open), { state: 'active', folder: 'projet' });
  const none = { 'claude.enabled': false, 'antigravity.enabled': false, 'codex.enabled': false, 'ollama.enabled': false };
  assert.deepEqual(await state(none, open), { state: 'disabled' });
  delete settings['codex.enabled'];
  assert.deepEqual(await state({}, () => { open(); vscode.workspace.isTrusted = false; }), { state: 'untrusted', folder: 'projet' });
});

test('« Approuver ce dossier » ouvre la gestion de la confiance de l’éditeur', async () => {
  await chat({});
  await provider.onMessage({ type: 'trust' });
  assert.deepEqual(executed.slice(-1), ['workbench.trust.manage']);
});

test('le panneau enregistre réflexion et permissions, et rien d’autre', async () => {
  const c = await chat({ reasoning: 'auto', 'agent.level': 'equilibre' });
  await provider.onMessage({ type: 'set', key: 'effort', value: 'xhigh' });
  await provider.onMessage({ type: 'set', key: 'level', value: 'prudent' });
  assert.equal(settings.reasoning, 'xhigh');
  assert.equal(settings['agent.level'], 'prudent');
  for (const [key, value] of [['level', 'tout'], ['claude.path', 'x'], ['__proto__', 'x']]) await provider.onMessage({ type: 'set', key, value });
  assert.equal(settings['agent.level'], 'prudent');
  assert.equal(settings['claude.path'], undefined);
  assert.deepEqual(c.posted.filter((m) => m.type === 'quota').at(-1).settings, { effort: 'xhigh', level: 'prudent', cost: 'equilibre' });
  delete settings.reasoning; delete settings['agent.level'];
});

test('chaque profil de coût mémorise son ordre et ne s’efface plus au changement de profil', async () => {
  const c = await chat({});
  const { presetOrder } = require('../src/compose');
  const all = { ollama: true, antigravity: true, codex: true, claude: true };
  // Passe sur Éco, puis modifie l'ordre de Éco dans l'éditeur : Éco reste sélectionné et mémorisé.
  await provider.onMessage({ type: 'preset', id: 'econome' });
  assert.equal(settings.cost, 'econome');
  assert.deepEqual(settings['order.simple'], presetOrder('econome', all).simple);
  assert.equal(c.posted.filter((m) => m.type === 'quota').at(-1).settings.cost, 'econome');

  panels.length = 0;
  await commands['aiguilleur.composeOrder']();
  const customEco = { simple: ['ollama:petit:1', 'claude:haiku'], moyenne: ['codex'], difficile: ['claude:sonnet', 'codex'] };
  await panels[0].receive({ type: 'save', cost: 'econome', order: customEco, profiles: { econome: customEco } });
  assert.equal(c.posted.filter((m) => m.type === 'quota').at(-1).settings.cost, 'econome');
  assert.deepEqual(settings['order.difficile'], customEco.difficile);

  // Bascule sur Max puis retour sur Éco : l'ordre personnalisé de Éco revient intact.
  await provider.onMessage({ type: 'preset', id: 'qualite' });
  assert.equal(c.posted.filter((m) => m.type === 'quota').at(-1).settings.cost, 'qualite');
  assert.deepEqual(settings['order.difficile'], presetOrder('qualite', all).difficile);

  await provider.onMessage({ type: 'preset', id: 'econome' });
  assert.equal(c.posted.filter((m) => m.type === 'quota').at(-1).settings.cost, 'econome');
  assert.deepEqual(settings['order.simple'], customEco.simple);
  assert.deepEqual(settings['order.difficile'], customEco.difficile);

  // Une retouche manuelle dans settings.json est aussi conservée quand on quitte le profil.
  settings['order.moyenne'] = ['claude:sonnet'];
  await provider.onMessage({ type: 'preset', id: 'qualite' });
  assert.deepEqual(settings.profiles.econome.moyenne, ['claude:sonnet']);
  await provider.onMessage({ type: 'preset', id: 'econome' });
  assert.deepEqual(settings['order.moyenne'], ['claude:sonnet']);

  // Un profil inconnu ne touche à rien et renvoie l'état courant.
  const before = settings['order.simple'];
  await provider.onMessage({ type: 'preset', id: 'inconnu' });
  assert.equal(settings['order.simple'], before);
  assert.equal(c.posted.filter((m) => m.type === 'quota').at(-1).settings.cost, 'econome');
});

test('reprise des réglages d’Antonin (ordre Éco sans aiguilleur.cost, niveau libre)', async () => {
  const { presetOrder } = require('../src/compose');
  const eco = presetOrder('econome', { ollama: true, antigravity: true, codex: true, claude: true });
  const origGetConfig = vscode.workspace.getConfiguration;
  // Simule VSCodium : get('cost') renvoie le défaut du schéma, mais inspect('cost').globalValue vaut undefined.
  vscode.workspace.getConfiguration = () => ({
    get: (k) => (k === 'cost' && settings[k] === undefined ? 'equilibre' : settings[k]),
    inspect: (k) => ({ defaultValue: k === 'cost' ? 'equilibre' : undefined, globalValue: settings[k] }),
    update: async (k, v) => { settings[k] = v; },
  });
  try {
    const c = await chat({
      'agent.level': 'libre',
      'order.simple': eco.simple,
      'order.moyenne': eco.moyenne,
      'order.difficile': eco.difficile,
    });
    await provider.onMessage({ type: 'ready' });
    assert.equal(c.posted.filter((m) => m.type === 'quota').at(-1).settings.cost, 'econome');
  } finally {
    vscode.workspace.getConfiguration = origGetConfig;
  }
});

test('une pièce déposée part avec la question ; après un échec, elle revient', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aig-ext-'));
  fs.writeFileSync(path.join(dir, 'note.txt'), 'contenu-joint');
  const c = await chat({ 'order.difficile': ['claude'] }, ['claude']);
  await provider.onMessage({ type: 'drop-uris', uris: [require('url').pathToFileURL(path.join(dir, 'note.txt')).href, 'https://exemple.test/x'] });
  assert.deepEqual(c.posted.filter((m) => m.type === 'pending').at(-1).files.map((f) => f.name), ['note.txt']);
  await c.ask();
  assert.equal(c.posted.filter((m) => m.type === 'pending').at(-1).files.length, 1);
  let sent;
  P.askClaude = async (args) => { sent = args.messages.at(-1).content; return { text: 'ok', model: 'faux' }; };
  await c.ask();
  assert.match(sent, /contenu-joint/);
  assert.equal(c.posted.filter((m) => m.type === 'pending').at(-1).files.length, 0);
});

test('dans un dossier approuvé, chaque IA passe par son agent, et la demande la nomme', async () => {
  for (const [provider, fn] of [['antigravity', 'askAntigravityAgent'], ['codex', 'askCodexAgent'], ['ollama', 'askOllamaAgent']]) {
    const c = await agentChat(async () => { throw new Error('pas Claude'); }, { 'order.difficile': [provider] });
    let seen;
    A[fn] = async (o) => { seen = o; await o.onPermission({ kind: 'execute', rawInput: { command: 'x' } }); return { text: 'ok', model: 'faux', agent: true }; };
    const running = c.ask();
    let request;
    while (!(request = c.posted.find((m) => m.type === 'permission'))) await soon();
    assert.equal(request.provider, provider);
    await provider_reply(request.id);
    await running;
    assert.equal(seen.root, '/projet');
  }
});
const provider_reply = (id) => provider.onMessage({ type: 'permission-answer', id, ok: false });

test('sans dossier, Codex répond en chat : tout ce qu’il demande est refusé', async () => {
  const c = await chat({ 'order.difficile': ['codex'] });
  let seen;
  A.askCodexAgent = async (o) => { seen = o; return { text: 'ok', model: 'faux' }; };
  await c.ask();
  assert.equal(seen.level, 'chat');
  assert.equal(await seen.onPermission({ kind: 'edit' }), false);
});

async function interrupted(changes = {}) {
  const c = await agentChat(async () => {
    throw Object.assign(new Error('panne'), { kind: 'error', acted: true, changed: ['a.txt'], actions: ['npm i : résultat inconnu'], text: 'début' });
  }, changes);
  await c.ask();
  const items = () => c.posted.filter((m) => m.type === 'load').at(-1).items;
  return { ...c, items, resume: (forced) => provider.onMessage({ type: 'continue', forced }) };
}

test('continuer : une autre IA reprend, au même niveau, avec ce qui a été fait', async () => {
  const c = await interrupted();
  let seen;
  A.askAntigravityAgent = async (o) => { seen = o.messages; return { text: 'fini', model: 'faux', agent: true }; };
  c.calls.length = 0;
  await c.resume('');
  const sent = seen.map((m) => m.content).join('\n');
  for (const part of ['question', 'début', 'a.txt', 'npm i : résultat inconnu', 'Claude Code', 'vérifier leur état réel']) assert.ok(sent.includes(part), part);
  assert.ok(!c.calls.includes('décision'), 'le niveau est repris, pas rejugé');
  const done = c.posted.filter((m) => m.type === 'done').at(-1).item;
  assert.deepEqual([done.provider, done.tier], ['antigravity', 'difficile']);
});

test('continuer en choisissant la même IA : elle est acceptée', async () => {
  const c = await interrupted();
  let again = false;
  A.askClaudeAgent = async () => { again = true; return { text: 'fini', model: 'opus', agent: true }; };
  await c.resume('claude');
  assert.ok(again);
});

test('continuer sans autre IA : un message, et la réponse interrompue reste', async () => {
  const c = await interrupted({ 'order.difficile': ['claude:opus'] });
  await c.resume('');
  const error = c.posted.filter((m) => m.type === 'error').at(-1);
  assert.match(error.text, /Aucune autre IA/);
  assert.equal(error.restore, undefined);
  assert.equal(c.items().length, 2);
  assert.ok(c.items()[1].interrupted);
});

test('continuer ne fait rien après une réponse normale', async () => {
  const c = await chat({});
  await c.ask();
  c.posted.length = 0;
  await provider.onMessage({ type: 'continue', forced: '' });
  assert.deepEqual(c.posted, []);
});

test('nouvelle conversation garde l’ancienne, qu’on peut reprendre avec son historique', async () => {
  const c = await chat({ 'order.difficile': ['antigravity'] });
  await c.ask();
  const first = provider.id;
  await commands['aiguilleur.newChat']();
  assert.deepEqual(provider.items, []);
  assert.deepEqual(provider.history.list().map((x) => x.id), [first]);
  provider.open(first);
  assert.equal(provider.items.length, 2);
  assert.equal(c.posted.filter((m) => m.type === 'load').at(-1).items.length, 2);
  await c.ask();
  assert.equal(provider.history.read(first).items.length, 4);
  provider.forget(first);
  assert.deepEqual(provider.history.list(), []);
  assert.deepEqual(provider.items, []);
});

test('nouvelle conversation pendant une réponse : la réponse arrêtée reste dans l’ancienne', async () => {
  await chat({ 'order.difficile': ['claude'] });
  let started;
  const running = new Promise((r) => { started = r; });
  A.askClaudeAgent = P.askClaude = ({ signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(Object.assign(new Error('arrêt'), { kind: 'cancel', acted: true, changed: ['a.txt'] })));
    started();
  });
  const asked = provider.onMessage({ type: 'ask', text: 'longue tâche' });
  await running;
  const old = provider.id;
  await commands['aiguilleur.newChat']();
  await asked;
  assert.deepEqual(provider.items, []);
  assert.equal(provider.history.read(old).items.at(-1).interrupted, true);
});

test('la conversation d’avant la 0.8.0 est reprise dans l’historique', async () => {
  const d = { chat: [{ role: 'user', text: 'ancienne' }] };
  await activate({ subscriptions: [], extensionUri: '/ext', secrets: { get: async () => 'clé' },
    globalState: { get: () => undefined, update: async () => {} },
    workspaceState: { get: (k) => d[k], update: async (k, v) => { d[k] = v; } },
    globalStorageUri: { fsPath: fs.mkdtempSync(path.join(os.tmpdir(), 'aiguilleur-')) } });
  assert.equal(d.chat, undefined);
  assert.deepEqual(provider.history.list().map((x) => x.title), ['ancienne']);
  assert.equal(d.conversation, provider.id);
});

// Une réponse que le test termine à la main : chaque appel attend dans « calls ».
async function held(changes = {}) {
  const c = await chat({ 'order.difficile': ['claude'], ...changes });
  const calls = [];
  P.askClaude = ({ messages, signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(Object.assign(new Error('arrêt'), { kind: 'cancel' })));
    calls.push({ messages, end: () => resolve({ text: 'ok', model: 'faux' }), fail: (extra) => reject(Object.assign(new Error('panne'), { kind: 'error', ...extra })) });
  });
  const send = (text) => provider.onMessage({ type: 'ask', text });
  const call = async (n) => { while (calls.length < n) await soon(); return calls[n - 1]; };
  const last = (type) => c.posted.filter((m) => m.type === type).at(-1);
  return { ...c, send, call, last };
}
const questions = () => provider.items.filter((i) => i.role === 'user').map((i) => i.text);

test('un message envoyé pendant une réponse attend, puis part seul', async () => {
  const c = await held();
  const running = c.send('une');
  await c.call(1);
  await c.send('deux');
  await c.send('trois');
  assert.deepEqual(c.last('queue').items.map((q) => q.text), ['deux', 'trois']);
  assert.deepEqual(questions(), ['une']);
  (await c.call(1)).end();
  (await c.call(2)).end();
  (await c.call(3)).end();
  await running;
  assert.deepEqual(questions(), ['une', 'deux', 'trois']);
  assert.equal(provider.items.length, 6);
  assert.deepEqual(c.last('queue').items, []);
  assert.deepEqual(c.posted.filter((m) => m.type === 'user').map((m) => m.item.text), ['une', 'deux', 'trois']);
});

test('arrêter envoie le message en attente, qui garde la question arrêtée en contexte', async () => {
  const c = await held();
  const running = c.send('une');
  await c.call(1);
  await c.send('deux');
  await provider.onMessage({ type: 'stop' });
  const next = await c.call(2);
  const sent = next.messages.map((m) => m.content).join('\n');
  assert.match(sent, /une[\s\S]*arrêtée par l’utilisateur[\s\S]*deux/);
  next.end();
  await running;
  assert.ok(provider.items[0].cancelled);
  assert.equal(c.last('error'), undefined);
});

test('après une panne, la file n’est pas envoyée : elle revient dans le champ', async () => {
  const c = await held();
  const running = c.send('une');
  await c.call(1);
  await c.send('deux');
  (await c.call(1)).fail();
  await running;
  assert.deepEqual(c.last('error').restore, { text: 'une\n\ndeux', force: true });
  assert.deepEqual(provider.items, []);
  assert.deepEqual(provider.queue, []);
});

test('panne après des modifications : la file revient aussi, la question reste', async () => {
  vscode.workspace.workspaceFolders = [FOLDER];
  const c = await held();
  let fail;
  A.askClaudeAgent = () => new Promise((_, reject) => { fail = () => reject(Object.assign(new Error('panne'), { kind: 'error', acted: true, changed: ['a.txt'] })); });
  const running = c.send('une');
  while (!fail) await soon();
  await c.send('deux');
  fail();
  await running;
  assert.equal(c.last('restore').text, 'deux');
  assert.deepEqual(questions(), ['une']);
});

test('un message en attente se reprend ; « Nouvelle conversation » vide la file', async () => {
  const c = await held();
  const running = c.send('une');
  await c.call(1);
  await c.send('deux');
  await provider.onMessage({ type: 'unqueue', id: c.last('queue').items[0].id });
  assert.equal(c.last('restore').text, 'deux');
  assert.deepEqual(c.last('queue').items, []);
  await c.send('trois');
  await commands['aiguilleur.newChat']();
  await running;
  assert.deepEqual(provider.items, []);
  assert.deepEqual(provider.queue, []);
});

test('le juge voit la fin de la réponse précédente avec un message court, pas avec un long', async () => {
  const c = await chat({});
  const seen = [];
  P.decideTier = async (q) => { seen.push(q); return { tier: 'simple', reasons: ['jugée'], usage: { input: 1, output: 0 } }; };
  for (const text of ['range mes notes', 'oui', 'oui', 'et pour l’autre fichier ?', 'x'.repeat(200)]) await provider.onMessage({ type: 'ask', text });
  assert.equal(seen[0].previousAnswer, undefined);
  assert.equal(seen[2].previousAnswer, 'ok');
  assert.equal(seen[2].previousQuestion, 'range mes notes');
  assert.equal(seen[3].previousAnswer, 'ok');
  assert.equal(seen[4].previousAnswer, undefined);
  assert.ok(c.calls.length);
});
