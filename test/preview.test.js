'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { preview, MAX } = require('../src/preview');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aig-apercu-'));
const file = (name, data) => { const p = path.join(dir, name); fs.writeFileSync(p, data); return p; };
const text = (name, code) => ({ kind: 'text', name, lang: 'md', code });

test('un texte part en entier ; trop long, le début et la fin, et les petits laissent leur place', async () => {
  const { attachments: [a, b] } = await preview([text('a.md', 'court'), text('b.md', `DEBUT${'x'.repeat(50000)}FIN`)]);
  assert.equal(a.content, 'court');
  assert.match(b.content, /^DEBUT[\s\S]*\[…\][\s\S]*FIN$/);
  assert.ok(b.content.length > MAX.chars * 0.9 && b.content.length <= MAX.chars + 10);
  assert.equal(b.size, '50008 characters');
});

test('une image est montrée si Clef l’accepte ; sinon, son type et sa taille', async () => {
  const image = (name, mime, size = 3) => ({ kind: 'image', name, mime, path: file(name, Buffer.alloc(size, 1)) });
  const r = await preview([image('a.png', 'image/png'), image('b.gif', 'image/gif'), image('c.jpg', 'image/jpeg', MAX.image + 1)]);
  assert.equal(r.images.length, 1);
  assert.deepEqual(r.attachments.map((a) => a.content), ['[image 1]', undefined, undefined]);
  assert.equal(r.attachments[2].size, '4.0 MB');
});

test('pièce illisible, disparue ou binaire : jamais d’erreur', async () => {
  const r = await preview([{ kind: 'pdf', name: 'x.pdf', mime: 'application/pdf', path: file('x.pdf', 'pas un pdf') },
    { kind: 'image', name: 'y.png', mime: 'image/png', path: path.join(dir, 'absent.png') },
    { kind: 'other', name: 'z.zip', path: file('z.zip', Buffer.from('a\0b')) }]);
  assert.deepEqual([r.attachments.map((a) => a.name), r.images], [['x.pdf', 'y.png', 'z.zip'], []]);
  assert.ok(r.attachments.every((a) => !a.content));
});
