'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const D = require('../src/dictation');
const { spoken, TICK } = require('../src/dictation_worker');

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aiguilleur-dictee-'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const editor = (answer, more = {}) => {
  const v = {
    asked: [], saved: {}, env: { appName: 'VSCodium' }, ProgressLocation: { Notification: 15 }, ConfigurationTarget: { Global: 1 },
    window: {
      showInformationMessage: async (text, options, ...choices) => { v.asked.push({ detail: options.detail, choices }); return choices.find((c) => answer && c.startsWith(answer)); },
      withProgress: (_, task) => task({ report() {} }, { onCancellationRequested() {}, isCancellationRequested: false }),
    },
    workspace: { getConfiguration: () => ({ update: async (k, x) => { v.saved[k] = x; } }) },
    ...more,
  };
  return v;
};
// Des fichiers à la bonne taille, sans leur contenu.
const put = (dir, { file, size }) => { fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, file); fs.writeFileSync(f, ''); fs.truncateSync(f, size); return f; };
const ready = () => {
  const store = temp(), files = new D.Files(store, { shared: path.join(store, 'ailleurs'), packages: [['decibri', '1', ''], ['moteur', '1', '']], get: () => assert.fail('rien ne doit être téléchargé') });
  for (const [name, version] of files.packages) { const dir = path.join(files.modules, name); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version })); }
  put(files.shared, D.MODELS.precis); put(files.shared, D.DETECTOR);
  return files;
};
function desk(options = {}) {
  const posted = [], workers = [], vscode = options.vscode || editor();
  const fork = (file, args) => { const w = new EventEmitter(); Object.assign(w, { args, sent: [], killed: false, send: (m) => w.sent.push(m), kill: () => { w.killed = true; } }); workers.push(w); return w; };
  const d = new D.Dictation({ vscode, store: temp(), post: (m) => posted.push(m), settings: () => ({ model: 'precis', language: 'fr' }), files: ready(), fork, supported: true, ...options });
  return { d, posted, workers, vscode, last: () => posted.filter((m) => m.type === 'dictation').at(-1), texts: () => posted.filter((m) => m.type === 'dictation-text').map((m) => m.text) };
}

test('chaque système pris en charge a son micro et sa transcription ; pas les Mac Intel', () => {
  assert.deepEqual(Object.keys(D.TARGETS).sort(), ['darwin-arm64', 'linux-arm64', 'linux-x64', 'win32-arm64', 'win32-x64']);
  for (const list of Object.values(D.TARGETS)) assert.deepEqual(list.map(([n, , print]) => [n.split('/')[0], /^sha512-.{86}==$/.test(print)]), [['@decibri', true], ['@fugood', true]]);
});

test('tout est là, même rangé ailleurs : aucune question', async () => {
  const vscode = editor();
  assert.equal(await D.install(vscode, ready(), ''), 'precis');
  assert.equal(vscode.asked.length, 0);
});

test('rien sur la machine : les deux modèles sont proposés avec leur poids ; refuser ne télécharge rien', async () => {
  const vscode = editor(), files = new D.Files(temp(), { shared: temp(), packages: [D.COMMON], get: () => assert.fail('rien ne doit être téléchargé') });
  assert.equal(await D.install(vscode, files, ''), undefined);
  assert.deepEqual(vscode.asked[0].choices, ['Modèle léger (190 Mo)', 'Modèle précis (574 Mo)']);
  assert.match(vscode.asked[0].detail, /n’est envoyée nulle part[\s\S]*registry\.npmjs\.org[\s\S]*huggingface\.co/);
});

test('un modèle réglé mais absent : son poids est annoncé, sans autre choix', async () => {
  const vscode = editor(), files = ready();
  await D.install(vscode, files, 'leger');
  assert.deepEqual(vscode.asked[0].choices, ['Télécharger']);
  assert.match(vscode.asked[0].detail, /190 Mo/);
  assert.doesNotMatch(vscode.asked[0].detail, /npmjs/);
});

test('un modèle abîmé ou tronqué est refusé, sans rien laisser', async () => {
  const body = Buffer.from('modèle'), sha256 = crypto.createHash('sha256').update(body).digest('hex');
  const files = new D.Files(temp(), { shared: temp(), packages: [], get: async () => new Response(body) });
  const good = { file: 'm.bin', from: 'https://exemple/', size: body.length, sha256 };
  await assert.rejects(files.model({ ...good, sha256: '0' }), /empreinte/);
  await assert.rejects(files.model({ ...good, size: 99 }), /empreinte/);
  assert.deepEqual(fs.readdirSync(files.store), []);
  await files.model(good);
  assert.equal(files.find(good), path.join(files.store, 'm.bin'));
});

test('une panne de téléchargement est dite, et le bouton redevient libre', async () => {
  const files = new D.Files(temp(), { shared: temp(), packages: [D.COMMON], get: async () => ({ ok: false, status: 503 }) });
  const t = desk({ files, vscode: editor('Télécharger') });
  await t.d.toggle();
  assert.equal(t.last().state, 'off');
  assert.match(t.last().note, /non installée : réponse 503/);
});

test('dicter : un clic écoute, un clic transcrit, le texte va dans le champ ; le programme sert encore ensuite', async () => {
  const t = desk();
  await t.d.toggle();
  assert.equal(t.last().state, 'preparing');
  const [w] = t.workers;
  assert.equal(w.args.at(-1), 'fr');
  assert.match(w.args[2], /large-v3-turbo/);
  w.emit('message', { type: 'listening', device: 'Micro' });
  assert.equal(t.last().state, 'listening');
  await t.d.toggle();
  assert.equal(t.last().state, 'writing');
  w.emit('message', { type: 'text', text: 'Bonjour.' });
  assert.deepEqual([t.texts(), t.last().state, t.last().note], [['Bonjour.'], 'off', undefined]);
  await t.d.toggle();
  assert.equal(t.workers.length, 1);
  assert.deepEqual(w.sent, ['start', 'stop', 'start']);
  t.d.dispose();
  assert.ok(w.killed);
});

test('silence, micro coupé, micro refusé : dit clairement, aucun texte', async () => {
  const say = async (m) => { const t = desk(); await t.d.toggle(); const [w] = t.workers; w.emit('message', { type: 'listening', device: 'BlackHole' }); t.d.stop(); w.emit('message', m); assert.deepEqual([t.texts(), t.last().state], [[], 'off']); t.d.dispose(); return t.last().note; };
  assert.match(await say({ type: 'text', text: '', why: 'silent' }), /Aucune parole entendue \(micro : BlackHole\)/);
  assert.match(await say({ type: 'text', text: '', why: 'mute' }), /n’envoie aucun son/);
  assert.match(await say({ type: 'error', code: 'PERMISSION_DENIED', text: 'x' }), /refusé/);
});

test('annuler : l’écoute s’arrête sans texte ; une attente bloquée se coupe', async () => {
  const t = desk();
  await t.d.toggle();
  t.workers[0].emit('message', { type: 'listening' });
  t.d.cancel();
  assert.deepEqual([t.workers[0].sent.at(-1), t.workers[0].killed, t.last().state], ['cancel', false, 'off']);
  await t.d.toggle(); // le micro ne s'ouvre pas
  await t.d.toggle();
  assert.deepEqual([t.workers[0].killed, t.last().state], [true, 'off']);
  t.workers[0].emit('message', { type: 'text', text: 'trop tard' });
  assert.deepEqual(t.texts(), []);
  t.d.dispose();
});

test('un plantage est dit, et la dictée suivante relance le programme', async () => {
  const t = desk();
  await t.d.toggle();
  t.workers[0].emit('exit', 1);
  assert.match(t.last().note, /s’est arrêté/);
  await t.d.toggle();
  assert.equal(t.workers.length, 2);
  t.d.dispose();
});

test('écoute trop longue : transcrite d’office ; sans dictée, la mémoire est rendue', async () => {
  const t = desk({ longest: 20, idle: 20 });
  await t.d.toggle();
  t.workers[0].emit('message', { type: 'listening' });
  await wait(50);
  assert.equal(t.last().state, 'writing');
  t.workers[0].emit('message', { type: 'text', text: 'ok' });
  await wait(50);
  assert.ok(t.workers[0].killed);
});

test('système sans composant, ou éditeur ouvert à distance : pas de bouton', async () => {
  for (const o of [{ supported: false }, { vscode: { ...editor(), env: { remoteName: 'ssh-remote' } } }]) {
    const t = desk(o);
    await t.d.toggle();
    t.d.show();
    assert.deepEqual([t.last().available, t.workers.length], [false, 0]);
  }
});

test('seuls les passages parlés sont transcrits', () => {
  const pcm = Buffer.alloc(TICK * 100); pcm.fill(1, TICK * 20, TICK * 30); pcm.fill(2, TICK * 60, TICK * 70);
  const s = spoken(pcm, [{ t0: 20, t1: 30 }, { t0: 60, t1: 70 }]);
  assert.deepEqual([s.length, s[0], s.at(-1)], [TICK * 20, 1, 2]);
  assert.equal(spoken(pcm, []).length, 0);
});
