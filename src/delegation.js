'use strict';
// Le côté extension des outils « deleguer » et « attendre » : les missions passent une à une à handle().
const http = require('http');
const crypto = require('crypto');
const path = require('path');

const MCP = path.join(__dirname, 'mcp.js');
const FIELDS = ['objectif', 'fichiers', 'limites', 'reponse_attendue'];
// La demande parle elle-même de sous-agents : l'outil est donné quel que soit le niveau.
const ASKED = /sous[- ]?agents?|délègu|délégu|sub[- ]?agents?/i;

// Antigravity abandonne un outil au bout de trois minutes (essayé) : l'outil rend la main avant.
const WAIT_MS = 150000;

// Ce que lit l'agent principal, en plus de la description des outils.
const instruction = (name) => `Pour confier un travail à un sous-agent, utilise l'outil « deleguer » du serveur « ${name} » plutôt que tes sous-agents internes : l'utilisateur suit ainsi leur avancement et ses quotas sont répartis. Exception : un rôle précis désigné par une skill.`;

// Ce que reçoit le sous-agent.
const prompt = (m) => `Mission confiée par un autre agent. Tu n'as pas accès à sa conversation. Fais seulement cette mission et ne délègue rien.

Objectif : ${m.objectif}
Fichiers concernés : ${m.fichiers}
Limites : ${m.limites}
Réponse attendue : ${m.reponse_attendue}

Termine par une réponse concise : l'agent qui t'envoie ne voit qu'elle.`;

// Un nom imprévisible : un projet ne peut pas déclarer un serveur homonyme pour obtenir l'accord automatique.
// Il reste le même pendant une conversation : en changer ferait relire tout le contexte au plein tarif.
const newName = () => `aiguilleur_${crypto.randomBytes(3).toString('hex')}`;

// node : { cmd, env } pour lancer mcp.js. handle(mission, signal) renvoie { text, isError }.
function startDelegation({ node, handle, signal, name = newName(), waitMs = WAIT_MS }) {
  const token = crypto.randomBytes(24).toString('hex');
  const abort = new AbortController();
  const stop = () => abort.abort();
  signal?.addEventListener('abort', stop, { once: true });
  let queue = Promise.resolve(), number = 0;
  const jobs = new Map();
  // La conclusion si elle arrive à temps, sinon de quoi revenir la chercher.
  const within = (id) => new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ text: `Le sous-agent travaille encore sur la mission n° ${id}. Appelle « attendre » avec numero ${id}. Ne termine pas ton tour avant d'avoir sa conclusion.` }), waitMs);
    jobs.get(id).then((r) => { clearTimeout(timer); resolve(r); });
  });
  const launch = (mission) => {
    const missing = FIELDS.filter((f) => typeof mission?.[f] !== 'string' || !mission[f].trim());
    if (missing.length) return { text: `Mission refusée, champs manquants : ${missing.join(', ')}.`, isError: true };
    const id = ++number;
    const job = queue.then(() => (abort.signal.aborted ? { text: 'Arrêté.', isError: true } : handle(mission, abort.signal)))
      .catch((e) => ({ text: `Échec de la délégation : ${e.message}`, isError: true }));
    queue = job;
    jobs.set(id, job);
    return within(id);
  };
  const server = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || req.headers.authorization !== token) return res.writeHead(401).end();
    const reply = (r) => { if (!res.writableEnded) res.end(JSON.stringify(r)); };
    let request;
    try {
      let body = '';
      req.setEncoding('utf8');
      for await (const chunk of req) body += chunk;
      request = JSON.parse(body);
    } catch { return reply({ text: 'Mission illisible.', isError: true }); }
    const id = Number(request?.arguments?.numero);
    if (request?.tool === 'attendre') return reply(jobs.has(id) ? await within(id) : { text: 'Aucune mission de ce numéro.', isError: true });
    return reply(await launch(request?.arguments));
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const env = { ...node.env, AIGUILLEUR_URL: `http://127.0.0.1:${server.address().port}`, AIGUILLEUR_TOKEN: token };
      resolve({
        name,
        mcpServers: [{ name, command: node.cmd, args: [MCP], env: Object.entries(env).map(([k, value]) => ({ name: k, value })) }],
        // Attend la fin des sous-agents en cours, arrêtés avec l'agent principal.
        async close() {
          stop();
          signal?.removeEventListener('abort', stop);
          await queue;
          server.closeAllConnections?.();
          server.close();
        },
      });
    });
  });
}

module.exports = { startDelegation, newName, prompt, instruction, ASKED, FIELDS };
