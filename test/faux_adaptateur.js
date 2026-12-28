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
let cwd;
const quota = (id) => send({ id, error: { code: -32003, message: 'Quota exceeded', data: { errorKind: 'rate_limit', rateLimit: { status: 'rejected', resetsAt: 4000000000, rateLimitType: 'seven_day_opus' } } } });

async function prompt(id, text) {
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
    if (m.method === 'initialize') note({ env: Object.fromEntries(Object.entries(process.env).filter(([k, v]) => /^ANTHROPIC|^CLAUDE_CONFIG/.test(k) || v.includes('cle-secrete'))) });
    if (m.method === 'session/new') { cwd = m.params.cwd; send({ id: m.id, result: { sessionId: 's', configOptions: [{ id: 'model', category: 'model', currentValue: 'sonnet', options: [{ value: 'sonnet' }, { value: 'haiku' }, { value: 'gemini-4-neon' }] },
      { id: 'effort', category: 'thought_level', currentValue: 'medium', options: [{ value: 'default' }, { value: 'low' }, { value: 'medium' }, { value: 'high' }] }] } }); }
    else if (m.method === 'session/set_mode' && m.params.modeId === 'auto' && process.env.FAUX_SANS_AUTO) send({ id: m.id, error: { code: -32602, message: 'mode indisponible' } });
    else if (m.method === 'session/prompt') prompt(m.id, m.params.prompt[0].text);
    else if (m.id !== undefined) send({ id: m.id, result: {} });
  }
});
