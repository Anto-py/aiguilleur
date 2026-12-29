'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const S = require('../src/sdk');
const lock = require('../package-lock.json');

const temp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aiguilleur-sdk-')), 'claude-agent-sdk');
function archive(files) {
  const blocks = [];
  for (const [name, content] of Object.entries(files)) {
    const head = Buffer.alloc(512);
    head.write(name, 0);
    head.write(Buffer.byteLength(content).toString(8).padStart(11, '0'), 124);
    head.write('0', 156);
    const data = Buffer.alloc(Math.ceil(Buffer.byteLength(content) / 512) * 512);
    data.write(content);
    blocks.push(head, data);
  }
  return zlib.gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}
const print = (b) => `sha512-${crypto.createHash('sha512').update(b).digest('base64')}`;
const pkg = JSON.stringify({ version: S.VERSION });
const fake = (answer) => ({
  asked: 0, ProgressLocation: { Notification: 15 },
  window: { async showInformationMessage() { this.count = (this.count || 0) + 1; return answer; }, withProgress: (_, task) => task() },
});

test('la version et l’empreinte suivent package-lock.json', () => {
  const entry = lock.packages['node_modules/@anthropic-ai/claude-agent-sdk'];
  assert.equal(S.VERSION, entry.version);
  assert.equal(S.INTEGRITY, entry.integrity);
});

test('une archive conforme est posée, sous-dossiers compris', () => {
  const dir = temp(), tgz = archive({ 'package/package.json': pkg, 'package/a/b.mjs': 'x' });
  assert.equal(S.present(dir), false);
  S.unpack(tgz, dir, print(tgz));
  assert.equal(S.present(dir), true);
  assert.equal(fs.readFileSync(path.join(dir, 'a', 'b.mjs'), 'utf8'), 'x');
});

test('une empreinte fausse ou un chemin qui sort sont refusés, sans rien laisser', () => {
  const dir = temp(), tgz = archive({ 'package/package.json': pkg });
  assert.throws(() => S.unpack(tgz, dir, 'sha512-faux'), /empreinte/);
  const bad = archive({ 'package/../../dehors': 'x' });
  assert.throws(() => S.unpack(bad, dir, print(bad)), /refusée/);
  assert.deepEqual(fs.readdirSync(path.dirname(dir)), []);
});

test('refuser le téléchargement passe la main à l’IA suivante', async () => {
  const vscode = fake(undefined);
  await assert.rejects(S.ensure(vscode, undefined, temp(), { dir: temp(), get: () => assert.fail('rien ne doit être téléchargé') }), { kind: 'missing' });
});

const tgz = archive({ 'package/package.json': pkg }), integrity = print(tgz);

test('deux demandes simultanées ne posent qu’une question', async () => {
  const vscode = fake('Télécharger'), dir = temp(), store = temp();
  let got = 0;
  const get = async () => { got++; return tgz; };
  await Promise.all([S.ensure(vscode, undefined, store, { dir, get, integrity }), S.ensure(vscode, undefined, store, { dir, get, integrity })]);
  assert.equal(got, 1);
  assert.equal(vscode.window.count, 1);
});

test('après une mise à jour, la copie gardée revient sans question ; les copies périmées partent', async () => {
  const store = temp(), never = { get: () => assert.fail('rien ne doit être téléchargé'), integrity };
  fs.mkdirSync(store, { recursive: true });
  fs.writeFileSync(path.join(store, 'claude-agent-sdk-0.0.1.tgz'), 'vieux');
  await S.ensure(fake('Télécharger'), undefined, store, { dir: temp(), get: async () => tgz, integrity });
  assert.deepEqual(fs.readdirSync(store), [`claude-agent-sdk-${S.VERSION}.tgz`]);
  const vscode = fake(undefined), dir = temp(); // dossier neuf
  await S.ensure(vscode, undefined, store, { ...never, dir });
  assert.ok(S.present(dir));
  assert.equal(vscode.window.count, undefined);
});

test('une copie abîmée n’est jamais posée : la question revient et la copie est refaite', async () => {
  const store = temp(), dir = temp(), file = path.join(store, `claude-agent-sdk-${S.VERSION}.tgz`);
  fs.mkdirSync(store, { recursive: true });
  fs.writeFileSync(file, archive({ 'package/package.json': pkg, 'package/intrus.js': 'x' }));
  assert.equal(S.ready(store, { dir, integrity }), false);
  assert.equal(S.present(dir), false);
  const vscode = fake('Télécharger');
  await S.ensure(vscode, undefined, store, { dir, get: async () => tgz, integrity });
  assert.equal(vscode.window.count, 1);
  assert.deepEqual(fs.readFileSync(file), tgz);
});

test('« Arrêter » n’attend pas la réponse à la question', async () => {
  const stop = new AbortController();
  let close;
  const vscode = fake();
  vscode.window.showInformationMessage = () => new Promise((r) => { close = r; });
  const waiting = S.ensure(vscode, stop.signal, temp(), { dir: temp() });
  stop.abort();
  await assert.rejects(waiting, { kind: 'cancel' });
  close();
});
