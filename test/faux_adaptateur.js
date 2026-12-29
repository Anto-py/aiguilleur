'use strict';
// Imite l'adaptateur ACP. Le scénario est le texte de la demande ; tout ce qui est reçu est noté.
const fs = require('fs');
const received = [], waiting = new Map();
const note = (x) => { received.push(x); fs.writeFileSync(process.env.FAUX_LOG, JSON.stringify(received)); };
const send = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
const update = (u) => send({ method: 'session/update', params: { update: u } });
const ask = (toolCall) => new Promise((resolve) => {
  const id = 1000 + waiting.size;
  waiting.set(id, resolve);
  send({ id, method: 'session/request_permission', params: { toolCall, options: ['allow_always', 'allow_once', 'reject_once'].map((kind) => ({ optionId: kind, kind })) } });
});
let cwd, servers = [];
const quota = (id) => send({ id, error: { code: -32003, message: 'Quota exceeded', data: { errorKind: 'rate_limit', rateLimit: { status: 'rejected', resetsAt: 4000000000, rateLimitType: 'seven_day_opus' } } } });

async function prompt(id, text) {
  if (text.includes('arrière-plan')) {
    const meta = (toolName, parentToolUseId) => ({ claudeCode: { toolName, ...(parentToolUseId ? { parentToolUseId } : {}) } });
    update({ sessionUpdate: 'tool_call', _meta: meta('Agent'), toolCallId: 'a1', kind: 'think', title: 'Lire', rawInput: { description: 'Lire', prompt: 'Lis' }, status: 'pending' });
    update({ sessionUpdate: 'tool_call_update', _meta: meta('Agent'), toolCallId: 'a1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'Async agent launched successfully. (internal)' } }] });
    update({ sessionUpdate: 'tool_call', _meta: meta('Read', 'a1'), toolCallId: 'r1', kind: 'read', title: 'Read a.js', status: 'pending' });
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'terminé' } });
    return send({ id, result: { stopReason: 'end_turn' } });
  }
  if (text.includes('interne')) {
    // Formes relevées chez Claude Code.
    const meta = (toolName, parentToolUseId) => ({ claudeCode: { toolName, ...(parentToolUseId ? { parentToolUseId } : {}) } });
    update({ sessionUpdate: 'tool_call', _meta: meta('Agent'), toolCallId: 'a1', kind: 'think', title: 'Task', rawInput: {}, status: 'pending' });
    update({ sessionUpdate: 'tool_call_update', _meta: meta('Agent'), toolCallId: 'a1', title: 'Lire agenda', rawInput: { description: 'Lire agenda', prompt: 'Lis src/agenda.js', subagent_type: 'Explore', run_in_background: false } });
    update({ sessionUpdate: 'tool_call', _meta: meta('Read', 'a1'), toolCallId: 'r1', kind: 'read', title: 'Read src/agenda.js', status: 'pending' });
    update({ sessionUpdate: 'tool_call_update', _meta: meta('Agent'), toolCallId: 'a1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: '45 secondes' } }] });
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'terminé' } });
    return send({ id, result: { stopReason: 'end_turn' } });
  }
  if (text.includes('confie')) {
    const call = { toolCallId: 'd1', kind: 'execute', title: `${servers[0].name}: deleguer`, rawInput: { server: servers[0].name, tool: 'deleguer' } };
    update({ sessionUpdate: 'tool_call', ...call, status: 'pending' });
    note({ outcome: (await ask(call)).outcome });
    // Plus long que le délai d'inactivité : seule la suspension du délai permet d'aller au bout.
    if (text.includes('longtemps')) await new Promise((r) => setTimeout(r, 700));
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'd1', status: 'completed' });
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'terminé' } });
    return send({ id, result: { stopReason: 'end_turn' } });
  }
  if (text.includes('lit puis')) {
    update({ sessionUpdate: 'tool_call', toolCallId: 'l1', kind: 'read', title: 'Read File', locations: [{ path: `${cwd}/lu.md` }], status: 'completed' });
    fs.writeFileSync(`${cwd}/par_commande.md`, 'x');
    update({ sessionUpdate: 'tool_call', toolCallId: 'l2', kind: 'execute', title: 'cmd', rawInput: { command: 'echo x > par_commande.md' }, status: 'completed' });
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'terminé' } });
    return send({ id, result: { stopReason: 'end_turn' } });
  }
  if (text.includes('muette')) {
    update({ sessionUpdate: 'tool_call', toolCallId: 'm1', kind: 'execute', title: 'Terminal', rawInput: { command: 'npm test' }, status: 'in_progress' });
    await new Promise((r) => setTimeout(r, 700)); // plus long que le délai d'inactivité
    if (text.includes('sans fin annoncée')) return update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'je continue' } });
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'm1', status: 'completed' });
    if (text.includes('puis rien')) return;
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'terminé' } });
    return send({ id, result: { stopReason: 'end_turn' } });
  }
  if (text.includes('attends')) return;
  if (text.includes('mode')) return update({ sessionUpdate: 'current_mode_update', currentModeId: 'bypassPermissions' });
  if (text.includes('quota seul')) return quota(id);
  if (text.includes('deux temps')) update({ sessionUpdate: 'tool_call', toolCallId: 't0', kind: 'edit', title: 'Write b.txt', locations: [{ path: `${cwd}/b.txt` }], status: 'completed' });
  const edit = text.includes('écrit');
  const call = text.includes('à la agy') ? { toolCallId: 't1', kind: 'execute', title: 'touch y', rawInput: { CommandLine: 'touch y' } } : edit
    ? { toolCallId: 't1', kind: 'edit', title: 'Write a.txt', locations: [{ path: `${cwd}/a.txt` }], rawInput: { file_path: `${cwd}/a.txt` } }
    : { toolCallId: 't1', kind: 'execute', title: 'rm x', rawInput: { command: 'rm x' } };
  update({ sessionUpdate: 'tool_call', ...call, status: 'pending' });
  const answer = await ask(call);
  note({ outcome: answer.outcome });
  update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: answer.outcome.optionId === 'allow_once' ? 'completed' : 'failed' });
  if (text.includes('puis quota')) return quota(id);
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'terminé' } });
  update({ sessionUpdate: 'usage_update', used: 1200, size: 200000 });
  send({ id, result: { stopReason: 'end_turn' } });
}

let buffer = '';
process.stdin.on('data', (d) => {
  buffer += d;
  const lines = buffer.split('\n');
  buffer = lines.pop();
  for (const line of lines.filter((l) => l.trim())) {
    const m = JSON.parse(line);
    if (!m.method) { waiting.get(m.id)(m.result); continue; }
    note({ method: m.method, params: m.params });
    if (m.method === 'initialize') note({ env: Object.fromEntries(Object.entries(process.env).filter(([k, v]) => /^ANTHROPIC|^CLAUDE_CONFIG|^PLAYWRIGHT/.test(k) || v.includes('cle-secrete'))) });
    if (m.method === 'session/resume' && m.params.sessionId === 'perdue') { send({ id: m.id, error: { code: -32002, message: 'Resource not found' } }); continue; }
    // L'ancienne conversation est redite à la réouverture.
    if (m.method === 'session/resume') {
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ancienne réponse' } });
      update({ sessionUpdate: 'tool_call', toolCallId: 'vieux', kind: 'edit', title: 'Write vieux.txt', locations: [{ path: `${m.params.cwd}/vieux.txt` }], status: 'completed' });
    }
    if (['session/new', 'session/resume'].includes(m.method)) { cwd = m.params.cwd; servers = m.params.mcpServers; send({ id: m.id, result: { ...(m.method === 'session/new' ? { sessionId: 's' } : {}), configOptions: [{ id: 'model', category: 'model', currentValue: 'sonnet', options: [{ value: 'sonnet' }, { value: 'haiku' }, { value: 'gemini-4-neon' }] },
      { id: 'effort', category: 'thought_level', currentValue: 'medium', options: [{ value: 'default' }, { value: 'low' }, { value: 'medium' }, { value: 'high' }] }] } }); }
    else if (m.method === 'session/set_mode' && m.params.modeId === 'auto' && process.env.FAUX_SANS_AUTO) send({ id: m.id, error: { code: -32602, message: 'mode indisponible' } });
    else if (m.method === 'session/prompt') prompt(m.id, m.params.prompt[0].text);
    else if (m.id !== undefined) {
      send({ id: m.id, result: {} });
      if (m.params?.configId === 'model') update({ sessionUpdate: 'usage_update', used: 0, size: m.params.value === 'haiku' ? 200000 : 1048576 });
    }
  }
});
