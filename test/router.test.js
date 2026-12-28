'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { classify, plan, candidates, stronger } = require('../src/router');

const providers = (p) => p.steps.map((s) => s.provider);

test('une demande courante est simple', () => {
  assert.equal(classify('Résume ce texte').tier, 'simple');
  assert.equal(classify('bonjour').tier, 'simple');
});

test('un seul mot difficile donne une tâche moyenne', () => {
  assert.equal(classify('parlons de sécurité').tier, 'moyenne');
});

test('un bug de concurrence avec du code à produire est difficile', () => {
  assert.equal(classify("J'ai un deadlock dans mon code").tier, 'difficile');
});

test('le code joint compte, et un long contexte davantage', () => {
  assert.equal(classify('regarde', { attachedChars: 100 }).tier, 'moyenne');
  assert.equal(classify('regarde', { attachedChars: 7000 }).tier, 'difficile');
});

test('une courte relance garde le niveau précédent, sauf si elle est courante', () => {
  assert.equal(classify('et pourquoi ?', { previousTier: 'difficile' }).tier, 'difficile');
  assert.equal(classify('merci', { previousTier: 'difficile' }).tier, 'simple');
});

test("l'ordre par défaut suit le niveau", () => {
  assert.deepEqual(providers(plan('simple')), ['ollama', 'antigravity', 'codex', 'claude']);
  assert.deepEqual(providers(plan('moyenne')), ['antigravity', 'codex', 'ollama', 'claude']);
  assert.deepEqual(providers(plan('difficile')), ['claude', 'codex', 'antigravity', 'claude']);
});

test("un service bloqué n'est pas essayé, et c'est signalé", () => {
  const p = plan('difficile', { claude: { blocked: true } });
  assert.deepEqual(providers(p), ['codex', 'antigravity']);
  assert.deepEqual(p.notes, ['claude (opus) : limite atteinte']);
});

test('un quota presque épuisé passe en dernier', () => {
  const p = plan('difficile', { claude: { remaining: 0.05 } }, 0.1);
  assert.deepEqual(providers(p), ['codex', 'antigravity', 'claude', 'claude']);
  assert.deepEqual(p.notes, ['claude (opus) : quota presque épuisé']);
});

test("l'ordre choisi dans les réglages est suivi", () => {
  const order = { difficile: ['ollama', 'claude'] };
  assert.deepEqual(providers(plan('difficile', {}, 0.1, { order })), ['ollama', 'claude']);
  assert.equal(plan('difficile', {}, 0.1, { order }).steps[0].size, 'large');
});

test('une IA désactivée disparaît de tous les niveaux, même placée en tête', () => {
  for (const tier of ['simple', 'moyenne', 'difficile']) {
    assert.ok(!providers(plan(tier, {}, 0.1, { enabled: { claude: false } })).includes('claude'));
  }
});

test('les doublons et les noms inconnus sont ignorés ; une liste vide ne donne rien', () => {
  assert.deepEqual(candidates('simple', { order: { simple: ['claude', 'claude', 'inconnu'] } }), [{ provider: 'claude', model: undefined }]);
  assert.deepEqual(candidates('simple', { order: { simple: [] } }), []);
});

test('tous les services bloqués : aucun essai', () => {
  const off = { blocked: true };
  assert.deepEqual(plan('simple', { claude: off, antigravity: off, codex: off, ollama: off }).steps, []);
});

test('relancer monte d’un niveau sans dépasser « difficile »', () => {
  assert.equal(stronger('simple'), 'moyenne');
  assert.equal(stronger('difficile'), 'difficile');
});

// Défauts constatés le 2026-12-28, à corriger à l'étape 7 du plan.
test('« sécurité sociale » ne relève pas de la sécurité informatique', { todo: true }, () => {
  assert.ok(!classify('Explique la sécurité sociale à mes élèves').reasons.includes('sécurité'));
});
test('« approve » n’est pas une démonstration', { todo: true }, () => {
  assert.ok(!classify('Can you approve this wording?').reasons.includes('raisonnement formel'));
});
test("préparer une séquence de cours n'est pas une tâche simple", { todo: true }, () => {
  assert.notEqual(classify('Prépare une séquence de 4 heures sur le budget familial avec évaluation critériée').tier, 'simple');
});

const entries = (p) => p.steps.map((s) => (s.model ? `${s.provider}:${s.model}` : s.provider));

test('l’ordre de départ donne un modèle par niveau', () => {
  assert.deepEqual(entries(plan('simple')), ['ollama:inkling-2-small', 'antigravity:gemini-4-neon-low', 'codex', 'claude:haiku']);
  assert.deepEqual(entries(plan('moyenne')), ['antigravity:gemini-4-neon-medium', 'codex', 'ollama', 'claude:sonnet']);
  assert.deepEqual(entries(plan('difficile')), ['claude:opus', 'codex', 'antigravity:gemini-4-neon-high', 'claude:sonnet']);
});

test('un nom Ollama garde ses « : »', () => {
  const order = { simple: ['ollama:deepseek-v4.1-flash:1214'] };
  assert.equal(plan('simple', {}, 0.1, { order }).steps[0].model, 'deepseek-v4.1-flash:1214');
});

test('les modèles Claude d’Antigravity sont écartés', () => {
  const order = { difficile: ['antigravity:claude-opus-5-5-high', 'antigravity:gemini-4-neon-high'] };
  assert.deepEqual(entries(plan('difficile', {}, 0.1, { order })), ['antigravity:gemini-4-neon-high']);
});

test('Opus bloqué : Sonnet reste essayé', () => {
  const p = plan('difficile', { claude: { models: { opus: { blocked: true } } } });
  assert.deepEqual(entries(p), ['codex', 'antigravity:gemini-4-neon-high', 'claude:sonnet']);
});
