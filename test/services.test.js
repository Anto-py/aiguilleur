'use strict';
// Antigravity, Codex et Ollama en agent, avec le faux adaptateur.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const A = require('../src/agent');
const { startProxy } = require('../src/proxy');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aig-srv-'));
const project = () => { const root = tmp(); fs.mkdirSync(path.join(root, '.git')); return root; };
process.env.CLAUDE_CONFIG_DIR = tmp();

async function run(fn, text, options = {}) {
  const root = options.root || project(), log = path.join(tmp(), 'recu.json'), asked = [];
  process.env.FAUX_LOG = log;
  const out = { asked, root };
  try {
    out.result = await A[fn]({ root, level: 'equilibre', cmd: 'faux', timeoutMs: 5000, messages: [{ role: 'user', content: text }], onText: () => {},
      onPermission: async (call) => { asked.push(call.rawInput.command || call.kind); return false; },
      adapter: [process.execPath, [path.join(__dirname, 'faux_adaptateur.js')]], ...options, root });
  } catch (e) { out.error = e; }
  out.received = fs.existsSync(log) ? JSON.parse(fs.readFileSync(log)) : [];
  out.sent = (method) => out.received.filter((r) => r.method === method).map((r) => r.params);
  out.modes = out.sent('session/set_mode').map((p) => p.modeId);
  out.config = out.sent('session/set_config_option').map((p) => `${p.configId}=${p.value}`);
  return out;
}

test('Antigravity : réglages isolés qui font demander ; le suffixe devient un niveau de réflexion', async () => {
  const home = tmp();
  const r = await run('askAntigravityAgent', 'écrit', { home, model: 'gemini-4-neon-low' });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, 'antigravity-cli', 'settings.json'))), { toolPermission: 'request-review' });
  assert.deepEqual(r.config, ['model=gemini-4-neon', 'effort=low']);
  assert.deepEqual(r.modes, ['default']);
  assert.deepEqual(r.asked, []); // modification dans le projet
  assert.deepEqual(r.result.changed, ['a.txt']);
});

test('Antigravity : la commande est montrée et demandée ; libre passe en « auto »', async () => {
  const r = await run('askAntigravityAgent', 'à la agy', { home: tmp(), level: 'libre' });
  assert.deepEqual(r.asked, ['touch y']);
  assert.deepEqual(r.modes, ['auto']);
});

const source = () => { const f = path.join(tmp(), 'auth.json'); fs.writeFileSync(f, '{}'); return f; };

test('Codex : configuration isolée, projet et parents déclarés non fiables, connexion liée', () => {
  const home = tmp(), root = project(), auth = source();
  A.prepareCodexHome(home, root, auth);
  A.prepareCodexHome(home, root, auth);
  assert.equal(fs.readlinkSync(path.join(home, 'auth.json')), auth);
  const config = fs.readFileSync(path.join(home, 'config.toml'), 'utf8');
  for (const dir of [fs.realpathSync(root), path.dirname(root), '/']) assert.ok(config.includes(`[projects.${JSON.stringify(dir)}]\ntrust_level = "untrusted"`), dir);
  assert.throws(() => A.prepareCodexHome(tmp(), root, path.join(tmp(), 'absent')), /codex login/);
  // Dossier commun : un autre projet s'ajoute, ce qu'un agent aurait glissé dans les réglages disparaît.
  const other = project();
  fs.appendFileSync(path.join(home, 'config.toml'), '\napproval_policy = "never"\n');
  A.prepareCodexHome(home, other, auth);
  const both = fs.readFileSync(path.join(home, 'config.toml'), 'utf8');
  for (const dir of [root, other]) assert.ok(both.includes(`[projects.${JSON.stringify(fs.realpathSync(dir))}]`), dir);
  assert.doesNotMatch(both, /never/);
  assert.equal(both.match(/^\[/gm).length, both.match(/"untrusted"/g).length);
});

test('Codex : sans bac à sable tout est demandé ; libre agit dans son bac à sable ; chat refuse', async () => {
  const base = () => ({ home: tmp(), authSource: source() });
  assert.deepEqual((await run('askCodexAgent', 'commande', base())).modes, ['external-sandbox']);
  assert.deepEqual((await run('askCodexAgent', 'commande', { ...base(), level: 'libre' })).modes, ['agent']);
  const chat = await run('askCodexAgent', 'écrit', { ...base(), level: 'chat' });
  assert.deepEqual(chat.asked, ['edit']);
  assert.equal(chat.result.acted, false);
});

test('Ollama : ni la clé ni les réglages personnels n’arrivent à l’agent', async () => {
  const configDir = tmp(), quotas = [];
  const r = await run('askOllamaAgent', 'commande', { key: 'cle-secrete', model: 'petit:1', configDir, level: 'libre', onNote: () => {}, onQuota: (q) => quotas.push(q) });
  const env = r.received.find((x) => x.env).env;
  assert.equal(env.ANTHROPIC_MODEL, 'petit:1');
  assert.equal(env.CLAUDE_CONFIG_DIR, configDir);
  assert.match(env.ANTHROPIC_BASE_URL, /^http:\/\/127\.0\.0\.1:/);
  assert.ok(!JSON.stringify(env).includes('cle-secrete'));
  assert.equal(r.result.model, 'petit:1');
  await assert.rejects(A.askOllamaAgent({ root: project(), messages: [] }), /Clé Ollama absente/);
});

test('Ollama : en libre, bac à sable et « acceptEdits » sans filtre « auto » ; hors libre, « default » sans bac à sable', async () => {
  const base = { key: 'cle-secrete', model: 'petit:1', configDir: tmp(), cacheDir: path.join(tmp(), 'cache'), onNote: () => {} };
  const options = (r) => r.received.find((x) => x.method === 'session/new').params._meta.claudeCode.options;
  const libre = await run('askOllamaAgent', 'commande', { ...base, level: 'libre' });
  assert.deepEqual(libre.modes, ['acceptEdits']);
  assert.deepEqual(options(libre).sandbox, { enabled: true, autoAllowBashIfSandboxed: true, failIfUnavailable: true,
    network: { allowLocalBinding: true, allowedDomains: ['pypi.org', 'files.pythonhosted.org', 'registry.npmjs.org', 'github.com', 'cdn.playwright.dev', 'playwright.download.prss.microsoft.com'] },
    filesystem: { allowWrite: [base.cacheDir] } });
  assert.ok(options(libre).managedSettings.permissions.ask.includes('Bash(git *push* --force*)'));
  const browsers = (r) => r.received.find((x) => x.env).env.PLAYWRIGHT_BROWSERS_PATH;
  const prompt = (r) => r.received.find((x) => x.method === 'session/new').params._meta.systemPrompt.append;
  assert.equal(browsers(libre), path.join(base.cacheDir, 'playwright'));
  assert.equal(prompt(libre).includes('--single-process'), process.platform === 'darwin');
  assert.equal(options(libre).managedSettings.permissions.disableAutoMode, 'disable');
  const equilibre = await run('askOllamaAgent', 'commande', { ...base, level: 'equilibre' });
  assert.deepEqual(equilibre.modes, ['default']);
  assert.equal(options(equilibre).sandbox, undefined);
  assert.equal(browsers(equilibre), process.env.PLAYWRIGHT_BROWSERS_PATH);
  assert.ok(!prompt(equilibre).includes('--single-process'));
  assert.ok(!options(equilibre).managedSettings.permissions.ask.some((r) => r.includes('push')));
  assert.equal(options(equilibre).managedSettings.permissions.disableAutoMode, 'disable');
});

test('Antigravity : en libre seulement, git passe sans demande, mais ni enchaîné ni forcé', async () => {
  const rules = async (level) => {
    const home = tmp();
    await run('askAntigravityAgent', 'commande', { home, level, cacheDir: path.join(home, 'cache') });
    return JSON.parse(fs.readFileSync(path.join(home, 'antigravity-cli', 'settings.json'))).permissions;
  };
  assert.equal(await rules('equilibre'), undefined);
  const { allow, ask } = await rules('libre');
  const matches = (list, command) => list.some((r) => { const m = /^command\(regex:(.*)\)$/.exec(r); return m && new RegExp(`^(?:${m[1]})$`).test(command); });
  for (const c of ['git pull --rebase', 'git -C 5.productions/x push', 'git commit -m "essai"']) assert.ok(matches(allow, c) && !matches(ask, c), c);
  for (const c of ['git pull && rm x', 'git commit -m "$(x)"', 'git add a; x', 'git push | x', 'git status-x', 'rm x']) assert.ok(!matches(allow, c), c);
  for (const c of ['git push --force', 'git push -f', 'git -C a push origin +main', 'git push origin :main']) assert.ok(matches(ask, c), c);
});

test('relais Ollama : ajoute la clé, refuse tout autre jeton et tout autre chemin', async () => {
  const seen = [];
  const target = http.createServer((req, res) => { seen.push([req.url, req.headers.authorization]); res.end('ok'); });
  await new Promise((r) => target.listen(0, '127.0.0.1', r));
  const proxy = await startProxy({ key: 'cle-secrete', target: `http://127.0.0.1:${target.address().port}` });
  const get = (url, token) => fetch(`${proxy.url}${url}`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.status);
  assert.equal(await get('/v1/messages', proxy.token), 200);
  assert.equal(await get('/v1/messages', 'autre'), 401);
  assert.equal(await get('/api/tags', proxy.token), 404);
  assert.deepEqual(seen, [['/v1/messages', 'Bearer cle-secrete']]);
  proxy.close(); target.close();
});

test('effacer des sessions : la commande propre à chaque IA', async () => {
  for (const [provider, method, key] of [['codex', 'thread/delete', 'threadId'], ['claude', 'session/delete', 'sessionId']]) {
    const log = path.join(tmp(), 'recu.json');
    const left = await A.eraseSessions({ provider, ids: ['a', 'b'], root: tmp(),
      launch: () => require('child_process').spawn(process.execPath, [path.join(__dirname, 'faux_adaptateur.js')], { env: { ...process.env, FAUX_LOG: log } }) });
    assert.deepEqual(left, []);
    assert.deepEqual(JSON.parse(fs.readFileSync(log)).filter((x) => x.method === method).map((x) => x.params[key]), ['a', 'b']);
  }
});

test('Antigravity : la fenêtre du modèle est lue sans poser de question ; introuvable, elle reste inconnue', async () => {
  const log = path.join(tmp(), 'recu.json');
  process.env.FAUX_LOG = log;
  const size = (options) => A.antigravityContextSize({ cwd: tmp(), home: tmp(), adapter: [process.execPath, [path.join(__dirname, 'faux_adaptateur.js')]], ...options });
  assert.equal(await size({ model: 'gemini-4-neon-low' }), 1048576);
  assert.ok(!JSON.parse(fs.readFileSync(log)).some((x) => x.method === 'session/prompt'));
  assert.equal(await size({ model: 'inexistant' }), undefined);
});
