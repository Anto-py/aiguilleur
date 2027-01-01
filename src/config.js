'use strict';
// Les réglages de l'extension et le dossier où l'agent peut agir.
const vscode = require('vscode');
const { USABLE, TIERS } = require('./router');
const { resolveCost, sanitizeProfiles } = require('./compose');

const KEY = 'aiguilleur.ollamaKey';
const EFFORTS = ['auto', 'low', 'medium', 'high', 'xhigh', 'max'];
// Les seuls réglages que le panneau peut changer, avec leurs valeurs permises.
const PANEL = { effort: ['reasoning', EFFORTS], level: ['agent.level', ['equilibre', 'prudent', 'libre']] };
const cfg = () => {
  const c = vscode.workspace.getConfiguration('aiguilleur');
  const enabled = Object.fromEntries(USABLE.map((p) => [p, c.get(`${p}.enabled`) !== false]));
  const order = Object.fromEntries(TIERS.map((t) => [t, c.get(`order.${t}`)]));
  const profiles = sanitizeProfiles(c.get('profiles'));
  // Si « aiguilleur.cost » n'est pas encore enregistré, on le déduit de l'ordre existant (reprise avant 0.10.2).
  const inspected = typeof c.inspect === 'function' ? c.inspect('cost') : undefined;
  const rawCost = inspected
    ? (inspected.workspaceFolderValue ?? inspected.workspaceValue ?? inspected.globalValue)
    : c.get('cost');
  return {
    claudePath: c.get('claude.path'), claudeModel: c.get('claude.model'),
    agyPath: c.get('antigravity.path'), defaults: { antigravity: c.get('antigravity.model') || undefined },
    codexPath: c.get('codex.path') || 'codex',
    small: c.get('ollama.smallModel'), large: c.get('ollama.largeModel'),
    budget: c.get('ollama.monthlyBudgetUsd'), resetDay: c.get('ollama.resetDay'), prices: c.get('ollama.prices') || {},
    decisionMode: c.get('decision.mode'), decisionModel: c.get('decision.model'),
    decisionUrl: c.get('decision.url'), decisionCustomModel: c.get('decision.customModel'), decisionTimeoutMs: (c.get('decision.timeoutSeconds') || 20) * 1000,
    reserve: c.get('reservePercent') / 100, timeoutMs: c.get('timeoutSeconds') * 1000,
    level: PANEL.level[1].includes(c.get('agent.level')) ? c.get('agent.level') : 'equilibre',
    reviewModel: String(c.get('agent.reviewModel') || '').trim(),
    effort: EFFORTS.includes(c.get('reasoning')) && c.get('reasoning') !== 'auto' ? c.get('reasoning') : undefined,
    delegation: c.get('delegation.enabled') !== false,
    dictation: { model: c.get('dictation.model') || '', language: /^([a-z]{2,3}|auto)$/.test(c.get('dictation.language')) ? c.get('dictation.language') : 'fr' },
    enabled,
    order,
    profiles,
    cost: resolveCost({ cost: rawCost, order, profiles, enabled }),
  };
};

// Le dossier où l'agent peut agir : ouvert, local et approuvé. Sinon, simple chat.
function folder() {
  const active = vscode.window.activeTextEditor?.document.uri;
  const found = (active && vscode.workspace.getWorkspaceFolder?.(active)) || vscode.workspace.workspaceFolders?.[0];
  return found?.uri.scheme === 'file' ? found.uri.fsPath : undefined;
}
const projectRoot = () => (vscode.workspace.isTrusted === false ? undefined : folder());

module.exports = { KEY, PANEL, cfg, folder, projectRoot };
