'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const F = require('../src/pieces');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aig-pj-'));
const file = (dir, name, data) => { const p = path.join(dir, name); fs.writeFileSync(p, data); return p; };

test('un texte part dans la demande ; dans le projet, il garde son chemin', () => {
  const root = tmp(), dir = tmp();
  fs.mkdirSync(path.join(root, 'src'));
  const p = F.makePiece({ path: file(path.join(root, 'src'), 'a.js', 'let a;') }, { dir, root });
  assert.equal(p.kind, 'text');
  assert.equal(p.name, path.join('src', 'a.js'));
  assert.match(F.describePiece(p), /let a;/);
});

test('une image et un PDF sont copiés, puis relus à l’envoi', () => {
  const dir = tmp();
  const pieces = ['x.png', 'y.pdf'].map((name) => F.makePiece({ name, data: Buffer.from('abc') }, { dir }));
  assert.deepEqual(pieces.map((p) => p.kind), ['image', 'pdf']);
  assert.ok(pieces.every((p) => p.path.startsWith(dir)));
  const media = F.loadMedia(F.mediaOf(pieces));
  assert.deepEqual(media.map((m) => m.mime), ['image/png', 'application/pdf']);
  assert.equal(media[0].data, Buffer.from('abc').toString('base64'));
});

test('qui lit quoi, d’après les essais', () => {
  const [png, gif, pdf, other] = [{ mime: 'image/png' }, { mime: 'image/gif' }, { mime: 'application/pdf' }, { kind: 'other' }];
  const row = (provider, options) => [png, gif, pdf, other].map((p) => F.reads(provider, p, options));
  assert.deepEqual(row('claude'), [true, true, true, true]);
  assert.deepEqual(row('antigravity', { agent: true }), [true, true, true, false]);
  assert.deepEqual(row('antigravity'), [false, false, false, false]);
  assert.deepEqual(row('codex'), [true, true, false, false]);
  assert.deepEqual(row('ollama', { sees: true }), [true, false, false, false]);
  assert.deepEqual(row('ollama', { sees: false }), [false, false, false, false]);
});

test('un fichier non textuel ou un texte trop long est confié à l’agent', () => {
  const dir = tmp();
  for (const data of [Buffer.from('a\0b'), Buffer.from('é'.repeat(F.LIMITS.textChars + 1))]) {
    const p = F.makePiece({ name: 'gros.docx', data }, { dir });
    assert.equal(p.kind, 'other');
    assert.match(F.describePiece(p), /à ouvrir avec tes outils/);
    // Réservé à Claude, mais jamais chargé dans la demande.
    assert.equal(F.mediaOf([p]).length, 1);
    assert.deepEqual(F.loadMedia(F.mediaOf([p])), []);
  }
});

test('un nom déposé ne permet pas d’écrire ailleurs ; un dossier est refusé', () => {
  const dir = tmp();
  const p = F.makePiece({ name: '../../evasion.png', data: Buffer.from('a') }, { dir });
  assert.equal(path.dirname(p.path), path.join(dir, p.id));
  assert.throws(() => F.makePiece({ path: tmp() }, { dir }), /un par un/);
});

test('image de plus de 5 Mo : refusée', () => {
  assert.throws(() => F.makePiece({ name: 'x.jpg', data: Buffer.alloc(F.LIMITS.image + 1) }, { dir: tmp() }), /5 Mo/);
});

test('retirer une pièce efface la copie, jamais l’original', () => {
  const root = tmp(), dir = tmp();
  const original = file(root, 'gros.bin', Buffer.from('a\0b'));
  const local = F.makePiece({ path: original }, { dir, root });
  const copy = F.makePiece({ name: 'x.png', data: Buffer.from('a') }, { dir });
  F.discard([local, copy], dir);
  assert.ok(fs.existsSync(original));
  assert.ok(!fs.existsSync(copy.path));
});
