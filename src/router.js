'use strict';
// Décide de la difficulté d'une question, puis de l'ordre des services à essayer.

const TIERS = ['simple', 'moyenne', 'difficile'];

// Ordre d'essai par défaut, en « ia » ou « ia:modèle ». Les réglages peuvent le remplacer.
// « ollama » seul prend le petit modèle pour le simple, le gros pour le reste.
const ORDER = {
  simple: ['ollama:inkling-2-small', 'antigravity:gemini-4-neon-low', 'codex', 'claude:haiku'],
  moyenne: ['antigravity:gemini-4-neon-medium', 'codex', 'ollama', 'claude:sonnet'],
  difficile: ['claude:opus', 'codex', 'antigravity:gemini-4-neon-high', 'claude:sonnet'],
};
const USABLE = ['ollama', 'antigravity', 'codex', 'claude'];

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
// Claude et Codex acceptent un niveau de réflexion en fin d'entrée : « claude:opus@high », « codex@low ».
// Chez Antigravity, il fait partie du nom du modèle ; « antigravity@high » ne sert qu'au modèle par défaut.
const EFFORT_SUFFIX = /^((?:claude|codex)(?::[^@]*)?|antigravity)@(low|medium|high|xhigh|max)$/;

// La coupure se fait au premier « : », les noms de modèles Ollama en contiennent.
function parseEntry(entry) {
  const text = String(entry).trim();
  const [, base = text, effort] = EFFORT_SUFFIX.exec(text) || [];
  const [provider, ...rest] = base.split(':');
  return { provider, model: rest.join(':') || undefined, ...(effort ? { effort } : {}) };
}
const AGY_LEVEL = /^(.+)-(low|medium|high|xhigh|max)$/;
// Le nom d'un modèle sans son niveau de réflexion.
const baseModel = (provider, model) => (provider === 'antigravity' ? String(model || '').replace(AGY_LEVEL, '$1') : model || '');
// Modèles qui ont leur propre limite. Chez Claude, Opus et Sonnet, en plus de la limite générale.
// Chez Antigravity, « Claude and GPT models » : un quota à part, sans lien avec celui des modèles Gemini.
const family = (model, provider) => (provider === 'antigravity'
  ? (/^(claude|gpt)/i.test(model || '') ? 'claude' : undefined)
  : /opus|sonnet/i.exec(model || '')?.[0].toLowerCase());
const label = ({ provider, model }) => (model ? `${provider} (${model})` : provider);

// La grille (décidée le 2026-12-28) classe la nature du travail et ce que coûterait une erreur.
// Ces règles ne voient que des mots : elles servent quand le modèle de décision ne répond pas.
const HARD = [
  [/architect|system design|(concevoir|conçois|conception).{0,40}(projet|appli|site\b|système|logiciel|outil|extension|code)|(je veux|crée\p{L}*|développe\p{L}*|construi\p{L}*|build|create).{0,20}(une|un|an?) (nouvelle |nouveau |new )?(appli\p{L}*|app\b|site\b|extension|logiciel|api\b)/u, 'conception'],
  [/base de donn|\bbdd\b|database|\bsql\b|sqlite|postgres|mysql|mongo|drizzle|prisma|supabase|firebase|schéma|schema|migr(er|e[sz]?\b|ons\b|ation|ate)|\btables?\b(?! des matières)|(ajout|supprim|renomm)\p{L}* (un|une|le|la|des|les) (champs?|colonnes?)|enregistr\p{L}*.{0,30}\b(en base|formulaire|inscriptions?|réservations?|données)|(champ|formulaire)\b.{0,60}\benregistr/u, 'touche aux données'],
  [/(supprim|efface|vide[rz]?\b|purge|écrase)\p{L}*.{0,40}(données|comptes?\b|inscriptions?|enregistrements?|utilisateurs?|historique)/u, 'suppression de données'],
  [/débog|debug|stack ?trace|segfault|memory leak|fuite mémoire|\bbugs?\b|plante|ne [^.?!]{0,40}(marche|fonctionne|s'affiche|se lance|démarre|s'enregistre)\p{L}* (pas|plus)|(marche|fonctionne)\p{L}* (pas|plus)|pourquoi.{0,80}(perd|disparaî|échoue|bloque|erreur)/u, 'panne à expliquer'],
  [/sécurité(?! (sociale|routière|d'emploi))|security|vulnérab|vulnerab|chiffrement|chiffrer|encrypt|authentif|oauth|mot de passe|password|\blogin\b|connexion des utilisateurs|paiement|payment|mollie|stripe/u, 'sécurité, connexion ou paiement'],
  [/déploi|déploy|deploy|coolify|mise en (production|ligne)/u, 'déploiement'],
  [/refactor|refonte|réécri\p{L}*.{0,30}(code|module|appli|projet|classe|fonction)/u, 'refonte'],
  [/deadlock|interblocage|race condition|accès concurrents?|concurrency|\bthreads?\b/u, 'concurrence'],
  [/optimis|optimiz|performance|complexité|complexity/u, 'optimisation'],
  [/démontre|\bpreuve|\bprove\b|théorème|theorem/u, 'raisonnement formel'],
  [/étape par étape|step by step|plan détaillé|compare.+(avantages|trade-?offs)/u, 'raisonnement en étapes'],
];
// Clôture de session et opérations git : moyenne par défaut, sans hériter d'un « difficile » précédent.
const MEDIUM = [
  [/\bwrap[- ]?up\b|cl[oô]ture\p{L}* la session|fin de session|(?<!message de )\bcommitt?(?:e[rz]?|ons|s)?\b(?!\s+message)|\bpush(?:e[rz]?|ons)?\b|\bpouss(?:e[rz]?|ons)\b|\bpubli(?:e[rz]?|ons)\b/u, 'clôture ou git'],
];
// Simple : il faut le reconnaître. Tout le reste est au moins moyen.
const EASY = [
  [/^(bonjour|salut|hello|merci|thanks|ok merci)(?!\p{L})/u, 'politesse'],
  [/tradui|translate|orthographe|typo\b|reformul|résume|summari|synta(xe|x)\b|commit message|message de commit/u, 'demande courante'],
  [/^(peux-tu |tu peux |merci de )?(déplace|range|renomme|classe|trie|copie)\p{L}*(?!\p{L})(?!.*(\bpuis\b| et (ajoute|modifie|corrige|écris)))|^(peux-tu |tu peux |merci de )?(crée|créer|ajoute)\p{L}* (un|le|des|les) (nouveaux? )?(sous-)?(dossiers?|répertoires?)(?!.*(\bpuis\b| et (ajoute|modifie|corrige|écris)))/u, 'rangement'],
];
// Une question de définition reste simple même si elle porte sur un sujet délicat. « Mon », « ce » : c'est un cas à traiter.
const DEFINITION = /^(c'est quoi|qu'est[- ]ce qu\p{L}*|what is|define|définis|définition d\p{L}*|que (veut dire|signifie))(?!\p{L})(?!.*(?<!\p{L})(mon|ma|mes|ce|cet|cette|ces|my|this)(?!\p{L}))/u;

// Réponse à une proposition de l'IA : elle n'a pas de difficulté propre. Liste fermée, et non un seuil
// de longueur, qui attraperait « supprime tout ».
const REPLY_WORD = "(?:oui|ouais|non|yes|yep|no|nope|ok|okay|d'accord|vas[- ]y|allez|go|fonce|continue[zr]?|fais[- ]le|fais[- ]ça|parfait|volontiers|carrément|bien s[ûu]r|je veux bien|ça marche|c'est bon|les deux|les trois|tout|aucune?|(?:l[ae]|les?) (?:premi[eè]re?|seconde?|deuxi[eè]me|troisi[eè]me)|(?:(?:option|l[ae]) )?(?:[1-9]|[a-d]))";
const REPLY = new RegExp(`^${REPLY_WORD}(?:[ ,.!]+(?:${REPLY_WORD}|merci|stp|s'il te pla[iî]t))*[ .!…]*$`, 'u');
function isReply(text) {
  const t = String(text).toLowerCase().replace(/’/g, "'").replace(/\s+/g, ' ').trim();
  // « ok merci » clôt l'échange, il n'accepte rien.
  return t !== 'tout' && !/^ok[ ,]+merci/.test(t) && REPLY.test(t);
}

// Une réponse courte ne descend jamais sous le niveau de ce à quoi elle répond.
function floor(judged, previousTier) {
  if (TIERS.indexOf(previousTier) <= TIERS.indexOf(judged.tier)) return judged;
  return { ...judged, tier: previousTier, reasons: ['réponse courte : niveau précédent gardé'] };
}

function classify(text, opts = {}) {
  const t = String(text).toLowerCase().replace(/’/g, "'").trim();
  const reasons = [];
  const size = t.length + (opts.attachedChars || 0);
  const definition = t.length < 200 && !opts.attachedChars && DEFINITION.test(t);
  const hard = definition ? [] : HARD.filter(([re]) => re.test(t)).map(([, label]) => label);
  const medium = definition ? undefined : MEDIUM.find(([re]) => re.test(t))?.[1];
  const easy = definition ? 'définition' : medium ? undefined : EASY.find(([re]) => re.test(t))?.[1];
  let level = hard.length ? 2 : easy && (t.match(/\?/g) || []).length <= 2 ? 0 : 1;
  reasons.push(...hard);
  if (level === 0) reasons.push(easy);
  else if (level === 1 && medium) reasons.push(medium);
  if (opts.attachedChars || /```/.test(t)) reasons.push('contient du code');
  if (size > 6000 && level < 2) { level++; reasons.push('contexte long'); }
  // « et pourquoi ? » après une question dure reste une question dure.
  if (!easy && !medium && opts.previousTier && t.length < 120) {
    const prev = TIERS.indexOf(opts.previousTier);
    if (prev > level) { level = prev; reasons.push('suite de la question précédente'); }
  }
  if (!reasons.length) reasons.push('par prudence');
  return { tier: TIERS[level], reasons };
}

// Part d'abonnement Ollama réservée au modèle de décision : sous ce plancher (mesuré, jamais estimé),
// les réponses n'y puisent plus. Le juge, lui, continue : c'est pour lui que la réserve existe.
const JUDGE_FLOOR = 0.05;

// Ce que les réglages autorisent pour ce niveau, dans l'ordre voulu.
// defaults : { [service]: modèle } pour les entrées sans modèle.
function candidates(tier, { order, enabled = {}, defaults = {} } = {}) {
  const list = Array.isArray(order?.[tier]) ? order[tier] : ORDER[tier];
  const seen = new Set();
  return list.map(parseEntry).map((c) => ({ ...c, model: c.model || defaults[c.provider] || undefined })).filter(({ provider, model }) => {
    const key = `${provider}:${model || ''}`;
    if (seen.has(key) || !USABLE.includes(provider) || enabled[provider] === false) return false;
    seen.add(key);
    return true;
  });
}

// status : { [service]: { blocked, remaining, models: { [famille]: { blocked, remaining } } } }
// prefs : { order: { [niveau]: [entrée] }, enabled: { [service]: bool } }
// Répartition : les IA dont le quota est lu échangent leurs places, la mieux pourvue devant. Une IA au
// quota inconnu ou seulement estimé garde la place que les réglages lui donnent.
function balance(steps, left) {
  const measured = steps.filter((s) => left(s) !== undefined).sort((a, b) => left(b) - left(a));
  let next = 0;
  return steps.map((s) => (left(s) === undefined ? s : measured[next++]));
}
function plan(tier, status = {}, reserve = 0.1, prefs) {
  const size = tier === 'simple' ? 'small' : 'large';
  const all = candidates(tier, prefs).map((c) => ({ ...c, size: c.provider === 'ollama' ? size : undefined }));
  const st = (r) => status[r.provider] || {};
  const own = (r) => st(r).models?.[family(r.model, r.provider)] || {};
  // Les modèles Claude d'Antigravity ne dépendent que de leur quota à part.
  const shared = (r) => (r.provider === 'antigravity' && family(r.model, r.provider) ? {} : st(r));
  const blocked = (r) => !!(shared(r).blocked || own(r).blocked);
  const known = (r) => [shared(r).remaining, own(r).remaining].filter((x) => x !== undefined);
  const low = (r) => known(r).some((x) => x < reserve);
  // Sous le plancher, Ollama est retiré des réponses — sauf s'il ne reste rien d'autre.
  const floored = (r) => !!prefs?.judgeOllama && r.provider === 'ollama' && !st(r).estimated
    && known(r).length > 0 && Math.min(...known(r)) <= JUDGE_FLOOR;
  const openable = all.filter((r) => !blocked(r));
  let open = openable.filter((r) => !floored(r));
  const heldBack = open.length !== openable.length;
  if (!open.length) open = openable;
  const left = (r) => (st(r).estimated || !known(r).length ? undefined : Math.min(...known(r)));
  const able = open.filter((r) => !low(r));
  const steps = [...(tier === 'difficile' ? able : balance(able, left)), ...open.filter(low)];
  const notes = [];
  if (heldBack && open !== openable) notes.push('Ollama : les derniers 5 % sont réservés au modèle de décision');
  if (steps[0] !== all[0]) {
    notes.push(blocked(all[0]) ? `${label(all[0])} : limite atteinte`
      : low(all[0]) ? `${label(all[0])} : quota presque épuisé`
      : `${label(steps[0])} passe devant : il lui reste plus de quota`);
  }
  return { steps, notes };
}

function stronger(tier) { return TIERS[Math.min(TIERS.indexOf(tier) + 1, 2)]; }

module.exports = { classify, isReply, floor, plan, candidates, stronger, parseEntry, family, baseModel, AGY_LEVEL, ORDER, USABLE, TIERS, EFFORTS };
