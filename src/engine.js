'use strict';
const { classify, isReply, floor, plan, candidates, stronger, family, baseModel, USABLE } = require('./router');

const NAMES = { claude: 'Claude Code', antigravity: 'Antigravity', ollama: 'Ollama Cloud', codex: 'Codex' };

// Garde les messages récents pour ne pas gonfler chaque appel.
function trim(messages, max = 60000) {
  const out = []; let n = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    n += messages[i].content.length;
    if (out.length && n > max) break;
    out.unshift(messages[i]);
  }
  while (out.length > 1 && out[0].role === 'assistant') out.shift();
  return out;
}

// Une panne déjà rencontrée vaut-elle aussi pour cette entrée ? Chez Antigravity, une limite ne vise
// que son groupe de modèles ; ailleurs, une limite sans famille vise toute l'IA.
const stops = (o, step) => o.provider === step.provider
  && (o.all || o.family === family(step.model, step.provider) || (!o.family && step.provider !== 'antigravity'));

// ask(step, onText) appelle le service ; emit(event) informe l'interface.
// forced : l'IA choisie à la main ; model : son modèle, s'il l'est aussi.
async function answer({ messages, text, attachedChars, previousTier, forced, model, minTier, resume, direct, status, reserve, order, enabled, defaults, judgeOllama, ask, decide, onLimit, emit, reads = async (step) => step.provider === 'claude' }) {
  let { tier, reasons } = classify(text, { attachedChars, previousTier });
  const reply = !!previousTier && isReply(text);
  // Reprise après interruption : même niveau, et une autre IA que celle qui s'est arrêtée.
  if (resume) { tier = resume.tier || tier; reasons = ['reprise après interruption']; }
  if (decide && !forced && !minTier && !resume) {
    emit({ type: 'deciding' });
    try { ({ tier, reasons } = await decide()); } catch (e) { reasons = [...reasons, `règles locales, modèle de décision indisponible : ${e.name === 'TimeoutError' ? 'trop lent' : e.message}`]; }
  }
  if (reply && !resume) ({ tier, reasons } = floor({ tier, reasons }, previousTier));
  if (minTier) { tier = stronger(minTier); reasons = ['relance demandée']; }
  // Des sous-agents demandés : il faut une IA capable de les diriger, et au moins un modèle moyen.
  if (direct && !forced && tier === 'simple') { tier = 'moyenne'; reasons = [...reasons, 'sous-agents demandés']; }
  const prefs = { order, enabled, defaults, judgeOllama };
  let steps, notes = [];
  if (forced && (!USABLE.includes(forced) || enabled?.[forced] === false)) throw new Error(`${NAMES[forced] || forced} n'est pas activé.`);
  if (forced) {
    // Le choix manuel garde le modèle et la réflexion prévus pour ce niveau.
    const own = candidates(tier, prefs).filter((c) => c.provider === forced);
    const planned = model ? own.find((c) => baseModel(forced, c.model) === baseModel(forced, model)) || { model } : own[0];
    steps = [{ model: defaults?.[forced], ...planned, provider: forced, size: tier === 'simple' ? 'small' : 'large' }]; reasons = ['choix manuel'];
  }
  else ({ steps, notes } = plan(tier, status, reserve, prefs));
  const without = forced ? undefined : resume?.exclude;
  if (without) {
    steps = steps.filter((s) => s.provider !== without);
    if (!steps.length) throw new Error(`Aucune autre IA que ${NAMES[without]} n'est disponible pour reprendre : choisis-en une dans la liste du bas.`);
  }
  if (direct && !forced) {
    const able = steps.filter((s) => s.provider !== 'ollama');
    if (able.length && able.length < steps.length) {
      if (steps[0].provider === 'ollama') notes = [...notes, 'Sous-agents demandés : Ollama ne les dirige pas, une autre IA répond.'];
      steps = able;
    }
  }
  const kept = trim(messages);
  // Une image, un PDF ou un fichier non textuel, dans la question ou l'historique renvoyé : seules répondent les IA qui lisent tout.
  const pieces = kept.flatMap((m) => m.media || []);
  const readsAll = async (step, list) => (await Promise.all(list.map((p) => reads(step, p)))).every(Boolean);
  if (pieces.length && forced) {
    if (!await readsAll(steps[0], messages[messages.length - 1].media || [])) throw new Error(`${NAMES[forced]} ne lit pas cette pièce jointe${forced === 'ollama' ? ' avec ce modèle' : ''} : choisis « Auto » ou « Claude Code », ou retire-la.`);
    if (!await readsAll(steps[0], pieces)) notes = [`${NAMES[forced]} ne voit pas toutes les pièces jointes envoyées plus tôt.`];
  } else if (pieces.length) {
    const able = [];
    for (const s of steps) if (await readsAll(s, pieces)) able.push(s);
    if (able.length) {
      if (able[0] !== steps[0]) reasons = [...reasons, `pièce jointe que ${NAMES[steps[0].provider]} ne lit pas`];
      steps = able;
    } else if (without === 'claude') {
      notes = [...notes, 'L’IA qui reprend ne voit pas toutes les pièces jointes envoyées plus tôt.'];
    } else {
      // Claude lit tout : il répond même s'il n'est pas prévu à ce niveau.
      if (enabled?.claude === false) throw new Error('Aucune IA disponible ne lit cette pièce jointe, et Claude Code, qui les lit toutes, est désactivé.');
      steps = [{ model: undefined, ...candidates(tier, prefs).find((c) => c.provider === 'claude'), provider: 'claude', size: 'large' }];
      reasons = [...reasons, 'pièce jointe pour Claude'];
    }
  }
  const preferred = candidates(tier, prefs)[0];
  if (!steps.length) throw new Error(preferred
    ? 'Toutes les IA prévues pour cette tâche ont atteint leur limite. Choisis-en une à la main pour réessayer quand même.'
    : `Aucune IA activée pour une tâche ${tier}. Vérifie l'ordre et les interrupteurs dans les réglages de l'Aiguilleur.`);

  const failures = [], out = [];
  for (const step of steps) {
    if (out.some((o) => stops(o, step))) continue;
    const who = step.model ? `${NAMES[step.provider]} (${step.model})` : NAMES[step.provider];
    // Signalé seulement si une tâche difficile n'est pas traitée par l'IA que tu as placée en tête.
    const fallback = !forced && tier === 'difficile' && (step.provider !== preferred.provider || step.model !== preferred.model);
    emit({ type: 'start', provider: step.provider, model: step.model, name: NAMES[step.provider], tier, reasons, notes: [...notes, ...failures], fallback });
    try {
      const r = await ask(step, kept, (t) => emit({ type: 'text', text: t }));
      return { ...r, provider: step.provider, tier, reasons, notes: [...notes, ...failures, ...(r.note ? [r.note] : [])], fallback,
        // Une session reprise a gardé les anciens messages.
        dropped: r.resumed ? 0 : messages.length - kept.length };
    } catch (e) {
      if (e.kind === 'limit' && step.provider === 'antigravity') e.family = family(step.model, step.provider);
      // Arrêt demandé, ou agent interrompu après avoir agi : pas de relais automatique.
      if (e.kind === 'cancel' || e.acted) throw Object.assign(e, { provider: step.provider, tier, reasons });
      if (e.kind === 'limit') onLimit(step.provider, e.resetsAt, e.family);
      // Quota, connexion ou programme absent : inutile d'essayer ses autres modèles.
      if (['limit', 'auth', 'missing'].includes(e.kind)) out.push({ provider: step.provider, family: e.family, all: e.kind !== 'limit' });
      const why = e.kind === 'limit' ? 'limite atteinte' : e.kind === 'auth' ? `connexion requise (${e.message})` : e.message;
      failures.push(`${who} : ${why}`);
    }
  }
  throw new Error(failures.join('\n'));
}
module.exports = { answer, trim, NAMES };
