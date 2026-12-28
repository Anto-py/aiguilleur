'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { classify, plan, stronger } = require('../src/router');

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

test("l'ordre des services suit le niveau", () => {
  assert.deepEqual(providers(plan('simple')), ['ollama', 'antigravity', 'claude']);
  assert.deepEqual(providers(plan('moyenne')), ['antigravity', 'ollama', 'claude']);
  assert.deepEqual(providers(plan('difficile')), ['claude', 'antigravity', 'ollama']);
});

test("un service bloqué n'est pas essayé, et c'est signalé", () => {
  const p = plan('difficile', { claude: { blocked: true } });
  assert.deepEqual(providers(p), ['antigravity', 'ollama']);
  assert.deepEqual(p.notes, ['claude : limite atteinte']);
});

test('un quota presque épuisé passe en dernier', () => {
  const p = plan('difficile', { claude: { remaining: 0.05 } }, 0.1);
  assert.deepEqual(providers(p), ['antigravity', 'ollama', 'claude']);
  assert.deepEqual(p.notes, ['claude : quota presque épuisé']);
});

test('tous les services bloqués : aucun essai', () => {
  const off = { blocked: true };
  assert.deepEqual(plan('simple', { claude: off, antigravity: off, ollama: off }).steps, []);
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
