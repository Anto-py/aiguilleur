'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { autoAllow, insideProject, grantKey } = require('../src/policy');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aig-projet-'));
const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'aig-ailleurs-'));
fs.symlinkSync(elsewhere, path.join(root, 'raccourci'));
fs.symlinkSync(path.join(elsewhere, 'pas_encore.txt'), path.join(root, 'casse.txt'));
const edit = (...paths) => ({ kind: 'edit', locations: paths.map((p) => ({ path: p })) });
const allow = (call, level = 'equilibre') => autoAllow(call, { level, root });

test('dans le projet, y compris un fichier à créer', () => {
  assert.ok(insideProject(root, 'a.txt'));
  assert.ok(insideProject(root, path.join(root, 'sous', 'dossier', 'b.txt')));
});

test('hors du projet : par « .. », chemin absolu, ou lien symbolique', () => {
  for (const file of ['../x', '/etc/hosts', elsewhere, 'raccourci/x.txt', 'casse.txt', root, '']) {
    assert.ok(!insideProject(root, file), file);
  }
});

test('les dossiers qui font exécuter des commandes restent sous contrôle', () => {
  for (const file of ['.git/hooks/pre-commit', '.claude/settings.json', '.vscode/tasks.json', '.GIT/config', 'sous/.husky/x']) {
    assert.ok(!insideProject(root, file), file);
  }
});

test('seules les modifications passent sans demander, et toutes leurs cibles comptent', () => {
  assert.ok(allow(edit('a.txt')));
  assert.ok(!allow(edit('a.txt', '../x')));
  assert.ok(!allow({ ...edit('a.txt'), rawInput: { file_path: '../x' } }));
  assert.ok(!allow({ ...edit('a.txt'), content: [{ type: 'diff', path: '/etc/hosts' }] }));
  assert.ok(!allow({ kind: 'edit' }), 'sans chemin connu');
  for (const kind of ['execute', 'delete', 'move', 'fetch', 'read', 'other']) assert.ok(!allow({ ...edit('a.txt'), kind }), kind);
  assert.ok(!allow(edit('a.txt'), 'prudent'));
});

const run = (command, more = {}) => ({ kind: 'execute', rawInput: { command, ...more } });
const site = (host) => ({ kind: 'other', rawInput: { host }, _meta: { claudeCode: { toolName: 'SandboxNetworkAccess' } } });

test('« pour cette conversation » : cette commande exacte ou ce site, rien de plus large', () => {
  assert.equal(grantKey(run('npm test')), grantKey(run('npm test')));
  assert.notEqual(grantKey(run('npm test')), grantKey(run('npm test && rm x')));
  assert.notEqual(grantKey(run('npm test')), grantKey(run('npm test', { dangerouslyDisableSandbox: true })), 'hors du bac à sable, c’est une autre demande');
  assert.notEqual(grantKey(run('npm test', { cwd: '/a' })), grantKey(run('npm test', { cwd: '/b' })));
  assert.equal(grantKey(site('a.org')), grantKey(site('a.org')));
  assert.notEqual(grantKey(site('a.org')), grantKey(site('b.org')));
});

test('ni un fichier, ni un envoi forcé, ni un outil inconnu ne s’autorisent d’avance', () => {
  for (const c of ['git push --force', 'git push -f origin main', 'git -C x push --force-with-lease', 'git push origin +main', 'git push origin --delete main', 'git push origin :main']) assert.equal(grantKey(run(c)), undefined, c);
  assert.ok(grantKey(run('git push origin main')));
  assert.equal(grantKey(edit('a.txt')), undefined);
  assert.equal(grantKey({ kind: 'other', rawInput: { host: 'a.org' } }), undefined);
});
