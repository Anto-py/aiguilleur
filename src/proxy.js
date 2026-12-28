'use strict';
// Relais local vers Ollama Cloud, le temps d'une question. La clé reste dans l'extension :
// l'agent ne reçoit qu'un jeton à usage local, inutile ailleurs et après l'arrêt du relais.
const http = require('http');
const crypto = require('crypto');

function startProxy({ key, target = 'https://ollama.com' }) {
  const token = crypto.randomBytes(24).toString('hex');
  const abort = new AbortController();
  const server = http.createServer(async (req, res) => {
    const given = req.headers['x-api-key'] || String(req.headers.authorization || '').replace(/^Bearer /i, '');
    if (given !== token) return res.writeHead(401).end();
    if (!req.url.startsWith('/v1/')) return res.writeHead(404).end();
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const headers = { authorization: `Bearer ${key}` };
      for (const h of ['content-type', 'accept', 'anthropic-version', 'anthropic-beta']) if (req.headers[h]) headers[h] = req.headers[h];
      const answer = await fetch(`${target}${req.url}`, { method: req.method, headers, redirect: 'error', signal: abort.signal,
        body: chunks.length ? Buffer.concat(chunks) : undefined });
      res.writeHead(answer.status, { 'content-type': answer.headers.get('content-type') || 'application/json' });
      if (answer.body) for await (const c of answer.body) res.write(c);
      res.end();
    } catch {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    }
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({
      url: `http://127.0.0.1:${server.address().port}`, token,
      close() { abort.abort(); server.closeAllConnections?.(); server.close(); },
    }));
  });
}

module.exports = { startProxy };
