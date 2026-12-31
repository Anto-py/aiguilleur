'use strict';
// Dictée vocale, la même pour toutes les IA : elle remplit le champ de saisie et n'envoie rien.
// Les composants et le modèle ne sont pas dans le .vsix : ils sont pris en ligne, avec ton accord, au premier usage.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const cp = require('child_process');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { unpack } = require('./sdk');

const MIC = '5.8.0', WHISPER = '1.2.0-rc.4';
// Empreintes publiées par npm. Pas de composant de micro pour les Mac Intel : le bouton y reste caché.
const COMMON = ['decibri', MIC, 'sha512-mAIFQ0jMmGj4UqF56UDHtX53PvUMpEE4odTUfhvR8ejG2VvohiSPc4hSk83IUNRxj1unrEuSeF0G6RPtaegR6Q=='];
const TARGETS = {
  'darwin-arm64': [
    ['@decibri/decibri-darwin-arm64', MIC, 'sha512-dv86BvRoP+IlS/ucJ73vGP/mzGgRcLvyoS0MxoCAkSnrlWKFhKzW6fbm7rqberIkODsiJPHjUfXuSIAd06KC+g=='],
    ['@fugood/node-whisper-darwin-arm64', WHISPER, 'sha512-ZTQvSXmol990+oSY5x15OvQX1WL4dAJCqVxLZtrE0NrKbdRbDR+YbY4/ejJThu77KznkEZDr1SwOMelYIHcxOQ=='],
  ],
  'win32-x64': [
    ['@decibri/decibri-win32-x64-msvc', MIC, 'sha512-pAmKh6fp3VLaOVD6bChCZFLqThM+pzohb/2BYDN99+3thrb9/cZYgfTocXZ/WjRuHHvR6ErjgQ1wed63unQKYQ=='],
    ['@fugood/node-whisper-win32-x64', WHISPER, 'sha512-ZT00MPcYP8ao497+Gccp1WaF6ZnbC2X8qr2ZT6JOBR1SFwuW9P/wNp30Eg/Mm0Ap8D8smGOs19f47GUHVgIYwQ=='],
  ],
  'win32-arm64': [
    ['@decibri/decibri-win32-arm64-msvc', MIC, 'sha512-FS1yvuj0UpG9WDTG3JIcDR1UyGDBNKw+Ht7LVhqJDs4uoJmSnrMTTuHzqyY5QuznVE6jyFkTCIl+/XKku48GoA=='],
    ['@fugood/node-whisper-win32-arm64', WHISPER, 'sha512-7AgpvxNnYp1w5pgZS7emmOlDDVMrHc6UzJOx8wNfcVPOzefpje0lDGDdIxybSh5QEHyECDgzMntmhgc12KtXtA=='],
  ],
  'linux-x64': [
    ['@decibri/decibri-linux-x64-gnu', MIC, 'sha512-+43s3AzpktZiDy2ws47v59TzUivhFo8TQYUKU/EcDdRRebYCnlEHGSeoSDkjI30lW4m85nURETfxEWsGbKtcGg=='],
    ['@fugood/node-whisper-linux-x64', WHISPER, 'sha512-O/0HIdlhTQTscsI+iqfd5hNxgbuXghOqYudumT+J/p9gb+l7M54xuI/u2NXEstaNCnHOsrLhO7JYhKYBXmdIeA=='],
  ],
  'linux-arm64': [
    ['@decibri/decibri-linux-arm64-gnu', MIC, 'sha512-wlzVMVh5aWzVyZgaSNJ0ZfpUfyGsb+plNGdlEcg5bLZ5KFhnT5D/y9YBA+Q+NKLdyzO/mgrsuZpf9VS6ZDJHbw=='],
    ['@fugood/node-whisper-linux-arm64', WHISPER, 'sha512-J31xPAuJpCbd+mPEDcpNEAzDOJMaODw152EVziwNrVoqofdG7zcDGXPkUokvFcwBgtwgOOEvXjW7yT1+7NaS4g=='],
  ],
};
// Une version précise de chaque dépôt : le fichier ne peut pas changer sous le même nom.
const HUB = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/';
const MODELS = {
  leger: { file: 'ggml-small-q5_1.bin', from: HUB, size: 190085487, sha256: 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb' },
  precis: { file: 'ggml-large-v3-turbo-q5_0.bin', from: HUB, size: 574041195, sha256: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2' },
};
const DETECTOR = { file: 'ggml-silero-v6.2.0.bin', from: 'https://huggingface.co/ggml-org/whisper-vad/resolve/9ffd54a1e1ee413ddf265af9913beaf518d1639b/', size: 885098, sha256: '2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987' };
const SHARED = path.join(os.homedir(), '.cache', 'whisper.cpp'); // là où whisper.cpp range souvent ses modèles
const LONGEST = 5 * 60000, IDLE = 5 * 60000;

const target = () => `${process.platform}-${process.arch}`;
const megas = (n) => `${Math.round(n / 1e6)} Mo`;

// Les fichiers de la dictée : ce qui est là, ce qui manque.
class Files {
  constructor(store, { shared = SHARED, packages = [COMMON, ...(TARGETS[target()] || [])], get = fetch } = {}) {
    Object.assign(this, { store, shared, packages, get });
    this.engine = path.join(store, `moteur-${MIC}-${WHISPER}`);
    this.modules = path.join(this.engine, 'node_modules');
  }
  missing() {
    return this.packages.filter(([name, version]) => {
      try { return JSON.parse(fs.readFileSync(path.join(this.modules, name, 'package.json'), 'utf8')).version !== version; } catch { return true; }
    });
  }
  // Un modèle déjà sur la machine sert tel quel. Seuls les fichiers que l'on télécharge voient leur empreinte vérifiée.
  find({ file, size }) {
    return [this.store, this.shared].map((dir) => path.join(dir, file)).find((f) => { try { return fs.statSync(f).size === size; } catch { return false; } });
  }
  async package([name, version, integrity], signal) {
    const r = await this.get(`https://registry.npmjs.org/${name}/-/${name.split('/').pop()}-${version}.tgz`, { signal });
    if (!r.ok) throw new Error(`réponse ${r.status} de registry.npmjs.org`);
    unpack(Buffer.from(await r.arrayBuffer()), path.join(this.modules, name), integrity);
  }
  // Écrit à côté puis renomme : un téléchargement interrompu ne passe pas pour un modèle.
  async model({ file, from, size, sha256 }, signal, onBytes = () => {}) {
    const r = await this.get(from + file, { signal });
    if (!r.ok) throw new Error(`réponse ${r.status} de huggingface.co`);
    fs.mkdirSync(this.store, { recursive: true });
    const tmp = path.join(this.store, `${file}.${process.pid}.tmp`), hash = crypto.createHash('sha256');
    try {
      await pipeline(Readable.fromWeb(r.body), async function* (source) { for await (const b of source) { hash.update(b); onBytes(b.length); yield b; } }, fs.createWriteStream(tmp), { signal });
      if (fs.statSync(tmp).size !== size || hash.digest('hex') !== sha256) throw new Error('l’empreinte du fichier reçu ne correspond pas');
      fs.renameSync(tmp, path.join(this.store, file));
    } finally { fs.rmSync(tmp, { force: true }); }
  }
  // Les composants des versions passées.
  clean() {
    for (const f of fs.readdirSync(this.store)) {
      if (!f.startsWith('moteur-') || f === path.basename(this.engine)) continue;
      try { fs.rmSync(path.join(this.store, f), { recursive: true, force: true }); } catch { /* encore ouvert ailleurs */ }
    }
  }
}

// Demande l'accord s'il manque quelque chose. Rend le modèle à employer, ou rien si c'est refusé.
async function install(vscode, files, wanted) {
  const known = Object.hasOwn(MODELS, wanted) ? wanted : ['precis', 'leger'].find((k) => files.find(MODELS[k]));
  const packages = files.missing(), listen = !files.find(DETECTOR);
  if (known && files.find(MODELS[known]) && !packages.length && !listen) return known;
  const needs = !known || !files.find(MODELS[known]);
  const choices = known ? [['Télécharger', known]] : [[`Modèle léger (${megas(MODELS.leger.size)})`, 'leger'], [`Modèle précis (${megas(MODELS.precis.size)})`, 'precis']];
  const detail = ['La transcription se fait sur cet ordinateur : ta voix n’est envoyée nulle part.',
    packages.length ? 'À télécharger : deux composants libres pour le micro et la transcription (quelques dizaines de Mo, registry.npmjs.org).' : '',
    needs ? `${packages.length ? 'Et un' : 'À télécharger : un'} modèle Whisper (huggingface.co)${known ? `, ${megas(MODELS[known].size)}` : '. Le léger convient à un ordinateur modeste, le précis se trompe moins'}.` : ''].filter(Boolean).join('\n\n');
  const answer = await vscode.window.showInformationMessage('Aiguilleur : installer la dictée vocale ?', { modal: true, detail }, ...choices.map(([text]) => text));
  const model = choices.find(([text]) => text === answer)?.[1];
  if (!model) return undefined;
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Aiguilleur : installation de la dictée', cancellable: true }, async (progress, token) => {
    const stop = new AbortController();
    token.onCancellationRequested(() => stop.abort());
    // Rien reçu pendant une minute : la connexion est perdue.
    let quiet;
    const alive = () => { clearTimeout(quiet); quiet = setTimeout(() => stop.abort(new Error('connexion perdue')), 60000); };
    const todo = [DETECTOR, MODELS[model]].filter((m) => !files.find(m)), total = todo.reduce((n, m) => n + m.size, 0);
    let got = 0, shown = 0;
    try {
      alive();
      for (const p of packages) { progress.report({ message: 'composants…' }); await files.package(p, stop.signal); alive(); }
      for (const m of todo) {
        await files.model(m, stop.signal, (n) => {
          alive(); got += n;
          const percent = Math.floor((got / total) * 100);
          if (percent > shown) { progress.report({ message: `modèle, ${percent} %`, increment: percent - shown }); shown = percent; }
        });
      }
      files.clean();
    } catch (e) {
      if (token.isCancellationRequested) throw Object.assign(new Error('Installation annulée.'), { cancelled: true });
      throw stop.signal.aborted ? stop.signal.reason : e;
    } finally { clearTimeout(quiet); }
  });
  return model;
}

function explain({ code, text }, app) {
  const where = process.platform === 'darwin' ? `Réglages Système › Confidentialité et sécurité › Microphone, autorise ${app}`
    : process.platform === 'win32' ? 'Paramètres › Confidentialité et sécurité › Microphone, autorise les applications de bureau' : 'les réglages du système, vérifie le micro';
  if (code === 'mute') return `Le micro n’envoie aucun son. Dans ${where}, et vérifie qu’il n’est pas coupé.`;
  if (code === 'PERMISSION_DENIED') return `Le micro est refusé. Dans ${where}, puis relance l’éditeur.`;
  return `Dictée impossible : ${text}`;
}

// États : off, installing, preparing (le micro s'ouvre), listening, writing (transcription).
class Dictation {
  constructor({ vscode, store, post, settings, files = new Files(store), fork = cp.fork, idle = IDLE, longest = LONGEST, supported = !!TARGETS[target()] }) {
    Object.assign(this, { vscode, post, settings, files, fork, idle, longest });
    // À distance (SSH, conteneur), l'extension tourne sur l'autre machine, sans ton micro.
    this.available = supported && !vscode.env?.remoteName;
    this.state = 'off';
  }
  show(note) { this.post({ type: 'dictation', available: this.available, state: this.state, since: this.since, note }); }
  move(state, note) {
    clearTimeout(this.timer);
    this.state = state;
    this.since = state === 'listening' ? Date.now() : undefined;
    if (state === 'listening') this.timer = setTimeout(() => this.stop(), this.longest);
    if (state === 'off' && this.worker) this.timer = setTimeout(() => this.kill(), this.idle);
    this.show(note);
  }
  // Le bouton : commence, finit, ou renonce à une attente.
  async toggle() {
    if (!this.available || this.state === 'installing') return;
    if (this.state === 'off') await this.start();
    else if (this.state === 'listening') this.stop();
    else this.cancel();
  }
  async start() {
    this.move('installing');
    const { model: wanted, language } = this.settings();
    let model;
    try { model = await install(this.vscode, this.files, wanted); } catch (e) { return this.move('off', e.cancelled ? e.message : `Dictée non installée : ${e.message}`); }
    if (this.gone) return;
    if (!model) return this.move('off');
    // Un réglage non enregistré ne doit pas empêcher de dicter.
    if (model !== wanted) try { await this.vscode.workspace.getConfiguration('aiguilleur').update('dictation.model', model, this.vscode.ConfigurationTarget.Global); } catch { /* redemandé la prochaine fois */ }
    const args = [this.files.modules, this.files.packages.at(-1)[0], this.files.find(MODELS[model]), this.files.find(DETECTOR), language];
    if (this.args !== args.join('\n')) this.kill(); // un autre modèle ou une autre langue
    this.worker = this.worker || this.launch(args);
    this.move('preparing');
    this.worker.send('start');
  }
  launch(args) {
    this.args = args.join('\n');
    const worker = this.fork(path.join(__dirname, 'dictation_worker.js'), args, { execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
    const mine = (fn) => (x) => { if (this.worker === worker) fn(x); };
    worker.on('message', mine((m) => this.receive(m)));
    worker.on('error', mine((e) => this.lost(e.message)));
    worker.on('exit', mine((code) => this.lost(`le programme s’est arrêté (code ${code})`)));
    return worker;
  }
  lost(why) { this.worker = undefined; if (this.state !== 'off') this.move('off', `Dictée impossible : ${why}`); }
  receive(m) {
    if (m.type === 'listening' && this.state === 'preparing') { this.device = m.device; this.move('listening'); }
    else if (m.type === 'text' && this.state === 'writing') {
      if (m.text) this.post({ type: 'dictation-text', text: m.text });
      this.move('off', m.text ? undefined : m.why === 'mute' ? explain({ code: 'mute' }, this.app) : `Aucune parole entendue${this.device ? ` (micro : ${this.device})` : ''}.`);
    } else if (m.type === 'error' && this.state !== 'off') { const note = explain(m, this.app); this.kill(); this.move('off', note); }
  }
  get app() { return this.vscode.env?.appName || 'l’éditeur'; }
  stop() { if (this.state === 'listening') { this.move('writing'); this.worker.send('stop'); } }
  cancel() {
    if (this.state === 'listening') this.worker.send('cancel');
    else if (['preparing', 'writing'].includes(this.state)) this.kill();
    else return;
    this.move('off');
  }
  kill() { const w = this.worker; this.worker = undefined; w?.kill(); }
  dispose() { this.gone = true; clearTimeout(this.timer); this.kill(); }
}

module.exports = { Dictation, Files, install, explain, MODELS, DETECTOR, TARGETS, COMMON };
