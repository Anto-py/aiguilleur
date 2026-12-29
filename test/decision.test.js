'use strict';
// Le modèle de décision hors d'Ollama Cloud : adresse, clé, réponse, et l'assistant qui le règle.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const J = require('../src/decision');

// Un faux service au format d'OpenAI. reply(question) donne le texte du modèle, ou { status }.
async function service(reply, models = ['petit', 'grand']) {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const sent = body ? JSON.parse(body) : undefined;
    seen.push({ url: req.url, auth: req.headers.authorization, sent });
    if (req.url === '/v1/models') {
      if (!models) return res.writeHead(404).end();
      return res.end(JSON.stringify({ data: models.map((id) => ({ id })) }));
    }
    const r = await reply(JSON.parse(sent.messages[1].content).question);
    if (r?.status) return res.writeHead(r.status, r.headers).end('refus');
    res.end(JSON.stringify({ choices: [{ message: { content: r } }] }));
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${server.address().port}/v1`, seen, close: () => { server.closeAllConnections(); server.close(); } };
}
const good = (q) => (/Traduis/.test(q) ? 'simple' : /base/.test(q) ? 'Difficile.' : 'moyenne');

test('adresse : https, ou cet ordinateur ; une clé par serveur', () => {
  assert.equal(J.checkUrl(' https://api.exemple.com/v1/ ').base, 'https://api.exemple.com/v1');
  assert.equal(J.checkUrl('https://api.exemple.com/v1/chat/completions').base, 'https://api.exemple.com/v1');
  assert.equal(J.checkUrl('http://localhost:1234/v1').local, true);
  for (const bad of ['', undefined, 'exemple', 'http://exemple.com/v1', 'http://localhost.exemple.com', 'ftp://localhost', 'https://moi:secret@exemple.com', 'https://exemple.com/v1?cle=1']) assert.throws(() => J.checkUrl(bad), undefined, String(bad));
  assert.notEqual(J.keyName('https://a.com/v1'), J.keyName('https://b.com/v1'));
  for (const s of J.SERVICES) J.checkUrl(s.url);
});

test('réponse : un seul niveau nommé, sinon rien', () => {
  assert.equal(J.readTier('Difficile.'), 'difficile');
  assert.equal(J.readTier('<think>simple ou moyenne ?</think>\nmoyenne'), 'moyenne');
  for (const bad of ['simple ou moyenne', 'simplement', '', undefined, 'je ne sais pas']) assert.equal(J.readTier(bad), undefined);
});

test('la question part avec les critères de Clef, la clé et le modèle ; le niveau revient', async () => {
  const s = await service(good);
  try {
    const r = await J.decideElsewhere({ url: s.url, model: 'petit', key: 'cle', text: 'Traduis ceci', previousAnswer: 'fin' });
    assert.deepEqual(r, { tier: 'simple', reasons: ['jugée par petit'] });
    const [{ url, auth, sent }] = s.seen;
    assert.equal(url, '/v1/chat/completions');
    assert.equal(auth, 'Bearer cle');
    assert.equal(sent.model, 'petit');
    assert.match(sent.messages[0].content, /wrap-up[\s\S]*exactly one word/);
    assert.equal(JSON.parse(sent.messages[1].content).previous_answer_end, 'fin');
  } finally { s.close(); }
});

test('hors sujet, clé refusée, redirection, lenteur ou adresse muette : une erreur, donc les règles locales', async () => {
  const cases = [[() => 'Bonjour !', /pas répondu par un niveau/], [() => ({ status: 401 }), /clé absente ou refusée/], [() => ({ status: 500 }), /erreur 500 : refus/],
    [() => ({ status: 302, headers: { location: 'https://exemple.com' } }), /injoignable/]];
  for (const [reply, expected] of cases) {
    const s = await service(reply);
    try { await assert.rejects(J.decideElsewhere({ url: s.url, model: 'm', text: 'q' }), expected); } finally { s.close(); }
  }
  const slow = await service(() => new Promise((r) => setTimeout(r, 1000, 'simple')));
  try { await assert.rejects(J.decideElsewhere({ url: slow.url, model: 'm', text: 'q', timeoutMs: 50 }), { name: 'TimeoutError' }); } finally { slow.close(); }
  await assert.rejects(J.decideElsewhere({ url: slow.url, model: 'm', text: 'q' }), /injoignable/);
  await assert.rejects(J.decideElsewhere({ url: slow.url, text: 'q' }), /aucun modèle/);
});

// Déroule l'assistant : picks répond aux listes, inputs aux champs.
async function wizard({ picks, inputs = [], settings = {}, keys = {}, confirm }) {
  const said = [], shown = [];
  const vscode = {
    ConfigurationTarget: { Global: 1 }, ProgressLocation: { Notification: 15 },
    workspace: { getConfiguration: () => ({ get: (k) => settings[k], update: async (k, v) => { settings[k] = v; } }) },
    window: {
      showQuickPick: async (items) => { shown.push(items); const want = picks.shift(); return items.find((i) => (i.label || i) === want); },
      showInputBox: async () => inputs.shift(),
      showInformationMessage: async (t) => { said.push(t); },
      showErrorMessage: async (t) => { said.push(t); },
      showWarningMessage: async (t, o, b) => { said.push(t); return confirm ? b : undefined; },
      withProgress: (_, fn) => fn(),
    },
  };
  const secrets = { get: async (k) => keys[k], store: async (k, v) => { keys[k] = v; }, delete: async (k) => { delete keys[k]; } };
  await J.configure({ vscode, secrets });
  return { settings, keys, said, shown };
}

test('assistant : service, clé, modèle, essai, puis enregistrement', async () => {
  const s = await service(good);
  try {
    const r = await wizard({ picks: ['Autre adresse…', 'petit'], inputs: [s.url, ' cle '] });
    assert.deepEqual(r.settings, { 'decision.url': s.url, 'decision.customModel': 'petit', 'decision.mode': 'adresse' });
    assert.deepEqual(r.keys, { [J.keyName(s.url)]: 'cle' });
    assert.match(r.said.join(), /3 sur 3/);
    // Clé gardée si le champ reste vide, puis supprimée à la demande.
    const again = await wizard({ picks: ['Autre adresse…', 'grand'], inputs: [s.url, ''], settings: r.settings, keys: r.keys });
    assert.equal(again.settings['decision.customModel'], 'grand');
    assert.equal(s.seen.at(-1).auth, 'Bearer cle');
    assert.deepEqual((await wizard({ picks: ['Supprimer la clé enregistrée'], settings: r.settings, keys: r.keys })).keys, {});
  } finally { s.close(); }
});

test('assistant : clé refusée, abandon ou juge peu fiable, rien ne change', async () => {
  const refused = await service(() => ({ status: 401 })), wrong = await service(() => 'simple', null);
  try {
    const bad = await wizard({ picks: ['Autre adresse…', 'petit'], inputs: [refused.url, 'x'] });
    assert.match(bad.said.join(), /clé absente ou refusée. Rien n’a été changé/);
    const left = await wizard({ picks: ['Autre adresse…'], inputs: [wrong.url, undefined] });
    // Sans liste de modèles, le nom s'écrit à la main.
    const unsure = await wizard({ picks: ['Autre adresse…'], inputs: [wrong.url, '', 'm'] });
    assert.match(unsure.said.join(), /1 sur 3/);
    for (const r of [bad, left, unsure]) assert.deepEqual([r.settings, r.keys], [{}, {}]);
    const kept = await wizard({ picks: ['Autre adresse…'], inputs: [wrong.url, '', 'm'], confirm: true });
    assert.equal(kept.settings['decision.mode'], 'adresse');
  } finally { refused.close(); wrong.close(); }
});

test('assistant : revenir à Clef ou aux règles', async () => {
  assert.equal((await wizard({ picks: ['Clef, sur Ollama Cloud'] })).settings['decision.mode'], 'modele');
  assert.equal((await wizard({ picks: ['Aucun modèle : règles locales'] })).settings['decision.mode'], 'regles');
});
