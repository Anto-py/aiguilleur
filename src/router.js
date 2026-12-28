'use strict';
// Décide de la difficulté d'une question, puis de l'ordre des services à essayer.

const TIERS = ['simple', 'moyenne', 'difficile'];

// Ordre d'essai par défaut. Les réglages de l'extension peuvent le remplacer.
const ORDER = {
  simple: ['ollama', 'antigravity', 'codex', 'claude'],
  moyenne: ['antigravity', 'codex', 'ollama', 'claude'],
  difficile: ['claude', 'codex', 'antigravity'],
};
// Codex figure déjà dans les réglages, mais rien ne sait encore l'appeler (étape 4 du plan).
const USABLE = ['ollama', 'antigravity', 'claude'];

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

// Les IA que les réglages autorisent pour ce niveau, dans l'ordre voulu.
function candidates(tier, { order, enabled = {} } = {}) {
  const list = Array.isArray(order?.[tier]) ? order[tier] : ORDER[tier];
  return [...new Set(list)].filter((p) => USABLE.includes(p) && enabled[p] !== false);
}

// status : { [service]: { blocked: bool, remaining: 0..1 | undefined } }
// prefs : { order: { [niveau]: [service] }, enabled: { [service]: bool } }
function plan(tier, status = {}, reserve = 0.1, prefs) {
  const size = tier === 'simple' ? 'small' : 'large';
  const all = candidates(tier, prefs).map((provider) => ({ provider, size: provider === 'ollama' ? size : undefined }));
  const st = (r) => status[r.provider] || {};
  const open = all.filter((r) => !st(r).blocked);
  const low = (r) => st(r).remaining !== undefined && st(r).remaining < reserve;
  const steps = [...open.filter((r) => !low(r)), ...open.filter(low)];
  const notes = [];
  if (steps[0] !== all[0]) {
    notes.push(st(all[0]).blocked ? `${all[0].provider} : limite atteinte` : `${all[0].provider} : quota presque épuisé`);
  }
  return { steps, notes };
}

function stronger(tier) { return TIERS[Math.min(TIERS.indexOf(tier) + 1, 2)]; }

module.exports = { classify, plan, candidates, stronger, ORDER, USABLE, TIERS };
