'use strict';
// Compose la liste d'un niveau en choisissant parmi les modèles réellement disponibles.
const { ORDER, TIERS, excluded } = require('./router');

const NAMES = { ollama: 'Ollama Cloud', antigravity: 'Antigravity', codex: 'Codex', claude: 'Claude Code' };
// Claude Code n'a pas de commande qui liste ses modèles : ce sont ses alias.
const CLAUDE_MODELS = ['haiku', 'sonnet', 'opus', 'fable'];

async function available({ P, c, cwd, key, codexModels }) {
  const sources = {
    claude: async () => CLAUDE_MODELS,
    antigravity: () => P.listAntigravityModels(c.agyPath, cwd),
    ollama: () => P.listOllamaModels(key),
    codex: () => codexModels(),
  };
  const items = [], missing = [];
  for (const [provider, list] of Object.entries(sources)) {
    if (!c.enabled[provider]) continue;
    let models = [];
    try { models = await list(); } catch { /* signalé ci-dessous */ }
    if (!models.length) missing.push(NAMES[provider]);
    items.push({ label: `${NAMES[provider]} · modèle par défaut`, entry: provider },
      ...models.filter((m) => !excluded(provider, m)).map((m) => ({ label: `${NAMES[provider]} · ${m}`, entry: `${provider}:${m}` })));
  }
  return { items, missing };
}

async function composeOrder({ vscode, P, c, cwd, key, codexModels }) {
  const tier = await vscode.window.showQuickPick(TIERS, { title: 'Pour quel niveau de tâche ?' });
  if (!tier) return;
  const { items, missing } = await available({ P, c, cwd, key, codexModels });
  if (missing.length) vscode.window.showWarningMessage(`Aiguilleur : modèles introuvables pour ${missing.join(', ')}.`);
  const picked = [];
  const current = (c.order[tier] || ORDER[tier]).join(' → ');
  for (;;) {
    const done = { label: '$(check) Enregistrer', save: true };
    const choice = await vscode.window.showQuickPick(
      [...(picked.length ? [done] : []), ...items.filter((i) => !picked.includes(i.entry))],
      { title: `Tâche ${tier}, rang ${picked.length + 1}`, ignoreFocusOut: true,
        placeHolder: picked.length ? picked.join(' → ') : `Actuel : ${current}` });
    if (!choice) return; // Échap : rien n'est modifié
    if (choice.save) break;
    picked.push(choice.entry);
  }
  await vscode.workspace.getConfiguration('aiguilleur').update(`order.${tier}`, picked, vscode.ConfigurationTarget.Global);
}

module.exports = { composeOrder, available };
