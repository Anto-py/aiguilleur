'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { askClaudeAgent } = require('../src/agent');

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

test('la session démarre sans réglages hérités et dans le mode qui demande', async () => {
  const r = await run('commande');
  const order = r.received.map((x) => x.method).filter(Boolean);
  assert.ok(order.indexOf('session/set_mode') < order.indexOf('session/prompt'));
  assert.equal(r.received.find((x) => x.method === 'session/set_mode').params.modeId, 'default');
  const options = r.received.find((x) => x.method === 'session/new').params._meta.claudeCode.options;
  assert.deepEqual(options, { settingSources: [], strictMcpConfig: true, allowDangerouslySkipPermissions: false });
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
  const r = await run('écrit');
  assert.deepEqual(r.asked, []);
  assert.equal(r.outcome.optionId, 'allow_once');
  assert.deepEqual(r.result.changed, ['a.txt']);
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
});

test('l’agent qui change de mode est arrêté', async () => {
  assert.match((await run('mode')).error.message, /changé de mode/);
});

test('Arrêter interrompt l’agent', async () => {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 300);
  assert.equal((await run('attends', { signal: controller.signal })).error.kind, 'cancel');
});

test('sans réponse dans le délai, l’agent est arrêté', async () => {
  assert.match((await run('attends', { timeoutMs: 400 })).error.message, /délai/);
});
