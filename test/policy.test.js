'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { autoAllow, insideProject, grantKey, sandboxAllows } = require('../src/policy');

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

const tool = (toolName, rawInput) => ({ rawInput, _meta: { claudeCode: { toolName } } });
const inBox = (call, more = {}) => sandboxAllows(call, { root, files: [], rules: { ask: ['mcp__a__b'], deny: [] }, ...more });
const bash = (command, more = {}) => tool('Bash', { command, ...more });

test('dans le bac à sable : commandes composées, lectures et recherches passent seules', () => {
  for (const c of ['export PATH=/x:$PATH && npm run verify', 'for f in a b; do echo $f; done', 'rm -rf "$TMPDIR/essai" && X=1 make', 'rm -rf dist/*', 'echo "non poussé"']) assert.ok(inBox(bash(c)), c);
  assert.ok(inBox(tool('Read', { file_path: path.join(elsewhere, 'a.md') })));
  assert.ok(inBox(tool('WebSearch', { query: 'x' })));
});

test('dans le bac à sable, restent demandés : en sortir, pousser, tout effacer, lire un secret, ouvrir un site', () => {
  assert.ok(!inBox(bash('npm test', { dangerouslyDisableSandbox: true })));
  for (const c of ['F=--force; git push $F', 'rm -rf .', 'rm -rf ./', 'rm -rf ~/', 'rm -rf "$HOME"', 'X=1 && rm -rf $X', `rm -rf ${root}/`, 'rm -rf a/.git', 'rm -rf *', 'cd a && rm -r ..']) assert.ok(!inBox(bash(c)), c);
  for (const f of ['~/.ssh/id_ed25519', '/a/.secrets/cle', '.env', '.env.local', '/a/.codex/auth.json', '/a/.claude/.credentials.json', '/a/x.pem']) assert.ok(!inBox(tool('Read', { file_path: f })), f);
  fs.mkdirSync(path.join(elsewhere, '.ssh'), { recursive: true });
  fs.symlinkSync(path.join(elsewhere, '.ssh'), path.join(root, 'innocent'));
  assert.ok(!inBox(tool('Read', { file_path: 'innocent/id' })), 'par un lien');
  assert.ok(!inBox(tool('WebFetch', { url: 'https://a.org' })));
  assert.ok(!inBox(tool('Write', { file_path: '.claude/settings.json' })));
  assert.ok(!inBox(tool('SandboxNetworkAccess', { host: 'a.org' })));
});

test('un réglage qui touche au bac à sable, une règle sur les commandes, un fichier illisible : la question revient', () => {
  const file = path.join(elsewhere, 'settings.json');
  fs.writeFileSync(file, '{"permissions":{}}');
  assert.ok(inBox(bash('X=1 ls'), { files: [file, '/absent.json'] }));
  for (const text of ['{"sandbox":{"excludedCommands":["*"]}}', '{ cassé']) { fs.writeFileSync(file, text); assert.ok(!inBox(bash('X=1 ls'), { files: [file] }), text); }
  assert.ok(!inBox(bash('X=1 ls'), { rules: { ask: ['Bash(ls *)'], deny: [] } }));
  assert.ok(!inBox(bash('X=1 ls'), { rules: { ask: [], deny: ['Read(./prive/**)'] } }));
});
