'use strict';
// Charge l'extension avec un faux VSCodium et de faux services, pour compter les appels réels.
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const Module = require('module');

const settings = {}, commands = {}, executed = [], panels = [], warned = [], informed = [];
let provider, press; // press : le bouton « cliqué » dans les notifications
const vscode = {
  workspace: {
    getConfiguration: () => ({ get: (k) => settings[k], update: async (k, v) => { settings[k] = v; } }),
    fs: { createDirectory: async () => {} },
    onDidChangeConfiguration: () => ({}),
  },
  window: {
    registerWebviewViewProvider: (_, p) => { provider = p; return {}; }, showWarningMessage: (text) => { warned.push(text); },
    showInformationMessage: async (text, ...choices) => { informed.push(text); return choices.includes(press) ? press : undefined; },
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
  const calls = [], balances = [];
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
    ollamaSees: async (model) => model === 'voit:1',
    ollamaBalance: async (key) => { balances.push(key); return { included: { session: { remaining_percent: 95.5 }, weekly: { remaining_percent: 90 } }, purchased: { balance_usd: 0 } }; },
  });
  const state = () => { const d = { 'aiguilleur.accueil': true }; return { get: (k) => d[k], update: async (k, v) => { d[k] = v; } }; };
  // Aucun agent réel : chacun est remplacé, sauf celui que le test fournit.
  Object.assign(A, { eraseSessions: async () => [], antigravityContextSize: async () => 1048576, askCodexAgent: fake('codex'), askAntigravityAgent: fake('antigravity'), askOllamaAgent: fake('ollama'), listCodexModels: async () => [{ id: 'codex-1' }] });
  await activate({ subscriptions: [], globalState: state(), workspaceState: state(), globalStorageUri: { fsPath: fs.mkdtempSync(path.join(os.tmpdir(), 'aiguilleur-')) }, extensionUri: '/ext', secrets: { get: async () => 'clé' } });
  const posted = [];
  provider.view = { webview: { postMessage: (m) => posted.push(m) } };
  return { calls, balances, asked, posted, ask: (forced) => provider.onMessage({ type: 'ask', text: 'question', forced }) };
}

test('le quota d’Ollama est lu sur le compte avec la clé, et pas du tout si Ollama est désactivé', async () => {
  const c = await chat({});
  await provider.refresh();
  assert.deepEqual(c.balances, ['clé']);
  const s = c.posted.filter((m) => m.type === 'quota').at(-1).status.ollama;
  assert.deepEqual([s.periods.session.remaining, s.periods.week.remaining], [0.955, 0.9]);
  const off = await chat({ 'ollama.enabled': false });
  await provider.refresh();
  assert.deepEqual(off.balances, []);
});

test('Ollama désactivé : ni réponse, ni modèle de décision', async () => {
  const c = await chat({ 'ollama.enabled': false, 'order.moyenne': ['ollama', 'claude'] });
  await c.ask();
  assert.ok(!c.calls.includes('ollama'));
  assert.ok(!c.calls.includes('décision'));
  assert.ok(c.calls.includes('claude'));
});

test('modèle de décision pris ailleurs : utilisé même sans Ollama ; muet, les règles jugent et c’est dit', async () => {
  const orig = global.fetch, sent = [];
  let word = 'simple';
  global.fetch = async (url, init) => { sent.push([url, JSON.parse(init.body).model]); return { ok: true, json: async () => ({ choices: [{ message: { content: word } }] }) }; };
  try {
    const c = await chat({ 'ollama.enabled': false, 'decision.mode': 'adresse', 'decision.url': 'https://api.exemple.com/v1', 'decision.customModel': 'juge', 'order.simple': ['claude'], 'order.moyenne': ['codex'] });
    const last = () => c.posted.filter((m) => m.type === 'done').at(-1).item;
    await c.ask('');
    assert.deepEqual(sent, [['https://api.exemple.com/v1/chat/completions', 'juge']]);
    assert.deepEqual([last().tier, last().reasons], ['simple', ['jugée par juge']]);
    assert.ok(!c.calls.includes('décision'));
    word = 'Bonjour';
    await c.ask('');
    assert.match(last().reasons.join(), /règles locales, modèle de décision indisponible : juge n’a pas répondu/);
  } finally { global.fetch = orig; Object.assign(settings, { 'decision.url': undefined, 'decision.customModel': undefined }); }
});

test('retour sur « Auto » après une IA imposée : le modèle de décision juge à nouveau', async () => {
  const c = await chat({ 'order.difficile': ['codex'] });
  const judged = () => c.calls.filter((n) => n === 'décision').length;
  const reasons = () => c.posted.filter((m) => m.type === 'done').at(-1).item.reasons;
  await c.ask('');
  assert.equal(judged(), 1);
  // Imposée deux fois : le juge n'est pas appelé, et n'est pas perdu pour la suite.
  await c.ask('claude');
  await c.ask('claude');
  assert.equal(judged(), 1);
  assert.deepEqual(reasons(), ['choix manuel']);
  await c.ask('');
  assert.equal(judged(), 2);
  assert.deepEqual(reasons(), ['jugée']);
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

test('le modèle réglé pour Antigravity sert aux entrées sans modèle, Claude compris', async () => {
  const c = await chat({ 'order.difficile': ['antigravity'], 'antigravity.model': 'claude-opus-5-5-high' });
  await c.ask();
  assert.deepEqual(c.asked, ['claude-opus-5-5-high']);
});

test('le modèle choisi dans le panneau est demandé, même après une attente ; sans IA imposée, il est ignoré', async () => {
  const c = await chat({ 'order.difficile': ['claude:opus'] });
  await provider.onMessage({ type: 'ask', text: 'question', forced: 'ollama', model: 'petit:1' });
  await provider.onMessage({ type: 'ask', text: 'question', forced: '', model: 'petit:1' });
  const first = provider.onMessage({ type: 'ask', text: 'question', forced: 'claude', model: 'haiku' });
  await provider.onMessage({ type: 'ask', text: 'question', forced: 'claude', model: 'sonnet' });
  await first;
  assert.deepEqual(c.asked, ['petit:1', 'opus', 'haiku', 'sonnet']);
});

test('le menu des modèles n’interroge que l’IA choisie, une fois, et seulement si elle est activée', async () => {
  const c = await chat({ 'codex.enabled': false });
  let asked = 0;
  P.listOllamaModels = async () => { throw new Error('ne doit pas être appelé'); };
  P.listAntigravityModels = async () => { asked += 1; return ['gemini-4-neon-low', 'gemini-4-neon-high', 'claude-opus-5-5-high']; };
  const models = async (p) => { await provider.onMessage({ type: 'models', provider: p }); return c.posted.at(-1); };
  assert.deepEqual(await models('antigravity'), { type: 'models', provider: 'antigravity', models: ['gemini-4-neon', 'claude-opus-5-5'] });
  await models('antigravity');
  assert.equal(asked, 1);
  assert.deepEqual((await models('codex')).models, []);
  assert.deepEqual((await models('inconnue')).models, []);
  settings['codex.enabled'] = true;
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
  assert.ok(allEntries.includes('antigravity:claude-opus-5-5'));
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
    answer = await o.onPermission({ kind: 'execute', title: 'rm x', rawInput: { command: 'rm x', description: 'Efface  x' } });
    return { text: 'fini', model: 'opus', agent: true, acted: false, changed: [] };
  }, { 'agent.level': 'prudent' });
  const running = c.ask();
  let request;
  while (!(request = c.posted.find((m) => m.type === 'permission'))) await soon();
  assert.deepEqual([request.command, request.phrase], ['rm x', 'Efface x']);
  await provider.onMessage({ type: 'permission-answer', id: request.id, ok: true });
  await running;
  assert.equal(answer, true);
  assert.ok(!c.calls.includes('claude'), 'le chat simple ne doit pas être appelé');
});

test('« pour cette conversation » : la même commande ne redemande plus, une autre si, une autre conversation aussi', async () => {
  const seen = [], demand = (o, command) => o.onPermission({ kind: 'execute', rawInput: { command } });
  const c = await agentChat(async (o) => {
    seen.push(await demand(o, 'npm run package'), await demand(o, 'npm run package'), await demand(o, 'rm x'));
    return { text: 'fini', model: 'opus', agent: true };
  });
  const requests = () => c.posted.filter((m) => m.type === 'permission');
  const reply = async (n, answer) => { while (requests().length < n) await soon(); await provider.onMessage({ type: 'permission-answer', id: requests()[n - 1].id, ...answer }); };
  const first = c.ask();
  await reply(1, { ok: true, always: true });
  await reply(2, { ok: false, always: true });
  await first;
  assert.deepEqual(seen, [true, true, false]);
  assert.deepEqual(requests().map((m) => [m.command, m.repeat]), [['npm run package', true], ['rm x', true]]);
  assert.equal(provider.current.grants.size, 1, 'un refus ne se retient pas');
  later();
  const second = c.ask();
  await reply(3, { ok: false });
  assert.equal(requests()[2].command, 'npm run package');
  await reply(4, { ok: false });
  await reply(5, { ok: false });
  await second;
});

test('le juge du mode libre : sans danger, passe ; sinon ou en panne, demande ; jamais pour Claude, ni un envoi forcé, ni un outil MCP', async () => {
  const R = require('../src/review'), real = R.review, judged = [], seen = [];
  const verdicts = { 'npm test': { allow: true }, 'rm notes.md': { allow: false, reason: 'efface un fichier' } };
  R.review = async (o) => { judged.push(o); if (!verdicts[o.action.command]) throw new Error('panne'); return verdicts[o.action.command]; };
  const calls = [...['npm test', 'rm notes.md', 'autre', 'git push --force', 'cat ~/.ssh/id'].map((command) => ({ kind: 'execute', rawInput: { command } })), { kind: 'other', title: 'mcp__x__efface', rawInput: {} }];
  const work = async (o) => { for (const call of calls) seen.push(await o.onPermission(call)); return { text: 'fini', model: 'm', agent: true }; };
  try {
    for (const [provider, expected, count] of [['ollama', [true, false, false, false, false, false], 3], ['claude', [false, false, false, false, false, false], 0]]) {
      judged.length = seen.length = 0;
      const c = await agentChat(work, { 'order.difficile': [provider], 'agent.level': 'libre', 'agent.reviewModel': 'juge:1' });
      A.askOllamaAgent = work;
      const running = c.ask(), done = new Set();
      let over = false;
      running.then(() => { over = true; });
      while (!over) {
        for (const m of c.posted.filter((x) => x.type === 'permission' && !done.has(x.id))) { done.add(m.id); if (m.command === 'rm notes.md' && provider === 'ollama') assert.equal(m.reason, 'efface un fichier'); await provider_reply(m.id); }
        await soon();
      }
      assert.deepEqual([seen, judged.length], [expected, count], provider);
    }
  } finally { R.review = real; delete settings['agent.reviewModel']; delete settings['agent.level']; }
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

// Une réponse type : du texte, une action, du texte, une commande demandée, un sous-agent, une action cachée, la fin.
const story = async (o, end) => {
  o.onText('Je regarde.');
  o.onTool({ id: 'a', kind: 'read', title: 'Lit a.js', status: 'pending' });
  o.onText('\n\nJe lance.');
  o.onTool({ id: 'a', kind: 'read', title: 'Lit a.js', status: 'completed' });
  o.onTool({ id: 'b', kind: 'execute', title: 'Efface x', command: 'rm x', status: 'pending' });
  const ok = await o.onPermission({ toolCallId: 'b', kind: 'execute', rawInput: { command: 'rm x' } });
  o.onTool({ id: 'b', kind: 'execute', title: 'Efface x', command: 'rm x', status: ok ? 'completed' : 'failed' });
  o.onSubagent({ id: 's', objectif: 'Relire', state: 'done' });
  o.onTool({ id: 'h', kind: 'other', title: 'Agent', hidden: true });
  o.onText('\n\nFini.');
  return end();
};
const TEXT = 'Je regarde.\n\nJe lance.\n\nFini.';
const answerAsk = async (c, ok) => { while (!c.posted.some((m) => m.type === 'permission')) await soon(); await provider.onMessage({ type: 'permission-answer', id: c.posted.find((m) => m.type === 'permission').id, ok }); };
const placed = (item) => item.steps.map((s) => [item.text.slice(0, s.at), s.title, s.answer, s.fate]);

test('chaque action garde sa place dans le texte, avec ta réponse, une fois la réponse finie', async () => {
  const c = await agentChat((o) => story(o, () => ({ text: TEXT, model: 'opus', agent: true, acted: true })));
  const running = c.ask();
  await answerAsk(c, true);
  await running;
  const item = c.posted.filter((m) => m.type === 'done').at(-1).item;
  assert.deepEqual(placed(item), [['Je regarde.', 'Lit a.js', undefined, undefined], ['Je regarde.\n\nJe lance.', 'Efface x', 'autorisé par toi', undefined]]);
  assert.equal(item.subs[0].at, 'Je regarde.\n\nJe lance.'.length);
  assert.ok(item.subs[0].n > item.steps[1].n, 'le sous-agent vient après la commande');
  assert.equal(provider.history.read(provider.current.id).items.at(-1).steps.length, 2, 'gardé sur le disque');
});

test('interrompue, la réponse garde ses actions à leur place, avec leur sort ; arrêter n’est pas un refus', async () => {
  const c = await agentChat((o) => story(o, () => { throw Object.assign(new Error('panne'), { kind: 'error', acted: true, text: TEXT, actions: ['rm x : refusé'], steps: [{ id: 'b', fate: 'refusé' }] }); }));
  let running = c.ask();
  await answerAsk(c, false);
  await running;
  const item = c.posted.filter((m) => m.type === 'load').at(-1).items.at(-1);
  assert.ok(item.interrupted);
  assert.deepEqual(placed(item).at(-1), ['Je regarde.\n\nJe lance.', 'Efface x', 'refusé par toi', 'refusé']);
  const d = await agentChat((o) => story(o, () => { throw Object.assign(new Error('Arrêté'), { kind: 'cancel', acted: true, text: TEXT, steps: [] }); }));
  running = d.ask();
  while (!d.posted.some((m) => m.type === 'permission')) await soon();
  await provider.onMessage({ type: 'stop' });
  await running;
  assert.equal(d.posted.filter((m) => m.type === 'load').at(-1).items.at(-1).steps.at(-1).answer, undefined);
});

test('revenir sur une réponse en cours rejoue le texte et les actions dans l’ordre', async () => {
  const c = await agentChat((o) => story(o, () => ({ text: TEXT, model: 'opus', agent: true })));
  const running = c.ask();
  while (!c.posted.some((m) => m.type === 'permission')) await soon();
  c.posted.length = 0;
  provider.current.show();
  const seen = c.posted.filter((m) => ['text', 'tool', 'permission'].includes(m.type)).map((m) => (m.type === 'text' ? m.text : m.type === 'tool' ? m.title : 'accord'));
  assert.deepEqual(seen, ['Je regarde.', 'Lit a.js', '\n\nJe lance.', 'Efface x', 'accord']);
  await answerAsk(c, true);
  await running;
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

test('une image jointe part vers un modèle d’Ollama qui voit ; sinon vers l’IA suivante', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aig-img-'));
  fs.writeFileSync(path.join(dir, 'x.png'), 'abc');
  const drop = () => provider.onMessage({ type: 'drop-uris', uris: [require('url').pathToFileURL(path.join(dir, 'x.png')).href] });
  for (const [model, calls] of [['voit:1', ['ollama']], ['aveugle:1', ['codex']]]) {
    const c = await chat({ 'order.difficile': [`ollama:${model}`, 'codex'] });
    let media;
    const spy = (fn) => async (args) => { media = args.media; return fn(args); };
    P.askOllama = spy(P.askOllama);
    A.askCodexAgent = spy(A.askCodexAgent);
    await drop();
    await c.ask();
    assert.deepEqual(c.calls.filter((x) => ['ollama', 'codex', 'claude'].includes(x)), calls);
    assert.deepEqual(media.map((m) => [m.mime, m.data]), [['image/png', Buffer.from('abc').toString('base64')]]);
  }
});

test('Clef reçoit le nom et le contenu des pièces ; un autre service, le type et la taille seulement', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aig-juge-'));
  fs.writeFileSync(path.join(dir, 'note.txt'), 'contenu-joint');
  const drop = () => provider.onMessage({ type: 'drop-uris', uris: [require('url').pathToFileURL(path.join(dir, 'note.txt')).href] });
  const c = await chat({});
  let seen;
  P.decideTier = async (q) => { seen = q; return { tier: 'simple', reasons: ['jugée'], usage: { input: 1, output: 0 } }; };
  await drop();
  await c.ask();
  assert.deepEqual(seen.attachments, [{ type: 'txt', size: '13 characters', pages: undefined, name: 'note.txt', content: 'contenu-joint' }]);
  const orig = global.fetch;
  let body;
  global.fetch = async (_, init) => { body = init.body; return { ok: true, json: async () => ({ choices: [{ message: { content: 'simple' } }] }) }; };
  try {
    const other = await chat({ 'decision.mode': 'adresse', 'decision.url': 'https://api.exemple.com/v1', 'decision.customModel': 'juge' });
    await drop();
    await other.ask();
    assert.match(body, /13 characters/);
    assert.doesNotMatch(body, /contenu-joint|note\.txt/);
  } finally { global.fetch = orig; Object.assign(settings, { 'decision.url': undefined, 'decision.customModel': undefined }); }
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
  const first = provider.current.id;
  await commands['aiguilleur.newChat']();
  assert.deepEqual(provider.current.items, []);
  assert.deepEqual(provider.history.list().map((x) => x.id), [first]);
  provider.open(first);
  assert.equal(provider.current.items.length, 2);
  assert.equal(c.posted.filter((m) => m.type === 'load').at(-1).items.length, 2);
  await c.ask();
  assert.equal(provider.history.read(first).items.length, 4);
  provider.forget(first);
  assert.deepEqual(provider.history.list(), []);
  assert.deepEqual(provider.current.items, []);
});

test('la conversation d’avant la 0.8.0 est reprise dans l’historique', async () => {
  const d = { chat: [{ role: 'user', text: 'ancienne' }] };
  await activate({ subscriptions: [], extensionUri: '/ext', secrets: { get: async () => 'clé' },
    globalState: { get: () => undefined, update: async () => {} },
    workspaceState: { get: (k) => d[k], update: async (k, v) => { d[k] = v; } },
    globalStorageUri: { fsPath: fs.mkdtempSync(path.join(os.tmpdir(), 'aiguilleur-')) } });
  assert.equal(d.chat, undefined);
  assert.deepEqual(provider.history.list().map((x) => x.title), ['ancienne']);
  assert.equal(d.conversation, provider.current.id);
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
const questions = () => provider.current.items.filter((i) => i.role === 'user').map((i) => i.text);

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
  assert.equal(provider.current.items.length, 6);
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
  assert.ok(provider.current.items[0].cancelled);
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
  assert.deepEqual(provider.current.items, []);
  assert.deepEqual(provider.current.queue, []);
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

test('un message en attente se reprend', async () => {
  const c = await held();
  const running = c.send('une');
  await c.call(1);
  await c.send('deux');
  await provider.onMessage({ type: 'unqueue', id: c.last('queue').items[0].id });
  assert.equal(c.last('restore').text, 'deux');
  assert.deepEqual(c.last('queue').items, []);
  (await c.call(1)).end();
  await running;
  assert.deepEqual(questions(), ['une']);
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

// Plusieurs conversations : chacune a sa réponse, une seule est affichée.
const fresh = () => { warned.length = 0; informed.length = 0; press = undefined; };
const later = () => commands['aiguilleur.newChat']();

test('« + » pendant une réponse : elle continue derrière, et se retrouve dans l’historique', async () => {
  fresh();
  const c = await held();
  const first = c.send('une');
  await c.call(1);
  const a = provider.current.id;
  later();
  assert.deepEqual(provider.current.items, []);
  assert.equal(c.last('load').busy, false);
  const second = c.send('deux');
  await c.call(2);
  assert.deepEqual(provider.list().map((x) => [x.title, x.working]).sort(), [['deux', true], ['une', true]]);
  const before = c.posted.length;
  (await c.call(1)).end();
  await first;
  assert.ok(!c.posted.slice(before).some((m) => m.type === 'done'), 'la réponse cachée ne s’affiche pas ici');
  assert.equal(provider.view.badge.value, 1);
  assert.deepEqual(provider.list().map((x) => [x.title, !!x.working, !!x.unread]), [['deux', true, false], ['une', false, true]]);
  provider.open(a);
  assert.equal(c.last('load').items.length, 2);
  assert.equal(provider.view.badge, undefined);
  assert.deepEqual(provider.list().map((x) => [x.title, !!x.working, !!x.unread]), [['deux', true, false], ['une', false, false]]);
  (await c.call(2)).end();
  await second;
  assert.deepEqual(provider.list().map((x) => [x.title, !!x.unread]), [['deux', true], ['une', false]]);
});

test('dans l’historique, les non lues remontent devant les conversations déjà lues, derrière celles en cours', async () => {
  fresh();
  const c = await held();
  const first = c.send('non-lue');
  await c.call(1);
  later();
  (await c.call(1)).end();
  await first;
  await new Promise((r) => setTimeout(r, 5));
  const second = c.send('lue-recente');
  (await c.call(2)).end();
  await second;
  later();
  const third = c.send('en-cours');
  await c.call(3);
  assert.deepEqual(provider.list().map((x) => [x.title, !!x.working, !!x.unread]), [
    ['en-cours', true, false],
    ['non-lue', false, true],
    ['lue-recente', false, false],
  ]);
  (await c.call(3)).end();
  await third;
});

test('panneau fermé pendant la réponse : le rouvrir la montre, donc elle n’est plus « non lue »', async () => {
  fresh();
  const c = await held();
  const running = c.send('une');
  await c.call(1);
  const view = provider.view;
  provider.view = undefined; // ce que fait la fermeture du panneau
  (await c.call(1)).end();
  await running;
  assert.equal(provider.list()[0].unread, true);
  provider.view = view;
  await provider.onMessage({ type: 'ready' });
  assert.equal(provider.list()[0].unread, undefined);
  assert.equal(provider.view.badge, undefined);
});

test('revenir sur une réponse en cours la montre là où elle en est, avec sa file ; ■ n’arrête qu’elle', async () => {
  fresh();
  const c = await held();
  let say;
  const claude = P.askClaude;
  P.askClaude = (o) => { say = o.onText; return claude(o); };
  const first = c.send('une');
  await c.call(1);
  const a = provider.current.id, sayFirst = say;
  await c.send('suite');
  sayFirst('Bon');
  later();
  const second = c.send('deux');
  await c.call(2);
  sayFirst('jour');
  c.posted.length = 0;
  provider.open(a);
  assert.equal(c.last('load').busy, true);
  assert.equal(c.last('text').text, 'Bonjour');
  assert.deepEqual(c.last('queue').items.map((q) => q.text), ['suite']);
  await provider.onMessage({ type: 'unqueue', id: c.last('queue').items[0].id });
  await provider.onMessage({ type: 'stop', conv: a });
  await first;
  assert.equal(provider.list().filter((x) => x.working).length, 1);
  (await c.call(2)).end();
  await second;
});

test('la quatrième réponse attend une place, et peut être arrêtée avant', async () => {
  fresh();
  const c = await held();
  const running = [];
  for (const text of ['un', 'deux', 'trois']) { running.push(c.send(text)); await c.call(running.length); later(); }
  const fourth = c.send('quatre');
  for (let i = 0; i < 5; i += 1) await soon();
  assert.ok(c.last('slot'));
  assert.equal(provider.list().filter((x) => x.working).length, 3);
  await provider.onMessage({ type: 'stop' });
  await fourth;
  assert.equal(c.last('error').restore.text, 'quatre');
  const again = c.send('quatre');
  (await c.call(1)).end();
  (await c.call(4)).end();
  await again;
  assert.equal(c.last('done').item.text, 'ok');
  (await c.call(2)).end(); (await c.call(3)).end();
  await Promise.all(running);
  assert.equal(provider.slots.free.length, 3);
});

test('une panne derrière : la question n’est pas perdue', async () => {
  fresh();
  const c = await held();
  const first = c.send('une');
  await c.call(1);
  const a = provider.current.id;
  later();
  (await c.call(1)).fail();
  await first;
  assert.deepEqual(provider.list().map((x) => x.title), ['une']);
  assert.equal(provider.view.badge.value, 1);
  provider.open(a);
  assert.deepEqual(c.last('error').restore, { text: 'une', force: true });
});

test('un accord attendu derrière : pastille, une notification, et « Ouvrir » y mène', async () => {
  fresh();
  const seen = [];
  const c = await agentChat(async (o) => {
    seen.push(await o.onPermission({ kind: 'execute', rawInput: { command: 'rm x' } }));
    return { text: 'fini', model: 'opus', agent: true };
  });
  const running = c.ask();
  const a = provider.current.id;
  press = 'Ouvrir';
  later();
  while (!informed.length) await soon();
  await soon();
  assert.match(informed[0], /« question » attend ton accord/);
  assert.equal(informed.length, 1);
  assert.equal(provider.current.id, a);
  assert.equal(provider.view.badge, undefined);
  const request = c.posted.filter((m) => m.type === 'permission').at(-1);
  await provider.onMessage({ type: 'permission-answer', id: request.id, ok: true });
  await running;
  assert.deepEqual(seen, [true]);
});

test('le même fichier modifié par deux conversations en cours : prévenu une fois, et noté dans les réponses', async () => {
  fresh();
  const work = [];
  const c = await agentChat((o) => new Promise((resolve) => { work.push({ change: o.onChange, end: () => resolve({ text: 'fini', model: 'opus', agent: true, acted: true, changed: ['notes/a.md'] }) }); }));
  const first = c.ask();
  while (work.length < 1) await soon();
  const a = provider.current;
  later();
  const second = c.ask();
  while (work.length < 2) await soon();
  work[0].change(['notes/a.md']);
  work[1].change(['b.md']);
  assert.equal(warned.length, 0);
  work[1].change(['b.md', 'notes/a.md']);
  work[0].change(['notes/a.md']);
  assert.equal(warned.length, 1);
  assert.match(warned[0], /a\.md/);
  work[0].end(); work[1].end();
  await Promise.all([first, second]);
  for (const conv of [a, provider.current]) assert.match(conv.items.at(-1).notes.join(), /aussi été modifié/);
});

test('chaque conversation a son dossier de réglages, retrouvé à la question suivante', async () => {
  fresh();
  const work = [];
  const c = await agentChat(async () => {}, { 'order.difficile': ['antigravity'] });
  A.askAntigravityAgent = (o) => new Promise((resolve) => { work.push({ home: path.relative(provider.store, o.home), end: () => resolve({ text: 'ok', model: 'faux', agent: true }) }); });
  const first = c.ask();
  while (work.length < 1) await soon();
  const a = provider.current.id;
  later();
  const second = c.ask();
  while (work.length < 2) await soon();
  const b = provider.current.id;
  for (const w of work) w.end();
  await Promise.all([first, second]);
  provider.open(a);
  const third = c.ask();
  while (work.length < 3) await soon();
  work[2].end();
  await third;
  assert.deepEqual(work.map((w) => w.home), [a, b, a].map((id) => path.join('sessions', id, 'antigravity')));
});

test('supprimer une conversation en cours est refusé', async () => {
  fresh();
  const c = await held();
  const running = c.send('une');
  await c.call(1);
  const a = provider.current.id;
  provider.forget(a);
  assert.match(informed[0], /arrête-la avant/);
  (await c.call(1)).end();
  await running;
  provider.forget(a);
  assert.deepEqual(provider.list(), []);
});

test('quitter une conversation vide emporte la question commencée et ses pièces', async () => {
  fresh();
  const c = await chat({ 'order.difficile': ['claude'] });
  await c.ask();
  const a = provider.current.id;
  later();
  await provider.onMessage({ type: 'drop', files: [{ name: 'n.txt', data: Buffer.from('x').toString('base64') }] });
  provider.open(a);
  assert.equal(c.posted.filter((m) => m.type === 'load').at(-1).carry, true);
  assert.deepEqual(c.posted.filter((m) => m.type === 'pending').at(-1).files.map((f) => f.name), ['n.txt']);
});

// Deux IA qui gardent leur session : chaque appel note ce qu'il a reçu.
async function withSessions(changes = {}) {
  const seen = [];
  const agent = (name) => async (o) => {
    const id = o.resume?.id || `${name}-${seen.length}`;
    if (!o.resume) o.onSession(id);
    seen.push({ name, resume: o.resume?.id, missed: o.resume?.messages.map((m) => m.content), all: o.messages.map((m) => m.content), delegation: o.delegation?.name });
    return { text: `réponse ${seen.length}`, model: name, agent: true, session: id, resumed: !!o.resume, context: { used: 1000, size: 200000 }, report: { read: ['lu.md'], actions: ['npm test : fait'] } };
  };
  const c = await agentChat(agent('claude'), changes);
  A.askCodexAgent = agent('codex');
  return { ...c, seen, send: (text, forced) => provider.onMessage({ type: 'ask', text, forced }) };
}

test('la même IA reprend sa session ; après une autre, elle reçoit ce qu’elle a manqué', async () => {
  const c = await withSessions();
  await c.send('un', 'claude');
  await c.send('deux', 'claude');
  assert.equal(c.seen[1].resume, 'claude-0');
  assert.deepEqual(c.seen[1].missed, ['deux']);
  await c.send('trois', 'codex');
  assert.equal(c.seen[2].resume, undefined);
  assert.match(c.seen[2].all.join('\n'), /un[\s\S]*Fichiers lus par l'agent : lu\.md[\s\S]*npm test : fait/);
  await c.send('quatre', 'claude');
  assert.equal(c.seen[3].resume, 'claude-0');
  assert.equal(c.seen[3].missed.length, 3);
  assert.match(c.seen[3].missed.join('\n'), /^trois[\s\S]*réponse 3[\s\S]*quatre$/);
});

test('les sessions survivent à la fermeture, et s’effacent avec la conversation', async () => {
  const c = await withSessions(), erased = [];
  A.eraseSessions = async (o) => { erased.push([o.provider, o.ids]); return []; };
  await c.send('un', 'claude');
  const id = provider.current.id;
  later();
  provider.open(id);
  await c.send('deux', 'claude');
  assert.equal(c.seen[1].resume, 'claude-0');
  await c.send('trois', 'codex');
  const dir = provider.sessionsDir(id);
  fs.mkdirSync(dir, { recursive: true });
  provider.forget(id);
  while (erased.length < 2) await soon();
  assert.deepEqual(erased, [['claude', ['claude-0']], ['codex', ['codex-2']]]);
  assert.ok(!fs.existsSync(dir));
});

test('réponse relancée : session neuve, car l’ancienne a vu la réponse écartée', async () => {
  const c = await withSessions();
  await c.send('un', 'claude');
  await provider.onMessage({ type: 'retry' });
  assert.equal(c.seen[1].resume, undefined);
});

test('une session presque pleine continue ; elle ne se ferme que sur demande confirmée', async () => {
  const c = await withSessions(), warn = vscode.window.showWarningMessage;
  const working = A.askClaudeAgent;
  A.askClaudeAgent = async (o) => ({ ...await working(o), context: { used: 199000, size: 200000 } });
  try {
    await c.send('un', 'claude');
    await c.send('deux', 'claude');
    assert.equal(c.seen[1].resume, 'claude-0');
    vscode.window.showWarningMessage = async () => undefined;
    await provider.onMessage({ type: 'end-session' });
    await c.send('trois', 'claude');
    assert.equal(c.seen[2].resume, 'claude-0', 'annulé : rien ne change');
    vscode.window.showWarningMessage = async (_, options, yes) => yes;
    await provider.onMessage({ type: 'end-session' });
    assert.equal(c.posted.filter((m) => m.type === 'load').at(-1).items.at(-1).ended, true);
    await c.send('quatre', 'claude');
    assert.equal(c.seen[3].resume, undefined);
    assert.match(c.seen[3].all.join('\n'), /un[\s\S]*trois[\s\S]*npm test : fait/);
    assert.equal(provider.current.opened.length, 2, 'l’ancienne reste à effacer avec la conversation');
  } finally { vscode.window.showWarningMessage = warn; }
});

test('une session qui a reçu une question restée sans réponse n’est pas reprise', async () => {
  const c = await withSessions();
  await c.send('un', 'claude');
  const working = A.askClaudeAgent;
  A.askClaudeAgent = async () => { throw Object.assign(new Error('panne'), { kind: 'error', spoiled: true }); };
  await c.send('deux', 'claude');
  A.askClaudeAgent = working;
  await c.send('trois', 'claude');
  assert.equal(c.seen[1].resume, undefined);
});

test('l’outil de délégation garde son nom, et reste dans une session ouverte avec lui', async () => {
  const c = await withSessions({ 'delegation.enabled': true });
  await c.send('avec un sous-agent, cherche', 'claude');
  P.decideTier = async () => ({ tier: 'simple', reasons: [], usage: { input: 1, output: 0 } });
  await c.send('merci', 'claude');
  assert.match(c.seen[0].delegation, /^aiguilleur_/);
  assert.equal(c.seen[1].delegation, c.seen[0].delegation);
});

test('les relevés gardent une place limitée dans l’historique, les plus récents d’abord', async () => {
  const c = await withSessions();
  for (const [n, size] of [[1, 9000], [2, 9000]]) provider.current.items.push({ role: 'user', text: `q${n}` }, { role: 'assistant', text: `r${n}`, provider: 'claude', report: { actions: [`relevé ${n} ${'x'.repeat(size)}`] } });
  await c.send('suite', 'codex');
  const sent = c.seen[0].all.join('\n');
  assert.ok(sent.includes('relevé 2') && !sent.includes('relevé 1') && sent.includes('r1'));
});

test('Antigravity en simple chat : la taille de sa fenêtre est ajoutée au compteur', async () => {
  const c = await chat({ 'order.difficile': ['antigravity'] });
  P.askAntigravity = async () => ({ text: 'ok', model: 'faux', context: { used: 1000 } });
  await c.ask();
  assert.deepEqual(c.posted.filter((m) => m.type === 'done').at(-1).item.context, { used: 1000, size: 1048576 });
});
