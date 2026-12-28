'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { History, pickConversation, titleOf, newId } = require('../src/history');

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aiguilleur-hist-'));
const talk = (text) => [{ role: 'user', text }, { role: 'assistant', text: 'ok' }];

test('une conversation enregistrée se relit, et la liste met la plus récente d’abord', async () => {
  const h = new History(temp()), a = newId(), b = newId();
  h.save(a, talk('première'));
  await new Promise((r) => setTimeout(r, 5));
  h.save(b, talk('seconde'));
  assert.deepEqual(h.read(a).items, talk('première'));
  assert.deepEqual(h.list().map((c) => c.title), ['seconde', 'première']);
});

test('une conversation vidée disparaît, un fichier illisible est laissé de côté', () => {
  const dir = temp(), h = new History(dir), id = newId();
  h.save(id, talk('x'));
  h.save(id, []);
  fs.writeFileSync(path.join(dir, `${newId()}.json`), '{ coupé');
  assert.deepEqual(h.list(), []);
});

test('un identifiant ne permet pas de sortir du dossier', () => {
  const h = new History(temp());
  assert.throws(() => h.remove('../../important'), /invalide/);
  assert.equal(h.read('../../important'), undefined);
});

test('le titre est la première vraie question, sur une ligne et coupé', () => {
  assert.equal(titleOf([{ role: 'user', text: 'Continuer', handoff: true }, { role: 'user', text: 'deux\n lignes' }]), 'deux lignes');
  assert.equal(titleOf([{ role: 'user', text: 'a'.repeat(200) }]).length, 80);
  assert.equal(titleOf([]), 'Sans titre');
});

test('la liste marque les réponses en cours (sans corbeille) et les réponses non lues', () => {
  const picker = { show() {}, onDidAccept() {}, onDidTriggerItemButton() {}, onDidHide() {} };
  const vscode = { window: { createQuickPick: () => picker }, ThemeIcon: class {} };
  const date = new Date().toISOString();
  pickConversation({ vscode, current: () => 'x', open() {}, remove() {},
    list: () => [{ id: 'a', title: 'A', date, busy: true, working: true }, { id: 'b', title: 'B', date, unread: true }, { id: 'c', title: 'C', date }] });
  assert.match(picker.items[0].description, /^en cours/);
  assert.equal(picker.items[0].buttons.length, 0);
  assert.match(picker.items[1].label, /^\$\(circle-filled\) B$/);
  assert.match(picker.items[1].description, /^non lu · /);
  assert.equal(picker.items[1].buttons.length, 1);
  assert.ok(!/en cours|non lu/.test(picker.items[2].description));
  assert.equal(picker.items[2].buttons.length, 1);
});

test('la liste : Entrée reprend, la corbeille supprime seulement après confirmation', () => {
  const h = new History(temp()), id = newId(), opened = [], removed = [];
  h.save(id, talk('question'));
  const on = {};
  const picker = { show() {}, hide() {}, dispose() {}, onDidAccept: (f) => { on.accept = f; },
    onDidTriggerItemButton: (f) => { on.button = f; }, onDidHide: () => {} };
  const vscode = { window: { createQuickPick: () => picker }, ThemeIcon: class { constructor(n) { this.id = n; } } };
  pickConversation({ vscode, list: () => h.list(), current: () => id, open: (i) => opened.push(i), remove: (i) => removed.push(i) });
  assert.match(picker.items[0].description, /ouverte/);
  picker.selectedItems = [picker.items[0]];
  on.accept();
  assert.deepEqual(opened, [id]);
  on.button({ item: picker.items[0] });
  assert.deepEqual(removed, []);
  assert.match(picker.items[0].detail, /définitivement/);
  on.button({ item: picker.items[0] });
  assert.deepEqual(removed, [id]);
});
