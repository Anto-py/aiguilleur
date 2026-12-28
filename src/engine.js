'use strict';
const { classify, plan, stronger } = require('./router');

const NAMES = { claude: 'Claude Code', antigravity: 'Antigravity', ollama: 'Ollama Cloud' };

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

// ask(step, onText) appelle le service ; emit(event) informe l'interface.
async function answer({ messages, text, attachedChars, previousTier, forced, minTier, status, reserve, ask, decide, onLimit, emit }) {
  let { tier, reasons } = classify(text, { attachedChars, previousTier });
  if (decide && !forced && !minTier) {
    emit({ type: 'deciding' });
    try { ({ tier, reasons } = await decide()); } catch (e) { reasons = [...reasons, `règles locales, modèle de décision indisponible : ${e.name === 'TimeoutError' ? 'trop lent' : e.message}`]; }
  }
  if (minTier) { tier = stronger(minTier); reasons = ['relance demandée']; }
  let steps, notes = [];
  if (forced) { steps = [{ provider: forced, size: tier === 'simple' ? 'small' : 'large' }]; reasons = ['choix manuel']; }
  else ({ steps, notes } = plan(tier, status, reserve));
  if (!steps.length) throw new Error('Les trois services ont atteint leur limite. Choisis-en un à la main pour réessayer quand même.');

  const failures = [];
  for (const step of steps) {
    emit({ type: 'start', provider: step.provider, name: NAMES[step.provider], tier, reasons, notes: [...notes, ...failures],
      degraded: tier === 'difficile' && step.provider !== 'claude' && !forced });
    try {
      const r = await ask(step, trim(messages), (t) => emit({ type: 'text', text: t }));
      return { ...r, provider: step.provider, tier, reasons, notes: [...notes, ...failures] };
    } catch (e) {
      if (e.kind === 'cancel') throw e;
      if (e.kind === 'limit') onLimit(step.provider, e.resetsAt);
      const why = e.kind === 'limit' ? 'limite atteinte' : e.kind === 'auth' ? `connexion requise (${e.message})` : e.message;
      failures.push(`${NAMES[step.provider]} : ${why}`);
    }
  }
  throw new Error(failures.join('\n'));
}
module.exports = { answer, trim, NAMES };
