'use strict';
// Pièces jointes : vérifiées à l'ajout. Le texte part dans la demande ; les images et les PDF
// sont copiés puis relus à l'envoi ; le reste est confié à l'agent, qui l'ouvre lui-même.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { insideProject } = require('./policy');

const MB = 1024 * 1024;
const IMAGES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const LIMITS = { count: 10, textChars: 50000, image: 5 * MB, file: 20 * MB, resend: 20 * MB };
const newId = () => crypto.randomBytes(6).toString('hex');

function asText(data) {
  if (data.includes(0)) return undefined;
  try { return new TextDecoder('utf-8', { fatal: true }).decode(data); } catch { return undefined; }
}

function copy(dir, id, name, data) {
  const target = path.join(dir, id);
  fs.mkdirSync(target, { recursive: true });
  const file = path.join(target, name);
  fs.writeFileSync(file, data);
  return file;
}

// source : { path } (fichier sur le disque) ou { name, data } (déposé depuis le Finder).
function makePiece(source, { dir, root }) {
  const base = path.basename(source.path || source.name || '').replace(/[\x00-\x1f\x7f`]/g, '') || 'fichier';
  if (source.path) {
    const stat = fs.statSync(source.path);
    if (!stat.isFile()) throw new Error(`« ${base} » n’est pas un fichier : joins les fichiers un par un.`);
    if (stat.size > LIMITS.file) throw new Error(`« ${base} » dépasse 20 Mo.`);
  }
  const data = source.path ? fs.readFileSync(source.path) : source.data;
  if (data.length > LIMITS.file) throw new Error(`« ${base} » dépasse 20 Mo.`);
  // Un fichier du projet garde son chemin : l'agent doit modifier l'original, pas une copie.
  const local = !!(root && source.path && insideProject(root, source.path));
  const name = local ? path.relative(fs.realpathSync(root), fs.realpathSync(source.path)) : base;
  const id = newId(), ext = path.extname(base).toLowerCase();
  const mime = IMAGES[ext] || (ext === '.pdf' ? 'application/pdf' : undefined);
  if (mime) {
    if (mime !== 'application/pdf' && data.length > LIMITS.image) throw new Error(`« ${base} » : une image ne doit pas dépasser 5 Mo.`);
    return { id, name, kind: mime === 'application/pdf' ? 'pdf' : 'image', mime, path: copy(dir, id, base, data) };
  }
  const code = asText(data);
  if (code !== undefined && code.length <= LIMITS.textChars) return { id, name, kind: 'text', lang: ext.slice(1), code };
  return { id, name, kind: 'other', path: local ? source.path : copy(dir, id, base, data) };
}

// Les anciennes conversations gardaient un seul fichier texte dans « file ».
const piecesOf = (item) => item.files || (item.file ? [{ kind: 'text', ...item.file }] : []);

function describePiece(p) {
  if (p.kind === 'image') return `[Image jointe : ${p.name}]`;
  if (p.kind === 'pdf') return `[PDF joint : ${p.name}]`;
  if (p.kind === 'other') return `[Fichier joint : ${p.name}, à ouvrir avec tes outils : ${p.path}]`;
  return `Fichier ${p.name} :\n\`\`\`${p.lang}\n${p.code}\n\`\`\``;
}

// Ce qui ne part pas dans le texte de la demande : toutes les IA ne savent pas l'ouvrir.
const mediaOf = (pieces) => pieces.filter((p) => p.kind !== 'text');

// Ce que chaque IA a lu à l'essai (SPECS.md, « Qui lit quoi »), pas ce qu'elle annonce : Codex dit accepter les PDF et ne les lit pas.
// agent : Antigravity ne reçoit de pièces qu'en agent ; sees : ce modèle d'Ollama voit-il les images ?
function reads(provider, piece, { agent, sees } = {}) {
  if (provider === 'claude') return true;
  const image = !!piece.mime?.startsWith('image/');
  if (provider === 'antigravity') return !!agent && (image || piece.mime === 'application/pdf');
  if (provider === 'codex') return image;
  return !!sees && ['image/png', 'image/jpeg'].includes(piece.mime);
}

// Relit les images et PDF, les plus récents d'abord, sans dépasser la taille d'une demande.
function loadMedia(media) {
  const out = [];
  let total = 0;
  // Les autres fichiers n'ont pas de type : l'agent les ouvre lui-même.
  for (const m of media.filter((x) => x.mime).reverse()) {
    let data;
    try { data = fs.readFileSync(m.path); } catch { continue; }
    if (total + data.length > LIMITS.resend) break;
    total += data.length;
    out.unshift({ name: m.name, mime: m.mime, path: m.path, data: data.toString('base64') });
  }
  return out;
}

// Ne supprime que les copies faites par l'extension, jamais un original.
function discard(pieces, dir) {
  for (const p of pieces) {
    if (p.path && p.id && path.dirname(p.path) === path.join(dir, p.id)) fs.rmSync(path.join(dir, p.id), { recursive: true, force: true });
  }
}

module.exports = { makePiece, piecesOf, describePiece, mediaOf, reads, loadMedia, discard, newId, LIMITS };
