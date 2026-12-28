'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Quota } = require('../src/quota');

const store = () => {
  const data = {};
  return { get: (k) => data[k], update: (k, v) => { data[k] = v; } };
};
const cfg = { prices: { petit: [1, 2] }, resetDay: 1, budget: 10 };
const HOUR = 3600e3;

test('un blocage dure jusqu’à la date annoncée, puis se lève', () => {
  const q = new Quota(store()), later = Date.now() + 5 * HOUR;
  q.block('claude', later);
  assert.equal(q.status(cfg).claude.until, later);
  q.unblock('claude');
  assert.equal(q.status(cfg).claude.blocked, false);
});

test('sans date de retour, le blocage dure une heure', () => {
  const q = new Quota(store()), before = Date.now();
  q.block('ollama');
  const { until } = q.status(cfg).ollama;
  assert.ok(until >= before + HOUR && until <= Date.now() + HOUR);
});

test('un blocage expiré est oublié', () => {
  const q = new Quota(store());
  q.s('claude').blockedUntil = Date.now() - 1;
  assert.equal(q.status(cfg).claude.blocked, false);
});

test("Claude : l'usage annoncé devient un reste, en pourcentage ou en fraction", () => {
  const q = new Quota(store());
  q.fromClaude({ utilization: 80, rateLimitType: 'semaine' });
  assert.ok(Math.abs(q.status(cfg).claude.remaining - 0.2) < 1e-9);
  q.fromClaude({ utilization: 0.5, rateLimitType: 'semaine' });
  assert.equal(q.status(cfg).claude.remaining, 0.5);
});

test('Claude : un refus ou un usage payant bloque le service', () => {
  for (const info of [{ status: 'rejected' }, { isUsingOverage: true }]) {
    const q = new Quota(store());
    q.fromClaude({ ...info, resetsAt: Math.floor(Date.now() / 1000) + 3600 });
    assert.equal(q.status(cfg).claude.blocked, true);
  }
});

test('Antigravity : le groupe lu dépend du modèle, et un quota vide bloque', () => {
  const doc = { command: { data: { groups: [
    { name: 'Gemini', buckets: [{ window: 'jour', remaining_fraction: 0.7 }] },
    { name: 'Claude et GPT', buckets: [{ window: 'jour', remaining_fraction: 0 }] },
  ] } } };
  const q = new Quota(store());
  assert.equal(q.fromAntigravity(doc, 'gemini-pro'), true);
  assert.equal(q.status(cfg).antigravity.remaining, 0.7);
  q.fromAntigravity(doc, 'claude-opus');
  assert.equal(q.status(cfg).antigravity.blocked, true);
});

test('Antigravity : une réponse illisible ne change rien', () => {
  assert.equal(new Quota(store()).fromAntigravity(undefined), false);
});

test('la période de crédits commence au jour choisi, même dans un mois court', () => {
  assert.equal(Quota.periodStart(15, new Date(2026, 11, 10)), new Date(2026, 10, 15).getTime());
  assert.equal(Quota.periodStart(31, new Date(2027, 1, 28)), new Date(2027, 1, 28).getTime());
});

test('Ollama : les tokens s’additionnent et donnent un coût', () => {
  const q = new Quota(store());
  q.addOllama('petit', { input: 1e6, output: 1e6 }, 1);
  q.addOllama('petit', { input: 1e6, output: 0 }, 1);
  const s = q.status(cfg).ollama;
  assert.equal(s.tokens, 3e6);
  assert.equal(s.usd, 4);
  assert.equal(s.remaining, 0.6);
});

test('Ollama : un modèle sans prix connu empêche d’annoncer un reste', () => {
  const q = new Quota(store());
  q.addOllama('inconnu', { input: 10, output: 10 }, 1);
  assert.equal(q.status(cfg).ollama.remaining, undefined);
});

test('une limite propre à Opus ne bloque pas tout Claude, et se lève après un succès d’Opus', () => {
  const q = new Quota(store());
  q.fromClaude({ status: 'rejected', rateLimitType: 'seven_day_opus' });
  assert.equal(q.status(cfg).claude.blocked, false);
  assert.equal(q.status(cfg).claude.models.opus.blocked, true);
  q.unblock('claude', 'haiku');
  assert.equal(q.status(cfg).claude.models.opus.blocked, true);
  q.unblock('claude', 'opus');
  assert.equal(q.status(cfg).claude.models?.opus, undefined);
});

test('l’usure du quota Opus ne compte pas pour les autres modèles', () => {
  const q = new Quota(store());
  q.fromClaude({ utilization: 0.97, rateLimitType: 'seven_day_opus' });
  const s = q.status(cfg).claude;
  assert.equal(s.remaining, undefined);
  assert.ok(s.models.opus.remaining < 0.1);
});
