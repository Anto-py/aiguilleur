'use strict';
// Ce que le modèle de décision voit des pièces jointes : nom, type, taille, et le contenu dans une limite raisonnable.
// Il ne lit que du texte et des images : le texte d'un PDF ou d'un document est extrait ici, sur l'ordinateur.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { findExecutable } = require('./providers');

const MB = 1024 * 1024;
// Limites d'Ollama (https://docs.ollama.com/api/systemone) : 4 images de 4 Mo, 8 Mo en tout.
const MAX = { chars: 20000, images: 4, image: 4 * MB, total: 8 * MB };
const SHOWN = ['image/png', 'image/jpeg', 'image/webp'];

// Un outil absent, lent ou en échec ne bloque rien : le contenu manque, le nom et la taille restent.
function run(cmd, args) {
  const exe = findExecutable(cmd);
  if (!exe) return Promise.resolve(undefined);
  return new Promise((resolve) => execFile(exe, args, { timeout: 3000, maxBuffer: 16 * MB, encoding: 'buffer', windowsHide: true }, (e, out) => resolve(e ? undefined : out)));
}

// Le début et la fin : la consigne d'un document est souvent à l'un des deux.
function excerpt(text, max) {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.75);
  return `${text.slice(0, head)}\n[…]\n${text.slice(head - max)}`;
}

async function open(piece) {
  if (piece.kind === 'text') return { type: piece.lang || 'text', size: `${piece.code.length} characters`, text: piece.code };
  const bytes = fs.statSync(piece.path).size, ext = path.extname(piece.path).slice(1).toLowerCase();
  const about = { type: piece.mime || ext || 'unknown', size: bytes < MB ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / MB).toFixed(1)} MB` };
  if (piece.kind === 'image') return { ...about, image: SHOWN.includes(piece.mime) ? fs.readFileSync(piece.path) : undefined };
  if (piece.kind === 'pdf') {
    const [info, out] = await Promise.all([run('pdfinfo', [piece.path]), run('pdftotext', ['-enc', 'UTF-8', piece.path, '-'])]);
    const pages = Number(/^Pages:\s+(\d+)/m.exec(String(info || ''))?.[1]) || undefined, text = String(out || '').trim();
    // Presque aucun texte : un scan. Sa première page parle pour lui.
    const image = text.length < 40 ? await run('pdftoppm', ['-jpeg', '-singlefile', '-scale-to', '1200', piece.path]) : undefined;
    return { ...about, pages, text, image };
  }
  if (process.platform === 'darwin' && ['docx', 'doc', 'odt', 'rtf'].includes(ext)) return { ...about, text: String(await run('textutil', ['-convert', 'txt', '-stdout', piece.path]) || '').trim() };
  const data = fs.readFileSync(piece.path);
  return { ...about, text: data.includes(0) ? undefined : data.toString('utf8') };
}

// { attachments, images } à joindre à la question jugée. content : false pour n'en dire que le type et la taille.
async function preview(pieces, { content = true } = {}) {
  const opened = await Promise.all(pieces.map(async (p) => { try { return await open(p); } catch { return { type: p.mime || p.kind }; } }));
  const images = [];
  let weight = 0, left = MAX.chars, waiting = opened.filter((o) => o.text).length;
  const attachments = opened.map(({ type, size, pages, text, image }, n) => {
    const about = { type, size, pages };
    if (!content) return about;
    about.name = pieces[n].name;
    if (text) {
      // Ce qu'un petit fichier n'utilise pas profite aux suivants.
      about.content = excerpt(text, Math.floor(left / waiting));
      left -= Math.min(text.length, Math.floor(left / waiting));
      waiting -= 1;
    }
    if (image?.length && image.length <= MAX.image && weight + image.length <= MAX.total && images.length < MAX.images) {
      weight += image.length;
      images.push(image.toString('base64'));
      about.content = `${about.content ? `${about.content}\n` : ''}[${pages ? 'first page shown as ' : ''}image ${images.length}]`;
    }
    return about;
  });
  return { attachments, images };
}

module.exports = { preview, MAX };
