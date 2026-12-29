'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { review, readVerdict } = require('../src/review');

test('seul un « allow » net autorise', () => {
  assert.deepEqual(readVerdict('allow : lance les tests'), { allow: true, reason: 'lance les tests' });
  assert.equal(readVerdict('**Allow**: ok').allow, true);
  assert.equal(readVerdict('<think>allow</think>ask: efface').allow, false);
  assert.equal(readVerdict('allow or ask').allow, false);
  for (const t of ['', undefined, 'Je pense que allow', 'allowed', 'oui']) assert.equal(readVerdict(t), undefined, String(t));
});

test('le juge reçoit mes messages et l’action ; une panne, un silence ou une commande trop longue n’autorisent rien', async () => {
  let body, reply = [200, { choices: [{ message: { content: 'allow: test' } }], usage: { prompt_tokens: 5, completion_tokens: 2 } }];
  const server = http.createServer((q, s) => { let d = ''; q.on('data', (x) => { d += x; }).on('end', () => { body = JSON.parse(d); if (reply) { s.statusCode = reply[0]; s.end(JSON.stringify(reply[1])); } }); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const run = (more) => review({ baseUrl: `http://127.0.0.1:${server.address().port}`, key: 'k', model: 'm', asked: ['corrige'], previous: ['ls'], action: { type: 'command', command: 'npm test' }, ...more });
  try {
    assert.deepEqual(await run(), { allow: true, reason: 'test', usage: { input: 5, output: 2 } });
    assert.deepEqual(JSON.parse(body.messages[1].content), { user_messages: ['corrige'], previous_actions: ['ls'], action: { type: 'command', command: 'npm test' } });
    assert.equal((await run({ action: { type: 'command', command: 'x'.repeat(9000) } })).allow, false);
    reply = [500, {}]; await assert.rejects(run());
    reply = [200, { choices: [{ message: { content: 'peut-être' } }] }]; await assert.rejects(run(), /illisible/);
    reply = undefined; await assert.rejects(run({ timeoutMs: 100 }), { name: 'TimeoutError' });
  } finally { server.closeAllConnections(); server.close(); }
});
