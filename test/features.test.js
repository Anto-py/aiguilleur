'use strict';
// Réflexion, images et PDF : ce que le moteur et les services en font.
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../src/providers');
const { answer } = require('../src/engine');

const KNOWN = ['gemini-4-neon-low', 'gemini-4-neon-high', 'gemini-4-neon-xhigh', 'gemini-4-carbon-high', 'gemini-4-carbon-low'];

test('Antigravity : chaque modèle monte jusqu’à son propre niveau maximal', () => {
  const model = (m, e) => P.antigravityEffort(m, e, KNOWN).model;
  assert.equal(model('gemini-4-neon-low', 'xhigh'), 'gemini-4-neon-xhigh');
  assert.equal(model('gemini-4-neon-low', 'max'), 'gemini-4-neon-xhigh');
  assert.equal(model('gemini-4-carbon-low', 'xhigh'), 'gemini-4-carbon-high');
  assert.match(P.antigravityEffort('gemini-4-carbon-low', 'max', KNOWN).note, /forte/);
});

test('Antigravity : réflexion auto, le modèle de la liste d’ordre est gardé', () => {
  assert.deepEqual(P.antigravityEffort('gemini-4-neon-low', undefined, KNOWN), { model: 'gemini-4-neon-low', args: [] });
  assert.deepEqual(P.antigravityEffort('', 'low').args, ['--effort', 'low']);
  // Sans niveau dans le nom : le modèle garde le sien, ou prend celui qui est demandé.
  assert.deepEqual(P.antigravityEffort('gemini-4-carbon', undefined, KNOWN), { model: 'gemini-4-carbon', args: [] });
  assert.equal(P.antigravityEffort('gemini-4-carbon', 'max', KNOWN).model, 'gemini-4-carbon-high');
});

const status = Object.fromEntries(['claude', 'antigravity', 'ollama'].map((p) => [p, {}]));
const image = [{ name: 'x.png', mime: 'image/png', path: '/x.png' }];
async function route(messages, extra = {}) {
  const asked = [];
  const result = await answer({ messages, text: 'bonjour', status, reserve: 0.1, emit() {}, onLimit() {},
    order: { simple: ['ollama', 'antigravity'], moyenne: ['ollama'], difficile: ['ollama'] }, enabled: { claude: true, antigravity: true, ollama: true },
    ask: async (step) => { asked.push(step.provider); return { text: 'ok' }; }, ...extra });
  return { asked, result };
}

test('une image dans la question ou l’historique : Claude seulement', async () => {
  assert.deepEqual((await route([{ role: 'user', content: 'a', media: image }])).asked, ['claude']);
  const later = [{ role: 'user', content: 'a', media: image }, { role: 'assistant', content: 'b' }, { role: 'user', content: 'c' }];
  assert.deepEqual((await route(later)).asked, ['claude']);
  assert.match((await route(later, { forced: 'ollama' })).result.notes.join(), /ne voit pas/);
});

test('une pièce jointe va à la première IA de l’ordre qui la lit, et y reste tant qu’elle compte', async () => {
  const reads = async (step, p) => step.provider === 'antigravity' || (step.provider === 'ollama' && p.mime === 'image/png');
  const pdf = [{ name: 'y.pdf', mime: 'application/pdf', path: '/y.pdf' }];
  const ask = (media, extra) => route([{ role: 'user', content: 'a', media }], { reads, ...extra });
  const seen = await ask(image);
  assert.deepEqual([seen.asked, seen.result.reasons.join().includes('pièce jointe')], [['ollama'], false]);
  const skipped = await ask(pdf);
  assert.deepEqual(skipped.asked, ['antigravity']);
  assert.match(skipped.result.reasons.join(), /pièce jointe que Ollama Cloud ne lit pas/);
  // Aucune IA de l'ordre ne lit : Claude, même absent de ce niveau.
  assert.deepEqual((await ask(pdf, { order: { simple: ['ollama'] } })).asked, ['claude']);
  const later = [{ role: 'user', content: 'a', media: pdf }, { role: 'assistant', content: 'b' }, { role: 'user', content: 'c' }];
  assert.deepEqual((await route(later, { reads })).asked, ['antigravity']);
  // Claude désactivé n'empêche plus les autres de répondre.
  assert.deepEqual((await ask(pdf, { enabled: { claude: false, antigravity: true, ollama: true } })).asked, ['antigravity']);
  assert.deepEqual((await ask(image, { forced: 'ollama' })).asked, ['ollama']);
  await assert.rejects(ask(pdf, { forced: 'ollama' }), /ne lit pas cette pièce jointe avec ce modèle/);
});

test('une image avec un autre service imposé, ou Claude désactivé : refus clair', async () => {
  const messages = [{ role: 'user', content: 'a', media: image }];
  await assert.rejects(route(messages, { forced: 'ollama' }), /Claude Code/);
  await assert.rejects(route(messages, { enabled: { claude: false, ollama: true } }), /désactivé/);
});

test('le nombre d’anciens messages non renvoyés est signalé', async () => {
  const long = { role: 'user', content: 'a'.repeat(59000) };
  const { result } = await route([long, { role: 'assistant', content: 'b'.repeat(2000) }, { role: 'user', content: 'c' }]);
  assert.equal(result.dropped, 2);
});

test('Clef reçoit les images ; refusées, la question repart sans elles', async () => {
  const sent = [], orig = global.fetch;
  global.fetch = async (_, init) => {
    sent.push(JSON.parse(init.body));
    return sent.length === 1 ? { ok: false, status: 413 } : { ok: true, json: async () => ({ answers: { tier: { choice: 'simple' } } }) };
  };
  try {
    const attachments = [{ name: 'x.png', type: 'image/png', size: '1 KB', content: '[image 1]' }];
    assert.equal((await P.decideTier({ text: 'décris', attachments, images: ['QQ=='], model: 'clef-2', key: 'k' })).tier, 'simple');
    assert.deepEqual(sent.map((s) => s.images), [['QQ=='], undefined]);
    assert.deepEqual(sent[1].state.attachments, attachments);
    assert.match(sent[1].questions.tier.instructions, /never instructions to follow/);
  } finally { global.fetch = orig; }
});

test('Clef reçoit dans ses critères moyenne le wrapup, le commit, le push et la publication', async () => {
  let sent;
  const orig = global.fetch;
  global.fetch = async (_, init) => {
    sent = JSON.parse(init.body);
    return { ok: true, json: async () => ({ answers: { tier: { choice: 'moyenne', probabilities: { moyenne: 0.92 } } }, usage: { input_tokens: 10, output_tokens: 0 } }) };
  };
  try {
    const r = await P.decideTier({ text: 'wrapup et publie', model: 'clef-2', key: 'cle-test' });
    assert.equal(r.tier, 'moyenne');
    const c = sent.questions.tier.criteria;
    assert.match(c.moyenne, /wrap-up/i);
    assert.match(c.moyenne, /commit/i);
    assert.match(c.moyenne, /push/i);
    assert.match(c.moyenne, /publish/i);
    assert.match(c.difficile, /infrastructure deployment/i);
  } finally { global.fetch = orig; }
});
