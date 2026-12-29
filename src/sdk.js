'use strict';
// Le SDK d'Anthropic (« tous droits réservés ») n'est pas dans le .vsix : il est pris chez npm, avec ton accord,
// à la première demande qui en a besoin. L'archive reçue est gardée dans le stockage de l'extension : une mise à jour, qui
// repart d'un dossier neuf, la remet en place sans rien demander. Seule une autre version du SDK repose la question.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { ProviderError } = require('./providers');

// Les mêmes que dans package-lock.json (un test le vérifie).
const VERSION = '0.3.355';
const INTEGRITY = 'sha512-17eq37sz6AMnrKjmIcFA840LZX6lUFTYk2NGNtoKPH9zwTeKXs7GkROWNV7lpC8ipIfGERQ/ZhNA8YwKsyfyxQ==';
const URL = `https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk/-/claude-agent-sdk-${VERSION}.tgz`;
const DIR = path.join(__dirname, '..', 'node_modules', '@anthropic-ai', 'claude-agent-sdk');

function present(dir = DIR) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version === VERSION; }
  catch { return false; }
}

// Les fichiers d'une archive tar de npm, tous rangés sous « package/ ».
function* entries(tar) {
  const text = (b, from, length) => b.toString('utf8', from, from + length).replace(/\0[\s\S]*$/, '');
  for (let at = 0; at + 512 <= tar.length;) {
    const head = tar.subarray(at, at + 512);
    const name = text(head, 0, 100);
    if (!name) return;
    const size = parseInt(text(head, 124, 12).trim() || '0', 8);
    const prefix = text(head, 345, 155);
    const type = text(head, 156, 1);
    at += 512;
    if (type === '' || type === '0') yield { name: prefix ? `${prefix}/${name}` : name, data: tar.subarray(at, at + size) };
    at += Math.ceil(size / 512) * 512;
  }
}

// Écrit à côté puis renomme : un téléchargement interrompu ne laisse pas un SDK à moitié posé.
function unpack(archive, dir = DIR, integrity = INTEGRITY) {
  const found = `sha512-${crypto.createHash('sha512').update(archive).digest('base64')}`;
  if (found !== integrity) throw new Error('l’empreinte du fichier reçu ne correspond pas');
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const tmp = fs.mkdtempSync(`${dir}-tmp-`);
  try {
    for (const { name, data } of entries(zlib.gunzipSync(archive))) {
      const file = path.join(tmp, name.replace(/^package\//, ''));
      if (!file.startsWith(tmp + path.sep)) throw new Error('archive refusée');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, data);
    }
    fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(tmp, dir);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

async function download() {
  const r = await fetch(URL, { signal: AbortSignal.timeout(120000) });
  if (!r.ok) throw new Error(`réponse ${r.status} de registry.npmjs.org`);
  return Buffer.from(await r.arrayBuffer());
}

const kept = (store) => path.join(store, `claude-agent-sdk-${VERSION}.tgz`);
// Garde l'archive et retire celles des versions passées. Un échec n'empêche rien : la question reviendra, c'est tout.
function keep(archive, store) {
  try {
    fs.mkdirSync(store, { recursive: true });
    const tmp = `${kept(store)}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, archive);
    fs.renameSync(tmp, kept(store));
    for (const f of fs.readdirSync(store)) if (/^claude-agent-sdk-.*\.tgz$/.test(f) && f !== path.basename(kept(store))) fs.rmSync(path.join(store, f), { force: true });
  } catch { /* pas de copie */ }
}
// Vrai si le composant est là, ou si la copie gardée, empreinte revérifiée, a pu le remettre en place.
function ready(store, { dir = DIR, integrity = INTEGRITY } = {}) {
  if (present(dir)) return true;
  try { unpack(fs.readFileSync(kept(store)), dir, integrity); return present(dir); } catch { return false; }
}

const missing = (why) => new ProviderError('missing', `composant Claude ${why}`);

async function ask(vscode, store, { dir, get, integrity }) {
  const yes = 'Télécharger';
  const choice = await vscode.window.showInformationMessage('Aiguilleur : télécharger le composant Claude ?',
    { modal: true, detail: `Claude Code et Ollama Cloud ont besoin, pour agir sur tes fichiers, du Claude Agent SDK d’Anthropic (${VERSION}, environ 2 Mo). Il est soumis aux conditions d’Anthropic et n’est pas fourni avec l’extension. Il sera téléchargé depuis registry.npmjs.org.` }, yes);
  if (choice !== yes) throw missing('non téléchargé');
  try {
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Aiguilleur : téléchargement du composant Claude…' }, async () => {
      const archive = await get();
      unpack(archive, dir, integrity);
      keep(archive, store);
    });
  } catch (e) { throw missing(`non installé : ${e.message}`); }
}

// Une seule question à la fois, même si plusieurs demandes arrivent ; « Arrêter » n'attend pas la réponse.
let pending;
function ensure(vscode, signal, store, { dir = DIR, get = download, integrity = INTEGRITY } = {}) {
  if (!pending && ready(store, { dir, integrity })) return Promise.resolve();
  pending = pending || ask(vscode, store, { dir, get, integrity }).finally(() => { pending = undefined; });
  if (!signal) return pending;
  return new Promise((resolve, reject) => {
    const stop = () => reject(new ProviderError('cancel', 'Arrêté'));
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

module.exports = { ensure, ready, present, unpack, download, VERSION, INTEGRITY, DIR };
