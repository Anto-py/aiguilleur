'use strict';
// Décide de la difficulté d'une question, puis de l'ordre des services à essayer.

const TIERS = ['simple', 'moyenne', 'difficile'];

// Ordre d'essai par défaut, en « ia » ou « ia:modèle ». Les réglages peuvent le remplacer.
// « ollama » seul prend le petit modèle pour le simple, le gros pour le reste.
const ORDER = {
  simple: ['ollama:inkling-2-small', 'antigravity:gemini-4-neon-low', 'claude:haiku'],
  moyenne: ['antigravity:gemini-4-neon-medium', 'claude:sonnet', 'ollama'],
  difficile: ['claude:opus', 'antigravity:gemini-4-neon-high', 'claude:sonnet'],
};
// Codex n'est pas encore appelable (étape 4 du plan) : ses entrées sont ignorées.
const USABLE = ['ollama', 'antigravity', 'claude'];

// La coupure se fait au premier « : », les noms de modèles Ollama en contiennent.
function parseEntry(entry) {
  const [provider, ...rest] = String(entry).trim().split(':');
  return { provider, model: rest.join(':') || undefined };
}
// Familles qui ont leur propre limite chez Claude.
const family = (model) => /opus|sonnet/i.exec(model || '')?.[0].toLowerCase();
// Les modèles Claude servis par Antigravity sont écartés.
const excluded = (provider, model) => provider === 'antigravity' && /^claude/i.test(model || '');
const label = ({ provider, model }) => (model ? `${provider} (${model})` : provider);

const HARD = [
  [/architect|conception (d|g)|system design/, 'architecture'],
  [/refactor|refonte|réécri(s|re|ture)|migr(er|ation|ate)/, 'refonte ou migration'],
  [/concurren|deadlock|interblocage|race condition|thread|asynchron/, 'concurrence'],
  [/sécurité|security|vulnérab|vulnerab|chiffrement|encrypt/, 'sécurité'],
  [/optimis|optimiz|performance|complexité|complexity/, 'optimisation'],
  [/débog|debug|stack ?trace|segfault|memory leak|fuite mémoire|ne (marche|fonctionne) (pas|plus)/, 'débogage'],
  [/démontre|preuve|prove |théorème|theorem/, 'raisonnement formel'],
  [/étape par étape|step by step|plan détaillé|compare.+(avantages|trade-?offs)/, 'raisonnement en étapes'],
];
const EASY = /^(bonjour|salut|hello|merci|thanks)\b|tradui|translate|c'est quoi|qu'est[- ]ce qu|what is|définition|define|synta(xe|x)\b|renomm|rename|commit message|message de commit|orthographe|typo|résume|summari/;

function classify(text, opts = {}) {
  const t = String(text).toLowerCase().replace(/’/g, "'");
  const reasons = [];
  let score = 0;
  let hard = 0;
  for (const [re, label] of HARD) if (re.test(t)) { hard++; reasons.push(label); }
  score += hard * 2;
  const size = t.length + (opts.attachedChars || 0);
  if (size > 6000) { score += 2; reasons.push('contexte long'); }
  else if (size > 800) { score += 1; reasons.push('contexte moyen'); }
  if (/```/.test(t) || opts.attachedChars) { score += 1; reasons.push('contient du code'); }
  else if (/(?<!\p{L})(écris|écrire|code|coder|implémente\p{L}*|génère|générer|crée|créer|write|implement|create|build)(?!\p{L})/u.test(t)) { score += 1; reasons.push('production demandée'); }
  if ((t.match(/\?/g) || []).length > 2) { score += 1; reasons.push('plusieurs questions'); }
  const easy = EASY.test(t);
  if (easy && !hard) { score -= 1; reasons.push('demande courante'); }

  let level = score >= 3 ? 2 : score >= 1 ? 1 : 0;
  // « et pourquoi ? » après une question dure reste une question dure.
  if (!easy && opts.previousTier && t.length < 120) {
    const prev = TIERS.indexOf(opts.previousTier);
    if (prev > level) { level = prev; reasons.push('suite de la question précédente'); }
  }
  if (!reasons.length) reasons.push('question courte');
  return { tier: TIERS[level], reasons };
}

// Ce que les réglages autorisent pour ce niveau, dans l'ordre voulu.
function candidates(tier, { order, enabled = {} } = {}) {
  const list = Array.isArray(order?.[tier]) ? order[tier] : ORDER[tier];
  const seen = new Set();
  return list.map(parseEntry).filter(({ provider, model }) => {
    const key = `${provider}:${model || ''}`;
    if (seen.has(key) || !USABLE.includes(provider) || enabled[provider] === false || excluded(provider, model)) return false;
    seen.add(key);
    return true;
  });
}

// status : { [service]: { blocked, remaining, models: { [famille]: { blocked, remaining } } } }
// prefs : { order: { [niveau]: [entrée] }, enabled: { [service]: bool } }
function plan(tier, status = {}, reserve = 0.1, prefs) {
  const size = tier === 'simple' ? 'small' : 'large';
  const all = candidates(tier, prefs).map((c) => ({ ...c, size: c.provider === 'ollama' ? size : undefined }));
  const st = (r) => status[r.provider] || {};
  const own = (r) => st(r).models?.[family(r.model)] || {};
  const blocked = (r) => !!(st(r).blocked || own(r).blocked);
  const low = (r) => [st(r).remaining, own(r).remaining].some((x) => x !== undefined && x < reserve);
  const open = all.filter((r) => !blocked(r));
  const steps = [...open.filter((r) => !low(r)), ...open.filter(low)];
  const notes = [];
  if (steps[0] !== all[0]) {
    notes.push(blocked(all[0]) ? `${label(all[0])} : limite atteinte` : `${label(all[0])} : quota presque épuisé`);
  }
  return { steps, notes };
}

function stronger(tier) { return TIERS[Math.min(TIERS.indexOf(tier) + 1, 2)]; }

module.exports = { classify, plan, candidates, stronger, parseEntry, family, excluded, ORDER, USABLE, TIERS };
