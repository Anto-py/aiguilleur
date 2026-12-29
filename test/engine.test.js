'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { answer, trim } = require('../src/engine');

const DIFFICILE = "J'ai un deadlock dans mon code";

// Lance answer() avec de faux services. `fail` donne l'erreur que lève chaque service en panne.
async function run(options = {}, fail = {}) {
  const calls = [], limits = [];
  const promise = answer({
    messages: [{ role: 'user', content: options.text || DIFFICILE }],
    text: DIFFICILE, status: {}, reserve: 0.1,
    onLimit: (p) => limits.push(p), emit: () => {},
    ask: async (step) => {
      calls.push(step);
      if (fail[step.provider]) throw Object.assign(new Error('panne'), { kind: fail[step.provider] });
      return { text: 'ok', model: 'faux' };
    },
    ...options,
  });
  let result, error;
  try { result = await promise; } catch (e) { error = e; }
  return { result, error, limits, providers: calls.map((c) => c.provider), calls };
}

test('le premier service du niveau répond', async () => {
  const r = await run();
  assert.deepEqual(r.providers, ['claude']);
  assert.equal(r.result.tier, 'difficile');
});

test('quota atteint : le service est noté et le suivant prend le relais', async () => {
  const r = await run({}, { claude: 'limit' });
  assert.deepEqual(r.providers, ['claude', 'codex']);
  assert.deepEqual(r.limits, ['claude']);
  assert.match(r.result.notes.join(), /limite atteinte/);
});

test('arrêt demandé : aucun autre service n’est appelé', async () => {
  const r = await run({}, { claude: 'cancel' });
  assert.deepEqual(r.providers, ['claude']);
  assert.equal(r.error.kind, 'cancel');
});

test('tous en panne : l’erreur cite chacun', async () => {
  const order = { difficile: ['claude', 'antigravity', 'ollama'] };
  const r = await run({ order }, { claude: 'error', antigravity: 'error', ollama: 'error' });
  assert.equal(r.providers.length, 3);
  for (const name of ['Claude Code', 'Antigravity', 'Ollama Cloud']) assert.match(r.error.message, new RegExp(name));
});

test('tous bloqués : aucun appel', async () => {
  const off = { blocked: true };
  const r = await run({ status: { claude: off, antigravity: off, codex: off, ollama: off } });
  assert.deepEqual(r.providers, []);
  assert.match(r.error.message, /limite/);
});

test('un service choisi à la main est le seul essayé', async () => {
  const r = await run({ forced: 'ollama' }, { ollama: 'error' });
  assert.deepEqual(r.providers, ['ollama']);
  assert.equal(r.calls[0].size, 'large');
});

test('relancer avec plus fort monte d’un niveau', async () => {
  const r = await run({ text: 'bonjour', minTier: 'moyenne' });
  assert.equal(r.result.tier, 'difficile');
});

test('le modèle de décision est suivi', async () => {
  const r = await run({ decide: async () => ({ tier: 'simple', reasons: ['jugée'] }) });
  assert.deepEqual(r.providers, ['ollama']);
});

test('modèle de décision en panne : les règles prennent le relais', async () => {
  const r = await run({ decide: async () => { throw new Error('hors ligne'); } });
  assert.equal(r.result.tier, 'difficile');
  assert.match(r.result.reasons.join(), /règles locales/);
});

test('l’historique trop long perd ses plus vieux messages et ne commence pas par une réponse', () => {
  const msg = (role, n) => ({ role, content: 'x'.repeat(n) });
  const kept = trim([msg('user', 50), msg('assistant', 50), msg('user', 10)], 70);
  assert.deepEqual(kept, [msg('user', 10)]);
  assert.equal(trim([msg('user', 500)], 70).length, 1);
});

test('une IA désactivée n’est pas appelée, même après un échec', async () => {
  const order = { difficile: ['claude', 'ollama', 'antigravity'] };
  const r = await run({ order, enabled: { ollama: false } }, { claude: 'error' });
  assert.deepEqual(r.providers, ['claude', 'antigravity']);
});

test('choisir à la main une IA désactivée ou inconnue est refusé', async () => {
  for (const options of [{ forced: 'claude', enabled: { claude: false } }, { forced: 'inconnue' }]) {
    const r = await run(options);
    assert.deepEqual(r.providers, []);
    assert.match(r.error.message, /pas activé/);
  }
});

test('aucune IA activée pour ce niveau : un message le dit', async () => {
  const r = await run({ enabled: { claude: false, antigravity: false, codex: false } });
  assert.match(r.error.message, /Aucune IA activée/);
});

test('« service de repli » ne signale que l’écart avec ton premier choix', async () => {
  assert.equal((await run({ order: { difficile: ['ollama'] } })).result.fallback, false);
  assert.equal((await run({}, { claude: 'error' })).result.fallback, true);
});

const models = (r) => r.calls.map((c) => c.model);
const deuxClaude = { difficile: ['claude:opus', 'claude:sonnet', 'antigravity'] };

test('quota général : les autres modèles de la même IA sont sautés', async () => {
  const r = await run({ order: deuxClaude }, { claude: 'limit' });
  assert.deepEqual(r.providers, ['claude', 'antigravity']);
});

test('limite propre à Opus : Sonnet est essayé', async () => {
  let n = 0;
  const calls = [];
  const r = await run({ order: deuxClaude, ask: async (step) => {
    calls.push(step.model);
    if (n++ === 0) throw Object.assign(new Error('limite'), { kind: 'limit', family: 'opus' });
    return { text: 'ok' };
  } });
  assert.deepEqual(calls, ['opus', 'sonnet']);
  assert.equal(r.result.fallback, true);
});

test('modèle en erreur : l’entrée suivante de la même IA est essayée', async () => {
  const r = await run({ order: deuxClaude }, { claude: 'error' });
  assert.deepEqual(models(r), ['opus', 'sonnet', undefined]);
});

test('le choix manuel garde le modèle prévu pour le niveau', async () => {
  const r = await run({ forced: 'claude' });
  assert.deepEqual(models(r), ['opus']);
});

test('agent interrompu après avoir agi : aucun relais automatique', async () => {
  const r = await run({ ask: async () => { throw Object.assign(new Error('limite'), { kind: 'limit', acted: true }); } });
  assert.equal(r.error.acted, true);
  assert.equal(r.error.provider, 'claude');
  assert.equal(r.error.tier, 'difficile');
});

// Cas relevé dans les conversations : « oui » à « Veux-tu que je commite et pousse ? », jugé simple.
test('un « oui » jugé simple garde le niveau de la proposition', async () => {
  const decide = async () => ({ tier: 'simple', reasons: ['jugée'] });
  const messages = [{ role: 'user', content: 'oui' }];
  const r = await run({ messages, text: 'oui', previousTier: 'moyenne', decide });
  assert.equal(r.result.tier, 'moyenne');
  assert.deepEqual(r.result.reasons, ['réponse courte : niveau précédent gardé']);
  const no = await run({ messages, text: 'non', previousTier: 'difficile', decide });
  assert.equal(no.result.tier, 'difficile');
  const thanks = await run({ messages, text: 'ok merci', previousTier: 'difficile', decide });
  assert.equal(thanks.result.tier, 'simple');
});

test('Antigravity : la limite de Gemini laisse essayer ses modèles Claude, et inversement', async () => {
  for (const [first, second, family] of [['gemini-4-neon', 'claude-opus-5-5', undefined], ['claude-opus-5-5', 'gemini-4-neon', 'claude']]) {
    const calls = [], limits = [];
    await run({ order: { difficile: [`antigravity:${first}-high`, `antigravity:${first}`, `antigravity:${second}`] },
      onLimit: (p, at, fam) => limits.push(fam),
      ask: async (step) => {
        calls.push(step.model);
        if (calls.length === 1) throw Object.assign(new Error('limite'), { kind: 'limit' });
        return { text: 'ok' };
      } });
    assert.deepEqual(calls, [`${first}-high`, second]);
    assert.deepEqual(limits, [family]);
  }
});

test('modèle choisi à la main : avec la réflexion prévue s’il est dans l’ordre, sinon seul', async () => {
  const order = { difficile: ['claude:opus', 'claude:sonnet@low', 'antigravity:gemini-4-neon-high'] };
  const step = async (forced, model) => { const { calls: [s] } = await run({ order, forced, model }); return [s.model, s.effort]; };
  assert.deepEqual(await step('claude', 'sonnet'), ['sonnet', 'low']);
  assert.deepEqual(await step('claude', 'haiku'), ['haiku', undefined]);
  assert.deepEqual(await step('claude'), ['opus', undefined]);
  assert.deepEqual(await step('antigravity', 'gemini-4-neon'), ['gemini-4-neon-high', undefined]);
  assert.deepEqual(await step('codex', 'codex-1'), ['codex-1', undefined]);
});
