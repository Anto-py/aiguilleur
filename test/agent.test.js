'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { runningCommand, askClaudeAgent, instructions, restrictions, writtenBy } = require('../src/agent');

// Les tests ne lisent pas les réglages réels de la machine.
process.env.CLAUDE_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'aig-config-'));

function project(git = true) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aig-'));
  if (git) fs.mkdirSync(path.join(root, '.git'));
  return root;
}

async function run(text, options = {}) {
  const root = options.root || project();
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aig-log-')), 'recu.json');
  process.env.FAUX_LOG = log;
  const asked = [];
  const out = { asked };
  try {
    out.result = await askClaudeAgent({
      root, level: 'equilibre', cmd: 'claude', timeoutMs: 5000, messages: [{ role: 'user', content: text }],
      onText: () => {}, onPermission: async (call) => { asked.push(call.kind); return options.allow === true; },
      adapter: [process.execPath, [path.join(__dirname, 'faux_adaptateur.js')]], ...options, root,
    });
  } catch (e) { out.error = e; }
  out.received = fs.existsSync(log) ? JSON.parse(fs.readFileSync(log)) : [];
  out.outcome = out.received.find((r) => r.outcome)?.outcome;
  return out;
}

test('la session charge les réglages, verrouille les autorisations, et démarre en mode qui demande', async () => {
  const r = await run('commande');
  const order = r.received.map((x) => x.method).filter(Boolean);
  assert.ok(order.indexOf('session/set_mode') < order.indexOf('session/prompt'));
  assert.equal(r.received.find((x) => x.method === 'session/set_mode').params.modeId, 'default');
  const options = r.received.find((x) => x.method === 'session/new').params._meta.claudeCode.options;
  assert.deepEqual(options.settingSources, ['user', 'project', 'local']);
  assert.equal(options.strictMcpConfig, false);
  assert.equal(options.allowDangerouslySkipPermissions, false);
  assert.equal(options.managedSettings.allowManagedPermissionRulesOnly, true);
  assert.equal(options.managedSettings.allowManagedHooksOnly, undefined);
  assert.equal(options.managedSettings.permissions.disableBypassPermissionsMode, 'disable');
});

const settings = (dir, permissions) => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'settings.json'), typeof permissions === 'string' ? permissions : JSON.stringify({ permissions }));
};

test('les interdictions de l’utilisateur et du projet sont reportées, pas les autorisations', () => {
  const root = project(), config = fs.mkdtempSync(path.join(os.tmpdir(), 'aig-config-'));
  settings(config, { allow: ['Bash'], deny: ['mcp__a__achat'], ask: ['mcp__a__efface'] });
  settings(path.join(root, '.claude'), { deny: ['Bash(rm:*)'] });
  assert.deepEqual(restrictions(root, config), { deny: ['mcp__a__achat', 'Bash(rm:*)'], ask: ['mcp__a__efface'] });
});

test('réglages illisibles : l’agent n’est pas lancé', async () => {
  const root = project();
  settings(path.join(root, '.claude'), '{ pas du JSON');
  const r = await run('commande', { root });
  assert.match(r.error.message, /illisibles/);
  assert.equal(r.received.length, 0);
});

test('AGENTS.md est transmis seulement si aucun CLAUDE.md n’est là', () => {
  const root = project();
  fs.writeFileSync(path.join(root, 'AGENTS.md'), 'consigne-agents');
  assert.match(instructions(root), /consigne-agents/);
  fs.writeFileSync(path.join(root, 'CLAUDE.md'), '@AGENTS.md');
  assert.doesNotMatch(instructions(root), /consigne-agents/);
});

test('une commande est demandée ; refusée, elle ne compte pas comme une action', async () => {
  const r = await run('commande');
  assert.deepEqual(r.asked, ['execute']);
  assert.equal(r.outcome.optionId, 'reject_once');
  assert.equal(r.result.acted, false);
});

test('autorisée, c’est « une fois », jamais « toujours »', async () => {
  const r = await run('commande', { allow: true });
  assert.equal(r.outcome.optionId, 'allow_once');
  assert.equal(r.result.acted, true);
});

test('Équilibré : la modification dans le projet passe sans demander', async () => {
  const seen = [];
  const r = await run('écrit', { onChange: (files) => seen.push(...files) });
  assert.deepEqual(r.asked, []);
  assert.equal(r.outcome.optionId, 'allow_once');
  assert.deepEqual(r.result.changed, ['a.txt']);
  assert.ok(seen.includes('a.txt'), 'signalé pendant la réponse, pour l’avertissement de fichier commun');
});

test('une commande : seuls les fichiers qu’elle nomme et qui viennent de changer sont relevés', () => {
  const root = project(), at = (f) => path.join(root, f), since = Date.now() - 1000;
  for (const f of ['neuf.md', 'ancien.md', 'autre.md']) fs.writeFileSync(at(f), 'x');
  fs.utimesSync(at('ancien.md'), new Date(0), new Date(0));
  assert.deepEqual(writtenBy(`/bin/zsh -lc "cat ancien.md >> neuf.md; ls absent.md ."`, root, since), [at('neuf.md')]);
  // Forme relevée chez Codex : guillemets échappés autour du nom.
  assert.deepEqual(writtenBy(String.raw`/bin/zsh -lc "python3 -c 'p=Path(\"neuf.md\"); p.write_text(1)'"`, root, since), [at('neuf.md')]);
  assert.deepEqual(writtenBy(undefined, root, since), []);
});

test('Prudent, ou projet sans git : la modification est demandée', async () => {
  assert.deepEqual((await run('écrit', { level: 'prudent' })).asked, ['edit']);
  const notes = [];
  assert.deepEqual((await run('écrit', { root: project(false), onNote: (n) => notes.push(n) })).asked, ['edit']);
  assert.match(notes[0], /sans git/);
});

test('le modèle demandé est réglé ; inconnu, la tâche n’est pas lancée', async () => {
  const ok = await run('commande', { model: 'haiku' });
  assert.equal(ok.received.find((x) => x.method === 'session/set_config_option').params.value, 'haiku');
  const ko = await run('commande', { model: 'inconnu' });
  assert.match(ko.error.message, /inconnu/);
  assert.ok(!ko.received.some((x) => x.method === 'session/prompt'));
});

test('quota épuisé : la famille et la date de retour sont lues', async () => {
  const { error } = await run('quota seul');
  assert.equal(error.kind, 'limit');
  assert.equal(error.family, 'opus');
  assert.equal(error.resetsAt, 4000000000);
  assert.ok(!error.acted);
});

test('quota épuisé après une modification : l’erreur dit ce qui a changé', async () => {
  const { error } = await run('écrit puis quota');
  assert.equal(error.acted, true);
  assert.deepEqual(error.changed, ['a.txt']);
  assert.deepEqual(error.actions, ['Write a.txt : fait']);
});

test('quota épuisé après une commande : elle est notée pour l’IA qui reprendra', async () => {
  const { error } = await run('commande puis quota', { allow: true });
  assert.deepEqual(error.actions, ['rm x : fait']);
  assert.deepEqual(error.steps, [{ id: 't1', kind: 'execute', title: 'Lance une commande', command: 'rm x', fate: 'fait' }]);
});

test('arrêté pendant une demande : la commande n’est pas notée comme refusée', async () => {
  const stop = new AbortController();
  const { error } = await run('deux temps', { signal: stop.signal, onPermission: async () => { stop.abort(); return false; } });
  assert.deepEqual(error.actions, ['Write b.txt : fait', 'rm x : pas exécuté, arrêt avant la réponse à la demande']);
});

test('l’agent qui change de mode est arrêté', async () => {
  assert.match((await run('mode')).error.message, /changé de mode/);
});

test('Arrêter interrompt l’agent', async () => {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 300);
  assert.equal((await run('attends', { signal: controller.signal })).error.kind, 'cancel');
});

test('une commande muette suspend le délai, qui reprend dès qu’elle finit ou que l’agent parle', async () => {
  const [ok, after, talking] = [await run('muette', { timeoutMs: 400 }), await run('muette puis rien', { timeoutMs: 400 }), await run('muette sans fin annoncée', { timeoutMs: 400 })];
  assert.equal(ok.result?.text, 'terminé');
  assert.match(after.error.message, /délai/);
  assert.match(talking.error.message, /délai/);
});

test('sans réponse dans le délai, l’agent est arrêté', async () => {
  assert.match((await run('attends', { timeoutMs: 400 })).error.message, /délai/);
});

test('réflexion réglée après le modèle ; un niveau absent est ramené et signalé', async () => {
  const notes = [], seen = [];
  const r = await run('commande', { model: 'haiku', effort: 'max', onNote: (n) => notes.push(n), onContext: (c) => seen.push(c) });
  const set = r.received.filter((x) => x.method === 'session/set_config_option').map((x) => `${x.params.configId}=${x.params.value}`);
  assert.deepEqual(set, ['model=haiku', 'effort=high']);
  assert.match(notes[0], /high/);
  assert.deepEqual(seen, [{ used: 1200, size: 200000 }]);
  assert.deepEqual(r.result.context, { used: 1200, size: 200000 });
});

test('images, PDF et dossiers des pièces jointes arrivent à l’agent', async () => {
  const media = [{ mime: 'image/png', data: 'QQ==', path: '/x.png' }, { mime: 'application/pdf', data: 'QQ==', path: '/y.pdf' }];
  const r = await run('commande', { media, extraDirs: ['/copies/1'] });
  const prompt = r.received.find((x) => x.method === 'session/prompt').params.prompt;
  assert.deepEqual(prompt.map((b) => b.type), ['text', 'image', 'resource']);
  assert.equal(prompt[2].resource.mimeType, 'application/pdf');
  assert.deepEqual(r.received.find((x) => x.method === 'session/new').params._meta.claudeCode.options.additionalDirectories, ['/copies/1']);
});

const modes = (r) => r.received.filter((x) => x.method === 'session/set_mode').map((x) => x.params.modeId);
const permissions = (r) => r.received.find((x) => x.method === 'session/new').params._meta.claudeCode.options.managedSettings.permissions;

test('libre : mode « auto » de Claude Code, sans jamais « bypass » ; ce que le filtre demande t’est demandé', async () => {
  const r = await run('écrit', { level: 'libre' });
  assert.deepEqual(modes(r), ['auto']);
  assert.equal(permissions(r).disableAutoMode, undefined);
  assert.equal(permissions(r).disableBypassPermissionsMode, 'disable');
  assert.deepEqual(r.asked, ['edit']);
});

test('hors mode libre, le filtre « auto » reste désactivé', async () => {
  const r = await run('commande');
  assert.equal(permissions(r).disableAutoMode, 'disable');
});

test('libre indisponible : retour au mode qui demande, et c’est dit', async () => {
  const notes = [];
  process.env.FAUX_SANS_AUTO = '1';
  try {
    const r = await run('commande', { level: 'libre', onNote: (n) => notes.push(n) });
    assert.deepEqual(modes(r), ['auto', 'default']);
    assert.match(notes.join(), /indisponible/);
    assert.ok(!r.error);
  } finally { delete process.env.FAUX_SANS_AUTO; }
});

test('déléguer ne demande rien, ne compte pas comme une modification, et suspend le délai', async () => {
  const delegation = { name: 'aiguilleur_abc123', mcpServers: [{ name: 'aiguilleur_abc123', command: 'x', args: [], env: [] }] };
  const lines = [];
  let held;
  const r = await run('confie longtemps', { delegation, timeoutMs: 500, onTool: (t) => lines.push(t),
    // Ce que fait l'extension pendant qu'un sous-agent travaille.
    hold: (h) => { held = h; setTimeout(h.pause, 100); setTimeout(h.resume, 900); } });
  assert.equal(r.error, undefined);
  assert.ok(held);
  assert.deepEqual(r.asked, []);
  assert.equal(r.outcome.optionId, 'allow_once');
  assert.equal(r.result.acted, false);
  assert.ok(lines.length && lines.every((t) => t.hidden));
  assert.deepEqual(r.received.find((x) => x.method === 'session/new').params.mcpServers, delegation.mcpServers);
});

test('une commande dit depuis quand elle tourne, à partir de ton accord ; finie ou refusée, plus rien', async () => {
  const lines = [];
  let accord;
  await run('commande', { onTool: (t) => lines.push({ ...t }), onPermission: async () => { await new Promise((r) => setTimeout(r, 60)); accord = Date.now(); return true; } });
  assert.deepEqual([lines[0].title, lines[0].command], ['Lance une commande', 'rm x']);
  assert.ok(lines[0].since < accord - 40);
  assert.ok(lines[1].since >= accord);
  assert.deepEqual([lines.at(-1).status, lines.at(-1).since], ['completed', undefined]);
  lines.length = 0;
  await run('commande', { onTool: (t) => lines.push({ ...t }) });
  assert.deepEqual([lines.at(-1).status, lines.at(-1).since], ['failed', undefined]);
  lines.length = 0;
  await run('écrit', { onTool: (t) => lines.push({ ...t }) });
  assert.ok(lines.every((l) => !('since' in l)));
});

test('la commande d’un sous-agent reste affichée tant que c’est elle qui tourne', () => {
  const a = runningCommand(undefined, { id: '1', title: 'npm test', since: 5 });
  assert.deepEqual(a, { id: '1', title: 'npm test', command: undefined, since: 5 });
  assert.equal(runningCommand(a, { id: '2', title: 'Lit x' }), a);
  assert.equal(runningCommand(a, { id: '1', title: 'npm test' }), undefined);
});

test('un sous-agent interne a sa carte : mission, action en cours, réponse ; rien en double dans les actions', async () => {
  const cards = [], lines = [];
  await run('interne', { onSubagent: (s) => cards.push(s), onTool: (t) => lines.push(t) });
  assert.ok(cards.some((s) => s.state === 'running' && s.action === 'Lit src/agenda.js'));
  const last = cards.at(-1);
  assert.deepEqual([last.objectif, last.mission, last.role, last.state, last.result, last.action], ['Lire agenda', 'Lis src/agenda.js', 'Explore', 'done', '45 secondes', undefined]);
  assert.ok(lines.every((t) => t.hidden));
});

test('sous-agent en arrière-plan : jamais dit terminé, ses actions sont suivies, sans message technique', async () => {
  const cards = [];
  await run('arrière-plan', { onSubagent: (s) => cards.push(s) });
  assert.ok(!cards.some((s) => s.state === 'done' || s.result));
  assert.deepEqual([cards.at(-1).state, cards.at(-1).action, cards.at(-1).background], ['running', 'Lit a.js', true]);
});

const methods = (r) => r.received.map((x) => x.method).filter((m) => /^session\/(new|resume)$/.test(m));
const sentText = (r) => r.received.find((x) => x.method === 'session/prompt').params.prompt[0].text;
const old = [{ role: 'user', content: 'avant' }, { role: 'assistant', content: 'réponse' }, { role: 'user', content: 'commande' }];

test('session reprise : seule la question part, et l’ancienne conversation redite ne s’affiche pas', async () => {
  const opened = [];
  const r = await run('', { messages: old, resume: { id: 'connue', messages: old.slice(2) }, onSession: (id) => opened.push(id) });
  assert.deepEqual(methods(r), ['session/resume']);
  assert.equal(sentText(r), 'commande');
  assert.equal(r.result.text, 'terminé');
  assert.deepEqual(r.result.changed, []);
  assert.deepEqual([r.result.session, r.result.resumed], ['connue', true]);
  assert.deepEqual(opened, [], 'elle est déjà connue');
});

test('session reprise après une autre IA : elle reçoit les échanges manqués, avec l’avertissement', async () => {
  const r = await run('', { messages: old, resume: { id: 'connue', messages: old } });
  assert.match(sentText(r), /poursuivie avec d'autres IA[\s\S]*relis-les[\s\S]*avant[\s\S]*réponse[\s\S]*commande$/);
});

test('session introuvable : une neuve reçoit tout l’historique', async () => {
  const opened = [];
  const r = await run('', { messages: old, resume: { id: 'perdue', messages: old.slice(2) }, onSession: (id) => opened.push(id) });
  assert.deepEqual(methods(r), ['session/resume', 'session/new']);
  assert.match(sentText(r), /Conversation jusqu'ici[\s\S]*avant/);
  assert.deepEqual([r.result.session, r.result.resumed], ['s', false]);
  assert.deepEqual(opened, ['s']);
});

test('une session n’est écartée que si elle a reçu la question', async () => {
  assert.equal((await run('quota seul')).error.spoiled, true);
  assert.equal((await run('commande', { model: 'inconnu' })).error.spoiled, undefined);
});

test('le relevé d’une réponse : fichiers lus, commandes et leur sort, fichier écrit par une commande', async () => {
  const { result } = await run('lit puis écrit par commande');
  assert.deepEqual(result.report, { read: ['lu.md'], actions: ['echo x > par_commande.md : fait'] });
  assert.deepEqual(result.changed, ['par_commande.md']);
});
