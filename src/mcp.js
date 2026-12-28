'use strict';
// Serveur d'outils MCP que l'agent principal lance : « deleguer » et « attendre », transmis à l'extension
// par HTTP local. Il ne décide de rien.
const http = require('http');
const readline = require('readline');

const field = (description) => ({ type: 'string', description });
const TOOL = {
  name: 'deleguer',
  description: `Confie une mission bornée à un sous-agent : une autre IA, au contexte vierge, choisie par Aiguilleur. Tu reçois sa conclusion.
Délègue quand seule la conclusion compte (grosse lecture, exploration, tâche détachable). Fais toi-même les petites tâches, ce qu'une recherche de texte trouve, et lis toi-même ce que tu dois citer, juger ou modifier.
Le sous-agent ne voit pas la conversation : la mission doit se suffire. Vérifie son résultat avant de t'en servir. Un seul sous-agent travaille à la fois.`,
  inputSchema: {
    type: 'object',
    properties: {
      objectif: field('Ce qu’il faut trouver ou faire, et pourquoi.'),
      fichiers: field('Liste explicite des fichiers ou dossiers concernés.'),
      limites: field('Ce qu’il ne doit pas faire.'),
      reponse_attendue: field('Forme et contenu de la réponse.'),
    },
    required: ['objectif', 'fichiers', 'limites', 'reponse_attendue'],
  },
};
const WAIT = {
  name: 'attendre',
  description: 'Attend la suite d’une mission que « deleguer » a annoncée comme encore en cours. Rappelle-le tant que la conclusion n’est pas arrivée : terminer ton tour arrêterait le sous-agent.',
  inputSchema: { type: 'object', properties: { numero: { type: 'integer', description: 'Numéro de la mission.' } }, required: ['numero'] },
};
const TOOLS = [TOOL, WAIT];

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const failure = (text) => ({ text, isError: true });

// « http.request » et non « fetch », qui abandonne au bout de cinq minutes : un sous-agent peut durer plus.
function forward(tool, args) {
  return new Promise((resolve) => {
    const req = http.request(process.env.AIGUILLEUR_URL, { method: 'POST', headers: { authorization: process.env.AIGUILLEUR_TOKEN, 'content-type': 'application/json' } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { body += d; });
      res.on('end', () => { try { resolve(JSON.parse(body)); } catch { resolve(failure('Réponse illisible d’Aiguilleur.')); } });
    });
    req.on('error', () => resolve(failure('Aiguilleur ne répond plus.')));
    req.end(JSON.stringify({ tool, arguments: args }));
  });
}

async function receive(line) {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  if (m.id === undefined || !m.method) return;
  if (m.method === 'initialize') send({ id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'aiguilleur', version: '1' } } });
  else if (m.method === 'tools/list') send({ id: m.id, result: { tools: TOOLS } });
  else if (m.method === 'ping') send({ id: m.id, result: {} });
  else if (m.method === 'tools/call' && TOOLS.some((t) => t.name === m.params?.name)) {
    // Des nouvelles régulières évitent qu'un programme juge l'outil bloqué.
    const progressToken = m.params._meta?.progressToken;
    let progress = 0;
    const beat = progressToken === undefined ? undefined
      : setInterval(() => send({ method: 'notifications/progress', params: { progressToken, progress: ++progress } }), 20000);
    const r = await forward(m.params.name, m.params.arguments || {});
    clearInterval(beat);
    send({ id: m.id, result: { content: [{ type: 'text', text: r.text }], isError: !!r.isError } });
  } else send({ id: m.id, error: { code: -32601, message: 'non pris en charge' } });
}

readline.createInterface({ input: process.stdin }).on('line', receive);
