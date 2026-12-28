'use strict';
// Claude Code en agent : il lit le projet et agit, sous le contrôle de policy.js.
const fs = require('fs');
const path = require('path');
const { connect } = require('./acp');
const { autoAllow, hasGit } = require('./policy');
const { limitFamily } = require('./quota');
const P = require('./providers');

const ADAPTER = path.join(__dirname, '..', 'node_modules', '@agentclientprotocol', 'claude-agent-acp', 'dist', 'index.js');
const RULES = 'Réponds dans la langue de la question. Si une action est refusée, ne la contourne pas par un autre moyen : dis-le et propose la suite.';

// Les réglages Claude Code ne sont pas chargés : les consignes du projet sont transmises ici.
function instructions(root) {
  for (const name of ['AGENTS.md', 'CLAUDE.md']) {
    try {
      const text = fs.readFileSync(path.join(root, name), 'utf8');
      if (text.trim()) return `${RULES}\n\nConsignes du projet (${name}) :\n\n${text.slice(0, 20000)}`;
    } catch { /* fichier absent */ }
  }
  return RULES;
}

function command() {
  const node = P.findExecutable('node');
  return node ? { cmd: node, env: {} } : { cmd: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } };
}

function toProviderError(e) {
  if (e instanceof P.ProviderError) return e;
  const limit = e.data?.rateLimit;
  if (e.code === -32003 || (e.data?.errorKind === 'rate_limit' && limit?.status === 'rejected')) {
    return new P.ProviderError('limit', e.message, { resetsAt: limit?.resetsAt, family: limitFamily(limit?.rateLimitType) });
  }
  return P.classifyError([e.message, typeof e.data?.message === 'string' ? e.data.message : ''].join(' '));
}

async function askClaudeAgent({ messages, model, cmd, root, level, signal, timeoutMs, onText, onTool = () => {}, onPermission, onQuota = () => {}, onNote = () => {}, adapter }) {
  if (signal?.aborted) throw new P.ProviderError('cancel', 'Arrêté');
  let effective = level;
  if (level === 'equilibre' && !hasGit(root)) { effective = 'prudent'; onNote('Projet sans git : l’agent demande aussi avant chaque modification.'); }

  const node = command();
  const executable = adapter ? undefined : P.findExecutable(cmd);
  if (!adapter && !executable) throw new P.ProviderError('missing', `« ${cmd} » est introuvable.`);
  const [bin, args] = adapter || [node.cmd, [ADAPTER]];
  const child = P.launch(bin, args, root, { ...node.env, ...(executable ? { CLAUDE_CODE_EXECUTABLE: executable } : {}) });

  let text = '', gap = false, sessionId, acted = false, pending = 0, timer, used = model;
  const calls = new Map(), changed = new Set();
  let agent;
  const stop = (error) => { agent.fail(error); P.kill(child); };
  // Le délai ne court pas pendant qu'on attend ta réponse.
  const arm = () => { clearTimeout(timer); if (!pending) timer = setTimeout(() => stop(new P.ProviderError('error', 'Aucune réponse dans le délai prévu.')), timeoutMs); };

  const record = (update) => {
    const call = { ...calls.get(update.toolCallId), ...Object.fromEntries(Object.entries(update).filter(([, v]) => v !== undefined && v !== null)) };
    calls.set(update.toolCallId, call);
    if (call.status !== 'completed') return;
    if (['edit', 'delete', 'move', 'execute'].includes(call.kind)) acted = true;
    if (['edit', 'delete', 'move'].includes(call.kind)) {
      for (const l of [...(call.locations || []), ...(call.content || []).filter((c) => c.type === 'diff')]) {
        if (l.path) changed.add(path.relative(root, l.path) || l.path);
      }
    }
  };

  agent = connect(child, {
    onActivity: arm,
    onUpdate(u) {
      if (u._meta?.['_claude/rateLimit']) onQuota(u._meta['_claude/rateLimit']);
      if (u.sessionUpdate === 'agent_message_chunk' && u.content?.text) {
        const piece = (gap && text ? '\n\n' : '') + u.content.text;
        gap = false; text += piece; onText(piece);
      } else if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
        gap = true;
        record(u);
        const call = calls.get(u.toolCallId);
        onTool({ id: u.toolCallId, kind: call.kind, title: call.rawInput?.command || call.title, status: call.status });
      } else if (u.sessionUpdate === 'current_mode_update' && u.currentModeId !== 'default') {
        stop(new P.ProviderError('error', `L’agent a changé de mode (${u.currentModeId}) : arrêt par prudence.`));
      }
    },
    async onPermission(request) {
      const call = { ...calls.get(request.toolCallId), ...request };
      if (autoAllow(call, { level: effective, root })) { acted = true; return true; }
      pending++; clearTimeout(timer);
      try {
        const allowed = await onPermission(call);
        if (allowed) acted = true;
        return allowed;
      } finally { pending--; arm(); }
    },
  });
  const abort = () => { if (sessionId) agent.notify('session/cancel', { sessionId }); stop(new P.ProviderError('cancel', 'Arrêté')); };
  signal?.addEventListener('abort', abort, { once: true });

  try {
    arm();
    await agent.call('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const session = await agent.call('session/new', { cwd: root, mcpServers: [], _meta: {
      systemPrompt: { append: instructions(root) },
      // Aucun réglage hérité : ni règles « toujours autoriser », ni dossiers en plus, ni hooks, ni MCP.
      claudeCode: { options: { settingSources: [], strictMcpConfig: true, allowDangerouslySkipPermissions: false } },
    } });
    sessionId = session.sessionId;
    // Dans ce mode, Claude demande aussi avant de modifier : c'est policy.js qui tranche.
    await agent.call('session/set_mode', { sessionId, modeId: 'default' });
    if (model) {
      const option = session.configOptions?.find((o) => o.category === 'model');
      if (!option?.options.some((o) => o.value === model)) throw new P.ProviderError('error', `Modèle « ${model} » inconnu de l’agent.`);
      await agent.call('session/set_config_option', { sessionId, configId: option.id, value: model });
    } else used = session.configOptions?.find((o) => o.category === 'model')?.currentValue;
    const answer = await agent.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: P.transcript(messages) }] });
    if (answer.stopReason === 'cancelled' && signal?.aborted) throw new P.ProviderError('cancel', 'Arrêté');
    if (answer.stopReason === 'refusal') throw new P.ProviderError('error', 'Le modèle a refusé de répondre.');
    if (!text) text = changed.size ? 'Fait.' : 'Aucune réponse de l’agent.';
    return { text, model: used || 'modèle par défaut', agent: true, acted, changed: [...changed] };
  } catch (e) {
    const error = toProviderError(e);
    // Après une action, pas de relais automatique : on s'arrête et on montre ce qui a changé.
    if (acted) Object.assign(error, { acted, changed: [...changed], text });
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    P.kill(child);
  }
}

module.exports = { askClaudeAgent, instructions, ADAPTER };
