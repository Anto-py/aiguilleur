'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { phrase, said } = require('../src/phrase');
const run = (command, more) => phrase({ kind: 'execute', title: 'x', rawInput: { command, ...more } });

test('la phrase de l’IA passe d’abord, la commande exacte reste jointe', () => {
  assert.deepEqual(run('rm -rf dist', { description: 'Efface\n le dossier  dist' }), { title: 'Efface le dossier dist', command: 'rm -rf dist' });
  assert.equal(run('ls', { toolSummary: 'Liste le dossier' }).title, 'Liste le dossier');
  assert.equal(run('ls', { description: 'x'.repeat(500) }).title.length, 160);
  assert.equal(said({ rawInput: { description: '  ' } }), undefined);
});

test('sans phrase de l’IA (Codex) : un libellé pour ce qui ne fait que regarder', () => {
  for (const [command, title] of [
    ["/bin/zsh -lc 'wc -l a.txt && ls -la && cat a.txt'", 'Compte des lignes, liste des fichiers, lit des fichiers'],
    ['cd src && rg -n "a|b; rm x" . | head -5', 'Cherche dans des fichiers'],
    ["sed -n '1,20p' a.js 2>/dev/null", 'Lit des fichiers'],
    ['git status --short', 'Regarde l’état du projet (git)'],
    ['npm test 2>&1 | tail -5', 'Lance les tests'],
  ]) assert.equal(run(command).title, title, command);
});

test('un seul morceau douteux, et le libellé ne prétend rien', () => {
  for (const command of ['rm x', 'ls && rm x', 'ls; rm x', 'ls\nrm x', 'ls & rm x', 'cat a > b', 'cat $(rm x)', 'cat `rm x`', 'cat "$(rm x)"', 'find . -delete', 'find . -exec rm {} +',
    'sed -i s/a/b/ x', "sed -n '1w x' y", 'ls | xargs rm', 'ls | sort -o x', 'ls | tee x', 'ls || rm x', 'git push', 'rg --pre ./x a', 'git diff --output=x', 'python3 -c "print(1)"', 'lsof', 'pwd']) assert.equal(run(command).title, 'Lance une commande', command);
});

test('fichiers, recherches et sites se disent en français ; un outil inconnu garde son nom', () => {
  const local = (f) => f.replace('/p/', '');
  assert.equal(phrase({ kind: 'read', title: 'Read File', rawInput: {} }).title, 'Lit un fichier');
  assert.equal(phrase({ kind: 'read', title: 'File a.txt', rawInput: { Path: '/p/a.txt' } }, local).title, 'Lit a.txt');
  assert.equal(phrase({ kind: 'edit', title: 'Edit', rawInput: { file_path: '/p/b.js' } }, local).title, 'Modifie b.js');
  assert.equal(phrase({ kind: 'edit', title: 'Write', rawInput: { file_path: '/p/b.js' }, _meta: { claudeCode: { toolName: 'Write' } } }, local).title, 'Écrit b.js');
  for (const [title, attendu] of [['List files', 'Liste les fichiers'], ["List files in '/p/src'", 'Liste les fichiers de src'], ["Read file 'a.txt'", 'Lit a.txt'], ['View Image a.png', 'Lit a.png']]) assert.equal(phrase({ kind: 'read', title }, local).title, attendu);
  assert.equal(phrase({ kind: 'edit', title: 'Edit files' }).title, 'Modifie un fichier');
  assert.equal(phrase({ kind: 'search', rawInput: { pattern: 'quota' } }).title, 'Cherche « quota »');
  assert.equal(phrase({ kind: 'fetch', rawInput: { url: 'https://exemple.be/a?b' } }).title, 'Se connecte à exemple.be');
  assert.equal(phrase({ kind: 'execute', title: 'Terminal', rawInput: {} }).title, 'Prépare une commande');
  assert.equal(phrase({ kind: 'other', title: 'mcp__x__liste' }).title, 'mcp__x__liste');
});
