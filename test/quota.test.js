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

test('Claude : l’usage des périodes est lu sans avertissement, la plus basse est affichée', () => {
  const q = new Quota(store()), later = Math.floor(Date.now() / 1000) + 3600;
  // Forme relevée sur un appel réel du 2026-12-28.
  q.fromClaude({ status: 'allowed', resetsAt: later, rateLimitType: 'five_hour', isUsingOverage: false,
    unifiedWindows: { five_hour: { utilization: 0.4, resetsAt: later, status: 'allowed' }, seven_day: { utilization: 0.49, resetsAt: later, status: 'allowed' } } });
  const s = q.status(cfg).claude;
  assert.equal(s.remaining, 0.51);
  assert.equal(s.window, 'seven_day');
  assert.equal(s.blocked, false);
});

test('Codex : le pourcentage utilisé devient un reste, et seul le service lève un blocage', () => {
  const q = new Quota(store()), later = Math.floor(Date.now() / 1000) + 3600;
  const doc = (usedPercent, ordinaryUsageAllowed) => ({ ordinaryUsageAllowed,
    rateLimits: { primary: { usedPercent, windowDurationMins: 43200, resetsAt: later }, secondary: null } });
  assert.equal(q.fromCodex(doc(4, true)), true);
  assert.equal(q.status(cfg).codex.remaining, 0.96);
  assert.equal(q.status(cfg).codex.window, '30d');
  q.fromCodex(doc(100, false));
  assert.equal(q.status(cfg).codex.blocked, true);
  q.fromCodex(doc(10, null));
  assert.equal(q.status(cfg).codex.blocked, true);
  q.fromCodex(doc(10, true));
  assert.equal(q.status(cfg).codex.blocked, false);
  assert.equal(q.fromCodex({}), false);
});

test('Claude : un refus ou un usage payant bloque le service', () => {
  for (const info of [{ status: 'rejected' }, { isUsingOverage: true }]) {
    const q = new Quota(store());
    q.fromClaude({ ...info, resetsAt: Math.floor(Date.now() / 1000) + 3600 });
    assert.equal(q.status(cfg).claude.blocked, true);
  }
});

test('Antigravity : deux quotas séparés, Gemini et Claude', () => {
  const doc = (gemini, claude) => ({ command: { data: { groups: [
    { name: 'Gemini Models', buckets: [{ window: 'weekly', remaining_fraction: gemini }] },
    { name: 'Claude and GPT models', buckets: [{ window: 'weekly', remaining_fraction: claude }] },
  ] } } });
  const q = new Quota(store()), read = () => q.status(cfg).antigravity;
  assert.equal(q.fromAntigravity(doc(0.7, 0)), true);
  assert.equal(read().remaining, 0.7);
  assert.equal(read().blocked, false);
  assert.equal(read().models.claude.blocked, true);
  q.fromAntigravity(doc(0, 0.4));
  assert.equal(read().blocked, true);
  assert.deepEqual(read().models.claude, { remaining: 0.4 });
  // Une réponse de Claude ne dit rien du quota de Gemini, ni l'inverse.
  q.unblock('antigravity', 'claude-opus-5-5-high');
  assert.equal(read().blocked, true);
  q.block('antigravity', undefined, 'claude');
  q.unblock('antigravity', 'gemini-4-neon');
  assert.equal(read().blocked, false);
  assert.equal(read().models.claude.blocked, true);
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

test('Ollama : une période neuve affiche un forfait plein, pas un quota inconnu', () => {
  assert.equal(new Quota(store()).status(cfg).ollama.remaining, 1);
  assert.equal(new Quota(store()).status({ ...cfg, budget: 0 }).ollama.remaining, undefined);
});

const balance = (session, weekly, purchased = 0, at = new Date(Date.now() + HOUR).toISOString()) => ({
  included: { session: { remaining_percent: session, resets_at: at }, weekly: { remaining_percent: weekly, resets_at: at } }, purchased: { balance_usd: purchased } });

test('Ollama : le quota lu remplace l’estimation, session et semaine à part', () => {
  const q = new Quota(store());
  q.addOllama('petit', { input: 1e6, output: 1e6 }, 1);
  assert.equal(q.status(cfg).ollama.estimated, true);
  assert.equal(q.fromOllama(balance(95.5, 90)), true);
  const s = q.status(cfg).ollama;
  assert.deepEqual([s.periods.session.remaining, s.periods.week.remaining], [0.955, 0.9]);
  assert.deepEqual([s.remaining, s.estimated, s.usd], [0.9, undefined, undefined]);
});

test('Ollama : les crédits du mois se lisent en part du forfait', () => {
  const q = new Quota(store()), until = new Date(Date.now() + 24 * HOUR).toISOString();
  q.fromOllama({ included: { balance_usd: 45, allowance_usd: 60, period: { until } }, purchased: { balance_usd: 0 } });
  const s = q.status(cfg).ollama;
  assert.deepEqual([s.remaining, s.reset, s.periods], [0.75, Date.parse(until), undefined]);
});

test('Ollama : une réponse sans forfait ou illisible ne touche à rien', () => {
  const q = new Quota(store());
  for (const doc of [undefined, {}, { included: { balance_usd: 0, allowance_usd: 0 } }, { included: { session: {} } }]) assert.equal(q.fromOllama(doc), false);
  assert.equal(q.status(cfg).ollama.estimated, true);
});

test('Ollama : épuisé, il est bloqué, sauf crédits achetés ; un refus du service garde son délai', () => {
  const q = new Quota(store());
  q.fromOllama(balance(0, 50));
  assert.equal(q.status(cfg).ollama.blocked, true);
  q.fromOllama(balance(0, 50, 5));
  assert.equal(q.status(cfg).ollama.blocked, false);
  q.block('ollama');
  q.fromOllama(balance(80, 50));
  assert.equal(q.status(cfg).ollama.blocked, true);
});

test('Ollama : une lecture ancienne ne fait pas revenir l’estimation', () => {
  const q = new Quota(store());
  q.fromOllama(balance(50, 50, 0, new Date(Date.now() - HOUR).toISOString()));
  const s = q.status(cfg).ollama;
  assert.deepEqual([s.estimated, s.remaining, s.periods.week.remaining], [undefined, undefined, 1]);
});

test('la session et la semaine sont données à part, quel que soit leur nom chez le service', () => {
  const later = Math.floor(Date.now() / 1000) + 3600, iso = new Date(later * 1000).toISOString();
  const q = new Quota(store());
  q.fromClaude({ unifiedWindows: { five_hour: { utilization: 0.21, resetsAt: later }, seven_day: { utilization: 0.06, resetsAt: later }, seven_day_opus: { utilization: 0.9, resetsAt: later } } });
  q.fromAntigravity({ command: { data: { groups: [{ name: 'Gemini Models', buckets: [
    { window: 'weekly', remaining_fraction: 0.3, reset_time: iso }, { window: '5h', remaining_fraction: 0.94, reset_time: iso }] }] } } });
  q.fromCodex({ rateLimits: { primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: later }, secondary: { usedPercent: 50, windowDurationMins: 10080, resetsAt: later } } });
  const s = q.status(cfg), both = (p) => [s[p].periods.session.remaining, s[p].periods.week.remaining];
  assert.deepEqual(both('claude'), [0.79, 0.94]);
  assert.deepEqual(both('antigravity'), [0.94, 0.3]);
  assert.deepEqual(both('codex'), [0.75, 0.5]);
  assert.equal(s.antigravity.remaining, 0.3); // le choix de l'IA suit toujours la plus basse
  assert.equal(s.ollama.periods, undefined);
});

test('une session échue depuis la dernière lecture s’affiche pleine, sans changer le choix de l’IA', () => {
  const q = new Quota(store()), now = Math.floor(Date.now() / 1000);
  q.fromClaude({ unifiedWindows: { five_hour: { utilization: 0.9, resetsAt: now - 60 }, seven_day: { utilization: 0.4, resetsAt: now + 3600 } } });
  const s = q.status(cfg).claude;
  assert.deepEqual(s.periods.session, { remaining: 1, renewed: true });
  assert.equal(s.remaining, 0.6);
});

test('une limite sur 30 jours n’est ni une session ni une semaine', () => {
  const q = new Quota(store());
  q.fromCodex({ rateLimits: { primary: { usedPercent: 12, windowDurationMins: 43200 } } });
  assert.equal(q.status(cfg).codex.periods, undefined);
  assert.equal(q.status(cfg).codex.remaining, 0.88);
});
