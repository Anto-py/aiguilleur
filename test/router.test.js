'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { classify, isReply, floor, plan, candidates, stronger } = require('../src/router');

const providers = (p) => p.steps.map((s) => s.provider);

test('une demande courante est simple', () => {
  assert.equal(classify('Résume ce texte').tier, 'simple');
  assert.equal(classify('bonjour').tier, 'simple');
});

// La grille décidée le 2026-12-28.
const GRID = {
  simple: ['C’est quoi un service worker ?', 'Qu’est-ce que le chiffrement ?', 'Déplace les images dans un dossier media',
    'Renomme ce fichier en notes.md', 'Crée un dossier archives', 'Traduis cette phrase', 'Reformule ce titre'],
  moyenne: ['Mets à jour le journal avec la séance d’aujourd’hui', 'Ajoute un bouton pour exporter la liste',
    'Change la couleur du titre', 'Compare les deux fichiers', 'Explique la sécurité sociale à mes élèves',
    'Can you approve this wording?', 'Prépare une séquence de 4 heures sur le budget familial avec évaluation critériée',
    'Range les fichiers puis modifie le script'],
  difficile: ['Je veux concevoir une application de réservation de matériel', 'Ajoute une table réservations à la base de données',
    'Ajoute un champ date au formulaire et enregistre-le', 'Pourquoi mon application perd des inscriptions ?',
    'Supprime les comptes inactifs', 'Ajoute la connexion des utilisateurs', 'Déploie le site sur Coolify',
    'Le bouton ne fonctionne plus', 'C’est quoi ce bug ?'],
};
for (const [tier, asks] of Object.entries(GRID)) {
  test(`grille : ${tier}`, () => { for (const text of asks) assert.equal(classify(text).tier, tier, text); });
}

test('un bug de concurrence avec du code à produire est difficile', () => {
  assert.equal(classify("J'ai un deadlock dans mon code").tier, 'difficile');
});

test('dans le doute, moyenne ; un long contexte monte d’un niveau', () => {
  assert.equal(classify('regarde').tier, 'moyenne');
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

test('les modèles Claude d’Antigravity ne dépendent que de leur quota à part', () => {
  const order = { difficile: ['antigravity:claude-opus-5-5-high', 'antigravity:gemini-4-neon-high'] };
  const kept = (antigravity) => entries(plan('difficile', { antigravity }, 0.1, { order }));
  assert.deepEqual(kept({}), order.difficile);
  assert.deepEqual(kept({ blocked: true, models: { claude: { remaining: 1 } } }), ['antigravity:claude-opus-5-5-high']);
  assert.deepEqual(kept({ remaining: 1, models: { claude: { blocked: true } } }), ['antigravity:gemini-4-neon-high']);
  assert.deepEqual(kept({ remaining: 1, models: { claude: { remaining: 0.02 } } }), [...order.difficile].reverse());
});

test('Opus bloqué : Sonnet reste essayé', () => {
  const p = plan('difficile', { claude: { models: { opus: { blocked: true } } } });
  assert.deepEqual(entries(p), ['codex', 'antigravity:gemini-4-neon-high', 'claude:sonnet']);
});

test('répartition : en moyenne, l’IA à qui il reste le plus passe devant ; pas en difficile', () => {
  const status = { antigravity: { remaining: 0.3 }, codex: { remaining: 0.9 }, claude: { remaining: 0.6 } };
  const order = { moyenne: ['antigravity', 'codex', 'claude'], difficile: ['antigravity', 'codex', 'claude'] };
  const names = (tier) => plan(tier, status, 0.1, { order }).steps.map((s) => s.provider);
  assert.deepEqual(names('moyenne'), ['codex', 'claude', 'antigravity']);
  assert.match(plan('moyenne', status, 0.1, { order }).notes[0], /codex passe devant/);
  assert.deepEqual(names('difficile'), ['antigravity', 'codex', 'claude']);
});

test('répartition : un quota estimé ou inconnu garde sa place', () => {
  const status = { ollama: { remaining: 0.99, estimated: true }, codex: { remaining: 0.2 }, claude: { remaining: 0.8 } };
  const order = { simple: ['codex', 'antigravity', 'ollama', 'claude'] };
  assert.deepEqual(plan('simple', status, 0.1, { order }).steps.map((s) => s.provider), ['claude', 'antigravity', 'ollama', 'codex']);
});

test('une réponse courte se reconnaît, pas une demande courte', () => {
  for (const t of ['oui', 'Non.', 'oui vas-y', 'ok, fais-le', 'D’accord', 'les deux', 'la 2', 'option b', 'non merci', 'Continue !']) assert.ok(isReply(t), t);
  for (const t of ['ok merci', 'merci', 'wrapup', 'supprime tout', 'tout', 'oui mais sans le push', 'et pourquoi ?', 'bonjour']) assert.ok(!isReply(t), t);
});

test('une réponse courte peut monter le niveau, jamais le baisser', () => {
  assert.equal(floor({ tier: 'simple', reasons: [] }, 'moyenne').tier, 'moyenne');
  assert.equal(floor({ tier: 'difficile', reasons: ['jugée'] }, 'moyenne').tier, 'difficile');
  assert.deepEqual(floor({ tier: 'simple', reasons: ['jugée'] }, 'simple'), { tier: 'simple', reasons: ['jugée'] });
});

test('wrapup, commit, push et publication sont classés moyenne, même après du difficile', () => {
  const asks = ['wrapup', '/wrapup', 'wrapup, mets à jour et publie', 'Ça fonctionne wrapup et publie',
    'commite et pousse', 'pousse sur GitHub', 'publie mes changements', 'merci, fais un wrapup'];
  for (const text of asks) {
    assert.equal(classify(text).tier, 'moyenne', text);
    assert.equal(classify(text, { previousTier: 'difficile' }).tier, 'moyenne', `${text} après difficile`);
  }
  assert.equal(classify('Écris un message de commit').tier, 'simple');
  assert.equal(classify('C’est quoi git push ?').tier, 'simple');
  assert.equal(classify('Pourquoi mon push échoue ?').tier, 'difficile');
  assert.equal(classify('Déploie le site sur Coolify').tier, 'difficile');
});

test('juge sur Ollama : sous 5 % mesurés, les réponses n’y puisent plus', () => {
  const status = { ollama: { remaining: 0.04 }, claude: { remaining: 0.5 } };
  const order = { simple: ['ollama', 'claude'] };
  const p = plan('simple', status, 0.1, { order, judgeOllama: true });
  assert.deepEqual(p.steps.map((s) => s.provider), ['claude']);
  assert.match(p.notes.join(' '), /réservés au modèle de décision/);
});

test('juge sur Ollama : sans juge local, Ollama reste jouable sous 5 %', () => {
  const status = { ollama: { remaining: 0.04 }, claude: { remaining: 0.5 } };
  const order = { simple: ['ollama', 'claude'] };
  assert.deepEqual(plan('simple', status, 0.1, { order }).steps.map((s) => s.provider), ['claude', 'ollama']);
  assert.deepEqual(plan('simple', status, 0.1, { order, judgeOllama: false }).steps.map((s) => s.provider), ['claude', 'ollama']);
});

test('juge sur Ollama : seule l’IA disponible, elle reste en dernier recours', () => {
  const status = { ollama: { remaining: 0.04 } };
  const order = { simple: ['ollama'] };
  assert.deepEqual(plan('simple', status, 0.1, { order, judgeOllama: true }).steps.map((s) => s.provider), ['ollama']);
});

test('juge sur Ollama : un quota estimé sous 5 % ne ferme pas la porte', () => {
  const status = { ollama: { remaining: 0.04, estimated: true }, claude: { remaining: 0.5 } };
  const order = { simple: ['ollama', 'claude'] };
  assert.deepEqual(plan('simple', status, 0.1, { order, judgeOllama: true }).steps.map((s) => s.provider), ['claude', 'ollama']);
});

test('juge sur Ollama : au-dessus de 5 %, seul le comportement habituel s’applique', () => {
  const status = { ollama: { remaining: 0.08 }, claude: { remaining: 0.5 } };
  const order = { simple: ['ollama', 'claude'] };
  // 8 % < réserve de 10 % : dernier recours, mais pas exclu.
  assert.deepEqual(plan('simple', status, 0.1, { order, judgeOllama: true }).steps.map((s) => s.provider), ['claude', 'ollama']);
});
