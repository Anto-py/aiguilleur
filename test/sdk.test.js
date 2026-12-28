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
  await assert.rejects(S.ensure(vscode, undefined, { dir: temp(), get: () => assert.fail('rien ne doit être téléchargé') }), { kind: 'missing' });
});

test('deux demandes simultanées ne posent qu’une question', async () => {
  const vscode = fake('Télécharger'), dir = temp();
  let got = 0;
  const get = async () => { got++; };
  await Promise.all([S.ensure(vscode, undefined, { dir, get }), S.ensure(vscode, undefined, { dir, get })]);
  assert.equal(got, 1);
  assert.equal(vscode.window.count, 1);
});

test('« Arrêter » n’attend pas la réponse à la question', async () => {
  const stop = new AbortController();
  let close;
  const vscode = fake();
  vscode.window.showInformationMessage = () => new Promise((r) => { close = r; });
  const waiting = S.ensure(vscode, stop.signal, { dir: temp() });
  stop.abort();
  await assert.rejects(waiting, { kind: 'cancel' });
  close();
});
