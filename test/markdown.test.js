'use strict';
// Le rendu Markdown du webview (media/markdown.js) avec un faux DOM minimal.
const test = require('node:test');
const assert = require('node:assert/strict');
const Markdown = require('../media/markdown');

const text = (data) => ({ nodeType: 3, data });
const element = (tag) => ({
  nodeType: 1, tagName: tag.toUpperCase(), childNodes: [],
  style: {}, className: '', attributes: {},
  setAttribute(k, v) { this.attributes[k] = String(v); },
  append(...kids) { for (const k of kids) this.childNodes.push(typeof k === 'string' ? text(k) : k); },
  get textContent() { return this.childNodes.map((n) => (n.nodeType === 3 ? n.data : n.textContent)).join(''); },
});
const doc = {
  createElement: element,
  createDocumentFragment() {
    return {
      nodeType: 11, childNodes: [],
      append(...kids) { for (const k of kids) this.childNodes.push(typeof k === 'string' ? text(k) : k); },
      get textContent() { return this.childNodes.map((n) => (n.nodeType === 3 ? n.data : n.textContent)).join(''); },
    };
  },
};
const render = (src) => Markdown.render(src, doc);
const walk = (n, tag, out = []) => { if (n.tagName === tag) out.push(n); for (const c of n.childNodes || []) walk(c, tag, out); return out; };

test('un tableau simple : en-tête, lignes, alignements du délimiteur', () => {
  const frag = render('| Nom | Qté |\n|:-----|----:|\n| pommes | 3 |\n| poires | 12 |');
  const tables = walk(frag, 'TABLE');
  assert.equal(tables.length, 1);
  const [table] = tables;
  const head = walk(table, 'TH').map((th) => th.textContent);
  assert.deepEqual(head, ['Nom', 'Qté']);
  const tds = walk(table, 'TD');
  assert.deepEqual(tds.map((td) => td.textContent), ['pommes', '3', 'poires', '12']);
  assert.equal(tds[0].style.textAlign, 'left');
  assert.equal(tds[1].style.textAlign, 'right');
});

test('pipe échappé et pipe dans du code : la cellule ne se coupe pas', () => {
  const frag = render('| a \\| b | c `d|e` f |\n|---|---|\n| 1 \\| 2 | 3 |');
  const tds = walk(frag, 'TD');
  assert.deepEqual(tds.map((td) => td.textContent), ['1 | 2', '3']);
  const ths = walk(frag, 'TH');
  assert.deepEqual(ths.map((th) => th.textContent), ['a | b', 'c d|e f']);
});

test('sans ligne de délimitation, des pipes restent du texte', () => {
  const frag = render('a | b\nc | d');
  assert.equal(walk(frag, 'TABLE').length, 0);
  assert.match(frag.textContent, /a \| b/);
});

test('délimiteur au mauvais nombre de colonnes : pas un tableau', () => {
  const frag = render('| a | b |\n|---|\n| 1 | 2 |');
  assert.equal(walk(frag, 'TABLE').length, 0);
});

test('ligne trop courte complétée par des cellules vides, trop longue tronquée', () => {
  const frag = render('| a | b |\n|---|---|\n| 1 |\n| 2 | 3 | 4 |');
  const rows = walk(frag, 'TR').slice(1); // sans l'en-tête
  assert.deepEqual(rows.map((r) => [...r.childNodes].map((td) => td.textContent)), [['1', ''], ['2', '3']]);
});

test('les cellules acceptent le markdown en ligne', () => {
  const frag = render('| **gras** | `code` |\n|---|---|\n| x | y |');
  assert.equal(walk(frag, 'STRONG').length, 1);
  assert.equal(walk(frag, 'CODE').length, 1);
});

test('le HTML brut dans une cellule reste du texte', () => {
  const frag = render('| <img src=x onerror=alert(1)> |\n|---|\n| <b>gras</b> |');
  assert.equal(walk(frag, 'IMG').length, 0);
  assert.equal(walk(frag, 'B').length, 0);
  assert.match(frag.textContent, /<img src=x/);
});

test('alignement centré et tableau sans pipes en bord', () => {
  const frag = render('a | b\n:-: | ---\n1 | 2');
  const ths = walk(frag, 'TH');
  assert.equal(ths[0].style.textAlign, 'center');
  assert.ok(!ths[1].style.textAlign);
});
