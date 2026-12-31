'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { report, render } = require('../src/setup');

test('une IA prête sur quatre : seuls les prêts comptent', () => {
  const r = report([
    { name: 'Claude Code', enabled: true, ok: true, okText: 'trouvé' },
    { name: 'Antigravity', enabled: true, ok: false, missingText: '« agy » introuvable' },
    { name: 'Codex', enabled: false, ok: false, missingText: 'ignoré' },
    { name: 'Ollama Cloud', enabled: true, ok: false, missingText: 'aucune clé' },
  ]);
  assert.equal(r.ready, 1);
  assert.equal(r.total, 3);
  assert.equal(r.lines[1].state, 'manque');
  assert.equal(r.lines[2].state, 'off');
});

test('une information ne compte ni comme prête ni comme manquante', () => {
  const r = report([
    { name: 'Dossier', enabled: true, ok: null, okText: 'aucun dossier ouvert' },
    { name: 'Claude Code', enabled: true, ok: true, okText: 'trouvé' },
  ]);
  assert.deepEqual([r.ready, r.total], [1, 1]);
  assert.equal(r.lines[0].state, 'info');
});

test('tout est éteint : le bilan le dit sans diviser par zéro', () => {
  const r = report([{ name: 'Codex', enabled: false, ok: false, missingText: 'x' }]);
  assert.equal(r.total, 0);
  assert.match(render(r, 'quand'), /Aucune IA activée/);
});

test('le rendu dit combien d’IA sont prêtes et n’appelle aucun service', () => {
  const r = report([{ name: 'Claude Code', enabled: true, ok: true, okText: 'trouvé' }]);
  const text = render(r, 'moment');
  assert.match(text, /1 IA sur 1/);
  assert.match(text, /sans appeler les services/);
  assert.match(text, /✓ Claude Code : trouvé/);
});

test('les sondes combinent binaire trouvé et connexion (Codex)', () => {
  const { probes } = require('../src/setup');
  const base = { claudePath: 'claude', antigravityPath: 'agy', agyPath: 'agy', codexPath: 'codex',
    enabled: { claude: true, antigravity: true, codex: true, ollama: true } };
  const none = () => false, all = () => true;
  let r = probes(base, { key: undefined, sdkReady: false, find: none, codexAuth: () => false });
  assert.deepEqual(r.map((p) => p.ok), [false, false, false, false]);
  r = probes(base, { key: 'k', sdkReady: true, find: all, codexAuth: () => true });
  assert.deepEqual(r.map((p) => p.ok), [true, true, true, true]);
  // Binaire présent mais pas connecté : Codex reste « pas prêt ».
  r = probes(base, { key: 'k', sdkReady: true, find: all, codexAuth: () => false });
  assert.equal(r.find((p) => p.id === 'codex').ok, false);
});

test('les sondes respectent les interrupteurs et les réglages', () => {
  const { probes } = require('../src/setup');
  const cfg = { claudePath: '/opt/mon-claude', antigravityPath: 'agy', agyPath: 'agy', codexPath: 'codex',
    enabled: { claude: false, antigravity: true, codex: true, ollama: false } };
  const find = (cmd) => (cmd === '/opt/mon-claude' ? '/opt/mon-claude' : null);
  const r = probes(cfg, { key: 'k', sdkReady: false, find, codexAuth: () => false });
  assert.equal(r.find((p) => p.id === 'claude').ok, true); // trouvé, même si désactivé : l'état reste visible
  assert.equal(r.find((p) => p.id === 'claude').enabled, false);
  assert.equal(r.find((p) => p.id === 'ollama').enabled, false);
});
