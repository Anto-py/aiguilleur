'use strict';
// Les IA en agent : chacune lit le projet et agit, sous le contrôle de policy.js.
// Un tronc commun (runAgent), puis ce qui est propre à chaque service.
const fs = require('fs');
const { pathToFileURL } = require('url');
const os = require('os');
const path = require('path');
const { connect } = require('./acp');
const { autoAllow, hasGit } = require('./policy');
const { limitFamily } = require('./quota');
const P = require('./providers');
const { startProxy } = require('./proxy');

const ADAPTER = path.join(__dirname, '..', 'node_modules', '@agentclientprotocol', 'claude-agent-acp', 'dist', 'index.js');
const CODEX_ADAPTER = path.join(__dirname, '..', 'node_modules', '@agentclientprotocol', 'codex-acp', 'dist', 'index.js');
const RULES = 'Réponds dans la langue de la question. Si une action est refusée, ne la contourne pas par un autre moyen : dis-le et propose la suite.';

// Claude Code lit lui-même CLAUDE.md. Un projet qui n'a qu'un AGENTS.md le reçoit ici.
function instructions(root) {
  if (['CLAUDE.md', path.join('.claude', 'CLAUDE.md')].some((f) => fs.existsSync(path.join(root, f)))) return RULES;
  try {
    const text = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
    if (text.trim()) return `${RULES}\n\nConsignes du projet (AGENTS.md) :\n\n${text.slice(0, 20000)}`;
  } catch { /* fichier absent */ }
  return RULES;
}

// Le verrou écarte toutes les règles des réglages, interdictions comprises : celles-ci sont reportées.
function restrictions(root, configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')) {
  const deny = [], ask = [];
  for (const file of [path.join(configDir, 'settings.json'), path.join(root, '.claude', 'settings.json'), path.join(root, '.claude', 'settings.local.json')]) {
    let permissions;
    try { permissions = JSON.parse(fs.readFileSync(file, 'utf8')).permissions || {}; }
    catch (e) {
      if (e.code === 'ENOENT') continue;
      throw new P.ProviderError('error', `Réglages illisibles (${file}) : l’agent n’est pas lancé, des interdictions pourraient manquer.`);
    }
    deny.push(...(permissions.deny || []));
    ask.push(...(permissions.ask || []));
  }
  return { deny, ask };
}

// Fichiers, skills, hooks et MCP comme dans Claude Code. Seules les autorisations restent au plugin.
// En mode libre, le filtre « auto » de Claude Code est permis ; « bypass » ne l'est jamais.
function sessionOptions(root, level) {
  return {
    settingSources: ['user', 'project', 'local'],
    strictMcpConfig: false,
    allowDangerouslySkipPermissions: false,
    managedSettings: {
      allowManagedPermissionRulesOnly: true,
      permissions: { ...restrictions(root), disableBypassPermissionsMode: 'disable', ...(level === 'libre' ? {} : { disableAutoMode: 'disable' }) },
    },
  };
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

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
// Le niveau demandé, ou le plus proche en dessous parmi ceux du modèle.
const nearest = (wanted, available) => EFFORTS.slice(0, EFFORTS.indexOf(wanted) + 1).reverse().find((e) => available.includes(e));

const toBlock = (m) => (m.mime === 'application/pdf'
  ? { type: 'resource', resource: { uri: pathToFileURL(m.path).href, mimeType: m.mime, blob: m.data } }
  : { type: 'image', mimeType: m.mime, data: m.data });

const modelOption = (config) => config?.find((o) => o.category === 'model');
const effortOption = (config) => config?.find((o) => o.category === 'thought_level' || o.id === 'reasoning_effort');

// Sans git, rien ne s'annule : « équilibré » devient « prudent ».
function guard(level, root, onNote) {
  if (hasGit(root)) return level;
  if (level === 'equilibre') { onNote('Projet sans git : l’agent demande aussi avant chaque modification.'); return 'prudent'; }
  if (level === 'libre') onNote('Projet sans git : ce que l’agent modifie ne pourra pas être annulé.');
  return level;
}

// Choisit le modèle puis le niveau de réflexion, dont les valeurs dépendent du modèle.
async function choose({ call, sessionId, config }, { model, effort, onNote }) {
  let options = config, used;
  if (model) {
    const option = modelOption(options);
    if (!option?.options.some((o) => o.value === model)) throw new P.ProviderError('error', `Modèle « ${model} » inconnu de l’agent.`);
    const changed = await call('session/set_config_option', { sessionId, configId: option.id, value: model });
    options = changed.configOptions || options;
    used = model;
  } else used = modelOption(options)?.currentValue;
  if (effort) {
    const option = effortOption(options);
    const value = option && nearest(effort, option.options.map((o) => o.value));
    if (value) await call('session/set_config_option', { sessionId, configId: option.id, value });
    if (value !== effort) onNote(value ? `Réflexion ramenée à « ${value} » pour ce modèle.` : 'Ce modèle n’a pas de réglage de réflexion.');
  }
  return used;
}

const WRITES = ['edit', 'delete', 'move', 'execute'];

// Une session ACP, une question. spec : start() lance le programme, meta accompagne la session,
// configure() règle modèle et mode et renvoie { model, modes } (les modes tolérés ensuite).
async function runAgent(spec, { messages, root, level, signal, timeoutMs, onText, onTool = () => {}, onPermission, onQuota = () => {}, onContext = () => {} }) {
  if (signal?.aborted) throw new P.ProviderError('cancel', 'Arrêté');
  const child = spec.start();
  let text = '', gap = false, sessionId, acted = false, refused = false, pending = 0, timer, context, modes;
  const calls = new Map(), changed = new Set();
  const granted = new Set(), denied = new Set(), unanswered = new Set();
  // Ce que l'agent a tenté, pour le transmettre à l'IA qui reprendrait après une interruption.
  const journal = () => [...calls].filter(([id, c]) => WRITES.includes(c.kind) || granted.has(id) || denied.has(id) || unanswered.has(id))
    .slice(-40).map(([id, c]) => {
      const what = c.rawInput?.command || c.title || c.kind || 'action';
      const fate = unanswered.has(id) ? 'pas exécuté, arrêt avant la réponse à la demande' : denied.has(id) ? 'refusé' : c.status === 'completed' ? 'fait' : c.status === 'failed' ? 'échoué' : 'résultat inconnu';
      return `${String(what).replace(/\s+/g, ' ').slice(0, 200)} : ${fate}`;
    });
  let agent;
  const stop = (error) => { agent.fail(error); P.kill(child); };
  // Le délai ne court pas pendant qu'on attend ta réponse.
  const arm = () => { clearTimeout(timer); if (!pending) timer = setTimeout(() => stop(new P.ProviderError('error', 'Aucune réponse dans le délai prévu.')), timeoutMs); };

  // Antigravity nomme la commande « CommandLine ».
  const normalize = (call) => (call.rawInput?.CommandLine && !call.rawInput.command ? { ...call, rawInput: { ...call.rawInput, command: call.rawInput.CommandLine } } : call);
  const record = (update) => {
    const call = normalize({ ...calls.get(update.toolCallId), ...Object.fromEntries(Object.entries(update).filter(([, v]) => v !== undefined && v !== null)) });
    calls.set(update.toolCallId, call);
    if (call.status !== 'completed') return;
    if (WRITES.includes(call.kind)) acted = true;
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
      if (u.sessionUpdate === 'usage_update' && u.used) { context = { used: u.used, size: u.size }; onContext(context); }
      if (u.sessionUpdate === 'agent_message_chunk' && u.content?.text) {
        const piece = (gap && text ? '\n\n' : '') + u.content.text;
        gap = false; text += piece; onText(piece);
      } else if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
        gap = true;
        record(u);
        const call = calls.get(u.toolCallId);
        onTool({ id: u.toolCallId, kind: call.kind, title: call.rawInput?.command || call.title, status: call.status });
      } else if (u.sessionUpdate === 'current_mode_update' && modes && !modes.includes(u.currentModeId)) {
        stop(new P.ProviderError('error', `L’agent a changé de mode (${u.currentModeId}) : arrêt par prudence.`));
      }
    },
    async onPermission(request) {
      const call = normalize({ ...calls.get(request.toolCallId), ...request });
      // Une demande peut arriver avant que l'appel ait été annoncé.
      calls.set(call.toolCallId, { ...call, status: calls.get(call.toolCallId)?.status });
      if (autoAllow(call, { level, root })) { acted = true; granted.add(call.toolCallId); return true; }
      pending++; clearTimeout(timer);
      unanswered.add(call.toolCallId);
      try {
        const allowed = await onPermission(call);
        if (allowed) acted = true; else refused = true;
        // « Arrêter » ferme la demande : ce n'est pas un refus, l'IA qui reprendra pourra la refaire.
        if (allowed || !signal?.aborted) { unanswered.delete(call.toolCallId); (allowed ? granted : denied).add(call.toolCallId); }
        return allowed;
      } finally { pending--; arm(); }
    },
  });
  const abort = () => { if (sessionId) agent.notify('session/cancel', { sessionId }); stop(new P.ProviderError('cancel', 'Arrêté')); };
  signal?.addEventListener('abort', abort, { once: true });

  try {
    arm();
    await agent.call('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const session = await agent.call('session/new', { cwd: root, mcpServers: [], ...(spec.meta ? { _meta: spec.meta } : {}) });
    sessionId = session.sessionId;
    const set = await spec.configure({ call: agent.call, sessionId, config: session.configOptions });
    modes = set.modes;
    const answer = await agent.call('session/prompt', { sessionId, prompt: spec.prompt(P.transcript(messages)) });
    if (answer.stopReason === 'cancelled' && signal?.aborted) throw new P.ProviderError('cancel', 'Arrêté');
    if (answer.stopReason === 'refusal') throw new P.ProviderError('error', 'Le modèle a refusé de répondre.');
    // Codex arrête son tour dès qu'une action est refusée.
    if (refused && answer.stopReason === 'cancelled') text = `${text ? `${text}\n\n` : ''}**Action refusée :** l’agent s’est arrêté là.`;
    else if (!text) text = changed.size ? 'Fait.' : 'Aucune réponse de l’agent.';
    const u = answer.usage;
    const usage = u ? { input: (u.inputTokens || 0) + (u.cachedReadTokens || 0), output: u.outputTokens || 0 } : undefined;
    return { text, model: set.model || 'modèle par défaut', agent: true, acted, changed: [...changed], context, usage };
  } catch (e) {
    const error = toProviderError(e);
    // Après une action, pas de relais automatique : on s'arrête et on montre ce qui a changé.
    if (acted) Object.assign(error, { acted, changed: [...changed], actions: journal(), text });
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    P.kill(child);
  }
}

function executableOf(cmd) {
  const found = P.findExecutable(cmd);
  if (!found) throw new P.ProviderError('missing', `« ${cmd} » est introuvable.`);
  return found;
}

async function askClaudeAgent(options) {
  const { model, cmd, root, level, effort, media = [], extraDirs = [], onNote = () => {}, adapter, env = {} } = options;
  const effective = guard(level, root, onNote);
  const claudeOptions = { ...sessionOptions(root, level), ...(extraDirs.length ? { additionalDirectories: extraDirs } : {}) };
  const node = command();
  const executable = adapter ? undefined : executableOf(cmd);
  const [bin, args] = adapter || [node.cmd, [ADAPTER]];
  return runAgent({
    start: () => P.launch(bin, args, root, { ...node.env, ...env, ...(executable ? { CLAUDE_CODE_EXECUTABLE: executable } : {}) }),
    meta: { systemPrompt: { append: instructions(root) }, claudeCode: { options: claudeOptions } },
    async configure(session) {
      const used = await choose(session, { model, effort, onNote });
      // Après le modèle, qui peut changer les modes proposés. En « default », Claude demande aussi avant
      // de modifier et policy.js tranche ; en « auto », le filtre de Claude Code décide de ce qu'il demande.
      let mode = 'default';
      if (level === 'libre') {
        try { await session.call('session/set_mode', { sessionId: session.sessionId, modeId: 'auto' }); mode = 'auto'; }
        catch { onNote('Mode libre indisponible avec ce modèle : l’agent demandera avant d’agir.'); }
      }
      if (mode === 'default') await session.call('session/set_mode', { sessionId: session.sessionId, modeId: mode });
      // Revenir à « default » demande davantage : ce n'est pas un danger.
      return { model: used, modes: [mode, 'default'] };
    },
    prompt: (text) => [{ type: 'text', text }, ...media.map(toBlock)],
  }, { ...options, level: effective });
}

// Antigravity et Codex lisent AGENTS.md eux-mêmes ; un projet qui n'a qu'un CLAUDE.md le leur transmet ici.
function preamble(root) {
  if (fs.existsSync(path.join(root, 'AGENTS.md'))) return RULES;
  try { return `${RULES}\n\nConsignes du projet (CLAUDE.md) :\n\n${fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8').slice(0, 20000)}`; }
  catch { return RULES; }
}

// Antigravity : un dossier de réglages propre à l'extension, qui fait demander avant d'agir.
// Les réglages personnels et ceux du projet ne s'y ajoutent pas (essayé).
async function askAntigravityAgent(options) {
  const { model, cmd, root, level, effort, home, onNote = () => {}, adapter } = options;
  const effective = guard(level, root, onNote);
  const settings = path.join(home, 'antigravity-cli');
  fs.mkdirSync(settings, { recursive: true });
  fs.writeFileSync(path.join(settings, 'settings.json'), JSON.stringify({ toolPermission: 'request-review' }));
  // En agent, le niveau de réflexion du nom « …-low » devient un réglage séparé.
  const found = /^(.+)-(low|medium|high|xhigh|max)$/.exec(model || '');
  return runAgent({
    start: () => (adapter ? P.launch(adapter[0], adapter[1], root) : P.launch(cmd, ['acp', '--gemini-dir', home], root)),
    async configure(session) {
      const used = await choose(session, { model: found ? found[1] : model, effort: effort || found?.[2], onNote });
      const mode = level === 'libre' ? 'auto' : 'default';
      await session.call('session/set_mode', { sessionId: session.sessionId, modeId: mode });
      return { model: used, modes: [mode, 'default'] };
    },
    prompt: (text) => [{ type: 'text', text: `${preamble(root)}\n\n${text}` }],
  }, { ...options, level: effective });
}

// Codex : un dossier de configuration propre à l'extension. Ni règles, ni connexions personnelles ;
// le projet y est déclaré « non fiable », sinon ses fichiers .codex suffisent à supprimer les demandes.
function prepareCodexHome(home, root, source = path.join(os.homedir(), '.codex', 'auth.json')) {
  if (!fs.existsSync(source)) throw new P.ProviderError('auth', 'Codex : connecte-toi dans un terminal avec « codex login ».');
  fs.mkdirSync(home, { recursive: true });
  // Un lien, pas une copie : Codex le suit quand il renouvelle la connexion.
  const link = path.join(home, 'auth.json');
  fs.rmSync(link, { force: true });
  fs.symlinkSync(source, link);
  const dirs = new Set();
  for (const start of [path.resolve(root), fs.realpathSync(root)]) {
    for (let dir = start; !dirs.has(dir); dir = path.dirname(dir)) dirs.add(dir);
  }
  fs.writeFileSync(path.join(home, 'config.toml'), [...dirs].map((d) => `[projects.${JSON.stringify(d)}]\ntrust_level = "untrusted"\n`).join('\n'));
}

function codexProcess({ cmd, root, home, sandboxed, adapter, authSource }) {
  prepareCodexHome(home, root, authSource);
  const node = command();
  const env = { ...node.env, CODEX_HOME: home, CODEX_ACP_EXTERNAL_SANDBOX: sandboxed ? 'false' : 'true' };
  if (adapter) return () => P.launch(adapter[0], adapter[1], root, env);
  const executable = executableOf(cmd);
  return () => P.launch(node.cmd, [CODEX_ADAPTER], root, { ...env, CODEX_PATH: executable });
}

// level « chat » : tout est demandé, et l'appelant refuse.
async function askCodexAgent(options) {
  const { model, root, level, effort, system, onNote = () => {} } = options;
  const effective = level === 'chat' ? level : guard(level, root, onNote);
  // Libre : Codex agit sans demander dans son bac à sable, limité au projet. Sinon, pas de bac à sable,
  // et chaque commande est demandée.
  const sandboxed = level === 'libre';
  const mode = sandboxed ? 'agent' : 'external-sandbox';
  return runAgent({
    start: codexProcess({ ...options, sandboxed }),
    async configure(session) {
      const used = await choose(session, { model, effort, onNote });
      // Si ce mode est refusé, on s'arrête : aucun autre n'est acceptable.
      await session.call('session/set_mode', { sessionId: session.sessionId, modeId: mode });
      return { model: used, modes: [mode] };
    },
    prompt: (text) => [{ type: 'text', text: `${system || preamble(root)}\n\n${text}` }],
  }, { ...options, level: effective });
}

async function listCodexModels(options) {
  const child = codexProcess({ ...options, sandboxed: false })();
  const agent = connect(child, { onUpdate() {}, onPermission: async () => false });
  const timer = setTimeout(() => agent.fail(new Error('Codex ne répond pas.')), 30000);
  try {
    await agent.call('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const session = await agent.call('session/new', { cwd: options.root, mcpServers: [] });
    return (modelOption(session.configOptions)?.options || []).map((o) => o.value);
  } finally { clearTimeout(timer); P.kill(child); }
}

// Le quota du compte Codex, lu par son serveur d'application : aucune question n'est envoyée au modèle.
async function codexUsage({ cmd, root, home, authSource, command: fake }) {
  prepareCodexHome(home, root, authSource);
  const [exe, args] = fake || [executableOf(cmd), ['app-server']];
  const child = P.launch(exe, args, root, { ...command().env, CODEX_HOME: home });
  const server = connect(child, { onUpdate() {}, onPermission: async () => false });
  const timer = setTimeout(() => server.fail(new Error('Codex ne répond pas.')), 20000);
  try {
    await server.call('initialize', { clientInfo: { name: 'aiguilleur', title: 'Aiguilleur', version: require('../package.json').version } });
    server.notify('initialized');
    return await server.call('account/rateLimits/read');
  } finally { clearTimeout(timer); P.kill(child); }
}

// Ollama Cloud passe par le programme de Claude Code, avec des réglages à part (ni skills ni MCP personnels).
async function askOllamaAgent({ model, key, configDir, target, onNote = () => {}, onQuota, onContext, level, ...options }) {
  if (!key) throw new P.ProviderError('auth', 'Clé Ollama absente. Clique sur l’icône de clé en haut du chat.');
  // Le filtre « auto » de Claude demande un modèle Claude.
  if (level === 'libre') onNote('Pas de mode libre avec Ollama : l’agent demande avant d’agir.');
  const proxy = await startProxy({ key, target });
  try {
    fs.mkdirSync(configDir, { recursive: true });
    const env = { ANTHROPIC_BASE_URL: proxy.url, ANTHROPIC_AUTH_TOKEN: proxy.token, ANTHROPIC_API_KEY: '', CLAUDE_CONFIG_DIR: configDir,
      ...Object.fromEntries(['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL'].map((k) => [k, model])) };
    const r = await askClaudeAgent({ ...options, onNote, env, model: undefined, level: level === 'libre' ? 'equilibre' : level });
    return { ...r, model };
  } finally { proxy.close(); }
}

module.exports = { askClaudeAgent, askAntigravityAgent, askCodexAgent, askOllamaAgent, listCodexModels, codexUsage, prepareCodexHome, instructions, restrictions, sessionOptions, ADAPTER };
