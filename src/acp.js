'use strict';
// Client ACP minimal : des messages JSON-RPC, un par ligne, avec un adaptateur.

function connect(child, { onUpdate, onPermission, onActivity = () => {} }) {
  let buffer = '', errors = '', nextId = 0, closed;
  const waiting = new Map();
  const send = (message) => { if (child.stdin.writable) child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`); };
  const fail = (error) => { closed = error; for (const w of waiting.values()) w.reject(error); waiting.clear(); };

  async function permission(message) {
    let outcome = { outcome: 'cancelled' };
    try {
      const allowed = (await onPermission(message.params.toolCall)) === true;
      // Jamais « toujours autoriser » à l'agent : ce qui vaut pour la conversation est retenu ici, dans conversation.js.
      const option = message.params.options.find((o) => o.kind === (allowed ? 'allow_once' : 'reject_once'));
      if (option) outcome = { outcome: 'selected', optionId: option.optionId };
    } catch { /* refusé */ }
    send({ id: message.id, result: { outcome } });
  }

  function receive(line) {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.method === 'session/request_permission') permission(message);
    else if (message.method === 'session/update') onUpdate(message.params.update);
    else if (message.method) { if (message.id !== undefined) send({ id: message.id, error: { code: -32601, message: 'non pris en charge' } }); }
    else {
      const w = waiting.get(message.id);
      if (!w) return;
      waiting.delete(message.id);
      if (message.error) w.reject(Object.assign(new Error(message.error.message || 'erreur de l’agent'), { code: message.error.code, data: message.error.data }));
      else w.resolve(message.result || {});
    }
  }

  child.stdin.on('error', () => {});
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (d) => { errors = (errors + d).slice(-2000); });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    onActivity();
    buffer += d;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const l of lines) if (l.trim()) receive(l);
  });
  child.on('error', (e) => fail(e));
  child.on('close', (code) => fail(new Error(errors.trim().slice(-400) || `L’agent s’est arrêté (code ${code}).`)));

  return {
    call(method, params) {
      if (closed) return Promise.reject(closed);
      return new Promise((resolve, reject) => { const id = ++nextId; waiting.set(id, { resolve, reject }); send({ id, method, params }); });
    },
    notify(method, params) { send({ method, params }); },
    fail,
  };
}

module.exports = { connect };
