'use strict';
// Bilan de connexion : ce qui manque pour que chaque IA réponde, vérifié sans appeler les services.
// report() est pur (testable) ; probes() fait les sondes sur la machine (injectables pour les tests).
const fs = require('fs');
const os = require('os');
const path = require('path');
const P = require('./providers');

const GUIDES = {
  claude: { name: 'Claude Code', url: 'https://code.claude.com/docs/en/setup' },
  antigravity: { name: 'Antigravity', url: 'https://antigravity.google/docs/getting-started' },
  codex: { name: 'Codex', url: 'https://github.com/openai/codex' },
  ollama: { name: 'Ollama Cloud', url: 'https://ollama.com/settings/keys' },
};

const hasCodexAuth = () => {
  try { return fs.existsSync(path.join(os.homedir(), '.codex', 'auth.json')); } catch { return false; }
};

// Une sonde par IA : { id, name, enabled, ok, okText, missingText }. ok === null : information, ne compte pas.
function probes(cfg, { key, sdkReady = false, find = P.findExecutable, codexAuth = hasCodexAuth } = {}) {
  const claude = !!find(cfg.claudePath);
  const agy = !!find(cfg.agyPath);
  const codexBin = !!find(cfg.codexPath);
  const authed = codexBin && codexAuth();
  return [
    { id: 'claude', name: 'Claude Code', enabled: cfg.enabled.claude, ok: claude,
      okText: `trouvé${sdkReady ? ', composant Claude en place' : ' ; le composant Claude sera proposé au premier usage'}. La connexion se vérifie à la première question (« claude auth login » si besoin).`,
      missingText: `« ${cfg.claudePath} » introuvable. Installe Claude Code, puis « claude auth login » dans le terminal.` },
    { id: 'antigravity', name: 'Antigravity', enabled: cfg.enabled.antigravity, ok: agy,
      okText: '« agy » trouvé. La connexion se vérifie à la première question (« agy login » si besoin).',
      missingText: `« ${cfg.agyPath} » introuvable. Installe Antigravity, puis « agy login » dans le terminal.` },
    { id: 'codex', name: 'Codex', enabled: cfg.enabled.codex, ok: authed,
      okText: 'trouvé et connecté (« ~/.codex/auth.json » présent).',
      missingText: !codexBin
        ? `« ${cfg.codexPath} » introuvable. Installe Codex (github.com/openai/codex), puis « codex login ».`
        : 'installé mais non connecté : « codex login » dans le terminal.' },
    { id: 'ollama', name: 'Ollama Cloud', enabled: cfg.enabled.ollama, ok: !!key,
      okText: 'clé enregistrée.',
      missingText: 'aucune clé. Crée-en une sur ollama.com/settings/keys, puis l’icône de clé en haut du chat (ou « Aiguilleur : Enregistrer la clé Ollama »). Sans clé, le tri des demandes repasse sur les règles locales.' },
  ];
}

function report(probesList) {
  const lines = [];
  let ready = 0, total = 0;
  for (const p of probesList) {
    if (p.enabled === false) { lines.push({ state: 'off', text: `${p.name} : désactivée dans les réglages.` }); continue; }
    if (p.ok === null) { lines.push({ state: 'info', text: `${p.name} : ${p.okText}` }); continue; }
    total += 1;
    if (p.ok) { ready += 1; lines.push({ state: 'ok', text: `${p.name} : ${p.okText}` }); }
    else lines.push({ state: 'manque', text: `${p.name} : ${p.missingText}` });
  }
  return { lines, ready, total };
}

const ON = { ok: '✓', manque: '✗', info: '·', off: '–' };
const render = ({ lines, ready, total }, when) => {
  const body = lines.map((l) => `${ON[l.state]} ${l.text}`).join('\n');
  const bilan = total
    ? `\nPrêt : ${ready} IA sur ${total}.` + (ready === 0 ? ' Aucune question ne peut partir tant qu’aucune IA n’est connectée.' : '')
    : '\nAucune IA activée : active-en au moins une dans les réglages.';
  return `Aiguilleur, bilan de connexion (${when})\n\n${body}\n${bilan}\n\nVérifié sans appeler les services : leur connexion réelle ne se prouve qu’à la première réponse.`;
};

function collect({ cfg, key, sdkReady, folderPath, trusted }) {
  const list = probes(cfg, { key, sdkReady });
  if (!folderPath) list.push({ id: 'dossier', name: 'Dossier', enabled: true, ok: null, okText: 'aucun dossier ouvert : simple chat, l’agent n’agira sur aucun fichier.' });
  else if (!trusted) list.push({ id: 'dossier', name: 'Dossier', enabled: true, ok: null, okText: `« ${path.basename(folderPath)} » n’est pas approuvé : simple chat tant qu’il ne l’est pas.` });
  else list.push({ id: 'dossier', name: 'Dossier', enabled: true, ok: null, okText: `« ${path.basename(folderPath)} » approuvé : l’agent peut y travailler.` });
  return report(list);
}

module.exports = { probes, collect, report, render, GUIDES };
