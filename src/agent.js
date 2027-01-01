'use strict';
// Les IA en agent : chacune lit le projet et agit, sous le contrôle de policy.js.
// Un tronc commun (runAgent), puis ce qui est propre à chaque service.
const fs = require('fs');
const { pathToFileURL } = require('url');
const os = require('os');
const path = require('path');
const { connect } = require('./acp');
const { autoAllow, sandboxAllows, delegationCall, hasGit, SITES, PACKAGES } = require('./policy');
const { limitFamily } = require('./quota');
const P = require('./providers');
const { instruction } = require('./delegation');
const { startProxy } = require('./proxy');
const { phrase } = require('./phrase');

const ADAPTER = path.join(__dirname, '..', 'node_modules', '@agentclientprotocol', 'claude-agent-acp', 'dist', 'index.js');
const CODEX_ADAPTER = path.join(__dirname, '..', 'node_modules', '@agentclientprotocol', 'codex-acp', 'dist', 'index.js');
const RULES = 'Réponds dans la langue de la question. Le résumé qui accompagne chaque commande (« description » ou « toolSummary ») est lu par une personne qui ne connaît pas le code : une phrase courte, dans sa langue, qui dit le but, et ce qui est effacé, remplacé ou envoyé s’il y a lieu. Si une action est refusée, ne la contourne pas par un autre moyen : dis-le et propose la suite.';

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
// Avec bac à sable (Ollama en libre, dont le filtre serait le modèle Ollama lui-même), « auto » reste coupé.
// Dans ce bac à sable : ports locaux (tests, serveurs d'essai), paquets et GitHub sans demande. Un envoi forcé reste demandé.
const ASK_FORCE = ['--force', '-f', '--mirror', '--delete', '-d', '--prune', '+', ':'].map((flag) => `Bash(git *push* ${flag}*)`);
const sandboxOf = (cacheDir) => ({ enabled: true, autoAllowBashIfSandboxed: true, failIfUnavailable: true, // sans enclos, l'agent ne démarre pas
  network: { allowLocalBinding: true, allowedDomains: SITES },
  ...(cacheDir ? { filesystem: { allowWrite: [cacheDir] } } : {}) });

// Le cache habituel de uv et de npm est hors du projet, donc fermé à l'agent : il en reçoit un à lui, pour ne pas
// toucher à celui dont se servent tes autres projets.
function cacheEnv(cacheDir) {
  if (!cacheDir) return {};
  fs.mkdirSync(cacheDir, { recursive: true });
  return { UV_CACHE_DIR: path.join(cacheDir, 'uv'), PIP_CACHE_DIR: path.join(cacheDir, 'pip'), npm_config_cache: path.join(cacheDir, 'npm') };
}

// Dans l'enclos, Playwright ne peut pas écrire dans son dossier habituel : il réessaierait dix minutes sans rien dire.
const browserEnv = (cacheDir) => (cacheDir ? { PLAYWRIGHT_BROWSERS_PATH: path.join(cacheDir, 'playwright') } : {});
// Chromium déclare un service système que l'enclos de macOS refuse, sauf s'il tient dans un seul processus (essayé).
const CAPTURE = process.platform !== 'darwin' ? '' : `

Tu travailles dans un bac à sable. Pour voir ou capturer une page, utilise Playwright (« uv run --with playwright … » ou « npx playwright … ») et son Chromium : « playwright install chromium-headless-shell » s'il manque, puis chromium.launch avec l'argument « --single-process », sans lequel il ne démarre pas ici. Le Chrome installé sur la machine, Firefox et WebKit n'y démarrent pas.`;

function sessionOptions(root, level, sandboxed = false, cacheDir) {
  const rules = restrictions(root);
  return {
    settingSources: ['user', 'project', 'local'],
    strictMcpConfig: false,
    allowDangerouslySkipPermissions: false,
    ...(sandboxed ? { sandbox: sandboxOf(cacheDir) } : {}),
    managedSettings: {
      allowManagedPermissionRulesOnly: true,
      permissions: { ...rules, ...(sandboxed ? { ask: [...rules.ask, ...ASK_FORCE] } : {}), disableBypassPermissionsMode: 'disable', ...(level === 'libre' && !sandboxed ? {} : { disableAutoMode: 'disable' }) },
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
// Une session reprise a déjà reçu les pièces des anciens messages.
const enclosures = ({ media = [], resume }, resumed) => (resumed ? resume.media || [] : media).map(toBlock);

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

// La commande qui tourne, d'après le dernier appel reçu : « since » n'est là que tant qu'elle n'est pas finie.
const runningCommand = (current, { id, title, command, since }) => (since ? { id, title, command, since } : current?.id === id ? undefined : current);

const WRITES = ['edit', 'delete', 'move', 'execute'];

// Codex écrit souvent par une commande. Les fichiers qu'elle nomme et qui ont changé depuis son début :
// un script qui en modifie d'autres sans les nommer échappe à ce relevé.
function writtenBy(command, dir, since) {
  const words = new Set([].concat(command || []).join(' ').slice(0, 20000).split(/[\s'"`=;|&<>()]+/).map((w) => w.replace(/\\+$/, '')).filter((w) => w && w.length < 500));
  return [...words].map((w) => path.resolve(dir, w)).filter((file) => {
    try { const stat = fs.statSync(file); return stat.isFile() && stat.mtimeMs >= since; } catch { return false; }
  });
}

// Les sous-agents internes de chaque programme, reconnus dans leurs appels d'outils (formes relevées
// en réel). Claude et Ollama disent ce qu'ils font, Antigravity seulement qu'ils sont lancés.
function nativeSubagent(call) {
  const raw = call.rawInput || {};
  const tool = call._meta?.claudeCode?.toolName;
  if (tool === 'Agent' || tool === 'Task') {
    const over = call.status === 'completed' || call.status === 'failed';
    const text = (call.content || []).map((c) => c.content?.text).filter(Boolean).join('\n');
    // Lancé en arrière-plan, demandé ou non : l'appel se termine aussitôt, sans que le travail soit fini.
    const background = !!raw.run_in_background || text.startsWith('Async agent launched');
    return { background, id: call.toolCallId, objectif: raw.description || 'Sous-agent', mission: raw.prompt, role: raw.subagent_type,
      state: call.status === 'failed' ? 'failed' : !over ? 'running' : background ? 'launched' : 'done',
      result: over && !background ? text.slice(0, 4000) : undefined };
  }
  if (/^Run (invoke|start)_subagent$/.test(call.title || '')) {
    return { id: call.toolCallId, objectif: raw.Role || 'Sous-agent', mission: raw.Prompt, role: raw.TypeName, state: call.status === 'failed' ? 'failed' : 'launched' };
  }
  const codex = call.kind === 'other' && /^(Start|Complete) subagent (.+)$/.exec(call.title || '');
  return codex ? { id: `codex:${codex[2]}`, objectif: codex[2].replace(/_/g, ' '), state: codex[1] === 'Complete' ? 'done' : 'running' } : undefined;
}

// Une session ACP, une question. spec : start() lance le programme, meta accompagne la session,
// configure() règle modèle et mode et renvoie { model, modes } (les modes tolérés ensuite).
// resume : { id, messages, delegated }, la session à rouvrir et les messages qu'elle n'a pas vus.
async function runAgent(spec, { messages, resume, root, level, delegation, hold, signal, timeoutMs, onText, onTool = () => {}, onPermission, onQuota = () => {}, onContext = () => {}, onChange = () => {}, onSession = () => {}, onSubagent }) {
  if (signal?.aborted) throw new P.ProviderError('cancel', 'Arrêté');
  const child = spec.start();
  let text = '', gap = false, sessionId, resumed = false, prompted = false, lost = false, acted = false, refused = false, pending = 0, timer, context, modes;
  const calls = new Map(), began = new Map(), launched = new Map(), working = new Set(), changed = new Set(), natives = new Map();
  // Met à jour les cartes et dit si l'appel y figure, pour ne pas le répéter dans la liste des actions.
  const track = (call, tool) => {
    if (!onSubagent) return false;
    const parent = natives.get(call._meta?.claudeCode?.parentToolUseId);
    if (parent) {
      parent.action = tool.title;
      parent.command = runningCommand(parent.command, tool);
      if (parent.background) parent.state = 'running';
      onSubagent({ ...parent });
      return true;
    }
    const found = nativeSubagent(call);
    if (!found) return false;
    const card = { ...natives.get(found.id), ...found };
    if (card.state !== 'running') card.action = card.command = undefined;
    natives.set(found.id, card);
    onSubagent({ ...card });
    return true;
  };
  const granted = new Set(), denied = new Set(), unanswered = new Set();
  // Ce que l'agent a tenté, pour le transmettre à l'IA qui reprendrait après une interruption.
  const delegating = (c) => delegationCall(c, delegation?.name);
  // Les appels à « deleguer » ont leur carte : ni ligne d'action, ni trace de modification ici.
  const carded = (c) => !!delegation && !c.rawInput?.command && JSON.stringify([c.title, c.rawInput]).includes(delegation.name);
  const tried = () => [...calls].filter(([id, c]) => !carded(c) && (WRITES.includes(c.kind) || granted.has(id) || denied.has(id) || unanswered.has(id)))
    .slice(-40).map(([id, c]) => {
      const fate = unanswered.has(id) ? 'pas exécuté, arrêt avant la réponse à la demande' : denied.has(id) ? 'refusé' : c.status === 'completed' ? 'fait' : c.status === 'failed' ? 'échoué' : 'résultat inconnu';
      return { call: c, fate };
    });
  const journal = () => tried().map(({ call: c, fate }) => `${String(c.rawInput?.command || c.title || c.kind || 'action').replace(/\s+/g, ' ').slice(0, 200)} : ${fate}`);
  // Le même relevé, pour toi : des phrases.
  const steps = () => tried().map(({ call: c, fate }) => { const p = phrase(c, local); return { id: c.toolCallId, kind: c.kind, title: p.title, command: p.command?.slice(0, 2000), fate }; });
  // Une adresse courte dans le projet, complète en dehors.
  const local = (file) => { const rel = path.relative(root, path.resolve(root, file)); return rel && !rel.startsWith('..') ? rel : file; };
  // Où l'agent a regardé : l'IA suivante saura quoi rouvrir.
  const read = () => [...new Set([...calls.values()].filter((c) => c.kind === 'read' && c.status === 'completed' && !carded(c)).flatMap((c) => {
    const files = (c.locations || []).map((l) => l.path).concat(c.rawInput?.file_path || []).filter(Boolean);
    return files.length ? files.map(local) : [String(c.title || '').slice(0, 200)];
  }).filter(Boolean))].slice(-40);
  // Montre l'appel. Une commande porte l'heure de son départ : on peut dire depuis quand elle tourne.
  const show = (id) => {
    const call = calls.get(id), runs = call.kind === 'execute' && !['completed', 'failed'].includes(call.status);
    if (runs && !launched.has(id)) launched.set(id, Date.now());
    const tool = { id, kind: call.kind, ...phrase(call, local), status: call.status, ...(runs ? { since: launched.get(id) } : {}) };
    onTool({ ...tool, ...(track(call, tool) || carded(call) ? { hidden: true } : {}) });
    if (runs && call.rawInput?.command) working.add(id); else working.delete(id);
    arm();
  };
  let agent;
  const stop = (error) => { agent.fail(error); P.kill(child); };
  // Le délai ne court ni pendant qu'on attend ta réponse, ni pendant une commande : elle peut travailler sans rien dire.
  const arm = () => { clearTimeout(timer); if (!pending && !working.size) timer = setTimeout(() => stop(new P.ProviderError('error', 'Aucune réponse dans le délai prévu.')), timeoutMs); };

  // Antigravity nomme la commande « CommandLine ».
  const normalize = (call) => (call.rawInput?.CommandLine && !call.rawInput.command ? { ...call, rawInput: { ...call.rawInput, command: call.rawInput.CommandLine } } : call);
  const record = (update) => {
    const call = normalize({ ...calls.get(update.toolCallId), ...Object.fromEntries(Object.entries(update).filter(([, v]) => v !== undefined && v !== null)) });
    calls.set(update.toolCallId, call);
    if (!began.has(update.toolCallId)) began.set(update.toolCallId, Date.now());
    if (call.status !== 'completed' || delegating(call)) return;
    if (WRITES.includes(call.kind)) acted = true;
    if (['edit', 'delete', 'move'].includes(call.kind)) {
      for (const l of [...(call.locations || []), ...(call.content || []).filter((c) => c.type === 'diff')]) {
        if (l.path) changed.add(local(l.path));
      }
      onChange([...changed]);
    }
    // Une seconde de marge : la commande peut être annoncée juste après son départ.
    if (call.kind === 'execute') {
      const written = writtenBy(call.rawInput?.command, call.rawInput?.cwd || root, began.get(update.toolCallId) - 1000);
      for (const file of written) changed.add(local(file));
      onChange(written);
    }
  };

  agent = connect(child, {
    onActivity: arm,
    onUpdate(u) {
      if (u._meta?.['_claude/rateLimit']) onQuota(u._meta['_claude/rateLimit']);
      // À la réouverture, l'agent peut redire l'ancienne conversation.
      if (!prompted) return;
      if (u.sessionUpdate === 'usage_update' && u.used) { context = { used: u.used, size: u.size }; onContext(context); }
      if (u.sessionUpdate === 'agent_message_chunk' && u.content?.text) {
        const piece = (gap && text ? '\n\n' : '') + u.content.text;
        gap = false; text += piece; onText(piece);
        // L'agent parle : il n'attend plus de commande, même si la fin de l'une d'elles n'a pas été annoncée.
        if (working.size) { working.clear(); arm(); }
      } else if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
        gap = true;
        record(u);
        show(u.toolCallId);
      } else if (u.sessionUpdate === 'current_mode_update' && modes && !modes.includes(u.currentModeId)) {
        stop(new P.ProviderError('error', `L’agent a changé de mode (${u.currentModeId}) : arrêt par prudence.`));
      }
    },
    async onPermission(request) {
      const call = normalize({ ...calls.get(request.toolCallId), ...request });
      // Une demande peut arriver avant que l'appel ait été annoncé.
      calls.set(call.toolCallId, { ...call, status: calls.get(call.toolCallId)?.status });
      // Déléguer ne demande rien ; ce que fera le sous-agent reste soumis à accord.
      if (delegating(call) || spec.allows?.(call)) return true;
      if (autoAllow(call, { level, root })) { acted = true; granted.add(call.toolCallId); return true; }
      pending++; clearTimeout(timer);
      unanswered.add(call.toolCallId);
      try {
        const allowed = await onPermission(call);
        if (allowed) acted = true; else refused = true;
        // « Arrêter » ferme la demande : ce n'est pas un refus, l'IA qui reprendra pourra la refaire.
        if (allowed || !signal?.aborted) { unanswered.delete(call.toolCallId); (allowed ? granted : denied).add(call.toolCallId); }
        // La commande ne part qu'ici : ton temps de réponse ne compte pas dans sa durée.
        if (allowed && launched.has(call.toolCallId)) { launched.set(call.toolCallId, Date.now()); show(call.toolCallId); }
        return allowed;
      } finally { pending--; arm(); }
    },
  });
  const abort = () => { if (sessionId) agent.notify('session/cancel', { sessionId }); stop(new P.ProviderError('cancel', 'Arrêté')); };
  signal?.addEventListener('abort', abort, { once: true });

  // Le délai ne court pas non plus pendant qu'un sous-agent travaille.
  hold?.({ pause: () => { pending++; clearTimeout(timer); }, resume: () => { pending--; arm(); } });

  try {
    arm();
    await agent.call('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const base = { cwd: root, mcpServers: delegation?.mcpServers || [], ...(spec.meta ? { _meta: spec.meta } : {}) };
    let session;
    if (resume) {
      lost = true;
      try { session = await agent.call('session/resume', { sessionId: resume.id, ...base }); resumed = true; lost = false; }
      catch { /* effacée, ou refusée : une session neuve reçoit l'historique */ }
    }
    if (!session) session = await agent.call('session/new', base);
    sessionId = resumed ? resume.id : session.sessionId;
    if (!resumed) onSession(sessionId);
    const set = await spec.configure({ call: agent.call, sessionId, config: session.configOptions });
    modes = set.modes;
    prompted = true;
    const answer = await agent.call('session/prompt', { sessionId, prompt: spec.prompt(resumed ? P.transcript(resume.messages, P.MISSED) : P.transcript(messages), resumed) });
    if (answer.stopReason === 'cancelled' && signal?.aborted) throw new P.ProviderError('cancel', 'Arrêté');
    if (answer.stopReason === 'refusal') throw new P.ProviderError('error', 'Le modèle a refusé de répondre.');
    // Codex arrête son tour dès qu'une action est refusée.
    const halted = refused && answer.stopReason === 'cancelled';
    if (halted) text = `${text ? `${text}\n\n` : ''}**Action refusée :** l’agent s’est arrêté là.`;
    const empty = !text && !changed.size;
    if (!text) text = changed.size ? 'Fait.' : 'Aucune réponse de l’agent.';
    const u = answer.usage;
    const usage = u ? { input: (u.inputTokens || 0) + (u.cachedReadTokens || 0), output: u.outputTokens || 0 } : undefined;
    return { text, model: set.model || 'modèle par défaut', agent: true, acted, changed: [...changed], context, usage, session: sessionId, resumed, report: { actions: journal(), read: read() }, ...(empty ? { empty } : {}), ...(halted ? { halted } : {}) };
  } catch (e) {
    const error = toProviderError(e);
    // La session a reçu une question restée sans réponse, ou ne se rouvre plus : ne pas la reprendre.
    if (prompted || lost) error.spoiled = true;
    // Après une action, pas de relais automatique : on s'arrête et on montre ce qui a changé.
    if (acted) Object.assign(error, { acted, changed: [...changed], actions: journal(), steps: steps(), read: read(), text });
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
  const { model, cmd, root, level, effort, extraDirs = [], onNote = () => {}, adapter, env = {}, sandboxed = false } = options;
  const effective = guard(level, root, onNote);
  const claudeOptions = { ...sessionOptions(root, level, sandboxed, options.cacheDir), ...(extraDirs.length ? { additionalDirectories: extraDirs } : {}) };
  const node = command();
  const executable = adapter ? undefined : executableOf(cmd);
  const [bin, args] = adapter || [node.cmd, [ADAPTER]];
  let enclosed = false; // vrai une fois le mode du bac à sable accepté
  const files = [path.join(env.CLAUDE_CONFIG_DIR || '', 'settings.json'), ...['settings.json', 'settings.local.json'].map((f) => path.join(root, '.claude', f))];
  return runAgent({
    allows: (call) => enclosed && sandboxAllows(call, { root, files, rules: restrictions(root) }),
    start: () => P.launch(bin, args, root, { ...node.env, ...env, ...(executable ? { CLAUDE_CODE_EXECUTABLE: executable } : {}) }),
    meta: { systemPrompt: { append: `${instructions(root)}${sandboxed ? CAPTURE : ''}${guidance(options.delegation)}` }, claudeCode: { options: claudeOptions } },
    async configure(session) {
      const used = await choose(session, { model, effort, onNote });
      // Après le modèle, qui peut changer les modes proposés. En « default », Claude demande aussi avant
      // de modifier et policy.js tranche ; en « auto », le filtre de Claude Code décide de ce qu'il demande.
      // Avec bac à sable, « acceptEdits » laisse modifier dans le projet et le bac à sable filtre les commandes.
      let mode = 'default';
      if (level === 'libre') {
        const wanted = sandboxed ? 'acceptEdits' : 'auto';
        try { await session.call('session/set_mode', { sessionId: session.sessionId, modeId: wanted }); mode = wanted; enclosed = sandboxed; }
        catch {
          onNote(sandboxed ? 'Bac à sable indisponible : l’agent demandera avant d’agir.' : 'Mode libre indisponible avec ce modèle : l’agent demandera avant d’agir.');
        }
      }
      if (mode === 'default') await session.call('session/set_mode', { sessionId: session.sessionId, modeId: mode });
      // Revenir à « default » demande davantage : ce n'est pas un danger.
      return { model: used, modes: [mode, 'default'] };
    },
    prompt: (text, resumed) => [{ type: 'text', text }, ...enclosures(options, resumed)],
  }, { ...options, level: effective });
}

// Antigravity et Codex lisent AGENTS.md eux-mêmes ; un projet qui n'a qu'un CLAUDE.md le leur transmet ici.
const guidance = (delegation) => (delegation ? `\n\n${instruction(delegation.name)}` : '');

// Ce qu'une session reprise a déjà reçu ne se répète pas.
const opening = (rules, { delegation, resume }, text, resumed) => [resumed ? '' : rules(),
  resumed && resume.delegated ? '' : guidance(delegation).trim(), text].filter(Boolean).join('\n\n');

function preamble(root) {
  if (fs.existsSync(path.join(root, 'AGENTS.md'))) return RULES;
  try { return `${RULES}\n\nConsignes du projet (CLAUDE.md) :\n\n${fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8').slice(0, 20000)}`; }
  catch { return RULES; }
}

// Les règles d'Antigravity en libre. Son bac à sable bloque le réseau et l'écriture dans .git : git en sort donc toujours.
// Aucun caractère d'enchaînement dans la règle : « git pull && autre chose » n'en profite pas.
const AGY_RULES = (cacheDir) => ({
  allow: ['command(regex:git( -C [^ ;&|]+)? (pull|fetch|add|commit|push)( [^;&|`$<>\\n]*)?)', ...PACKAGES.map((site) => `read_url(${site})`), ...(cacheDir ? [`write_file(${cacheDir})`] : [])],
  ask: ['command(regex:git .*push.* (-[a-zA-Z]*[fd]|--force|--mirror|--delete|--prune|[+:]).*)'],
});

// Antigravity : un dossier de réglages propre à l'extension, qui fait demander avant d'agir.
// Les réglages personnels et ceux du projet ne s'y ajoutent pas (essayé).
async function askAntigravityAgent(options) {
  const { model, cmd, root, level, effort, home, cacheDir, onNote = () => {}, adapter } = options;
  const effective = guard(level, root, onNote);
  const free = level === 'libre', env = free ? cacheEnv(cacheDir) : {};
  const settings = path.join(home, 'antigravity-cli');
  fs.mkdirSync(settings, { recursive: true });
  fs.writeFileSync(path.join(settings, 'settings.json'), JSON.stringify({ toolPermission: 'request-review', ...(free ? { permissions: AGY_RULES(cacheDir) } : {}) }));
  // En agent, le niveau de réflexion du nom « …-low » devient un réglage séparé.
  const found = /^(.+)-(low|medium|high|xhigh|max)$/.exec(model || '');
  return runAgent({
    start: () => (adapter ? P.launch(adapter[0], adapter[1], root, env) : P.launch(cmd, ['acp', '--gemini-dir', home], root, env)),
    async configure(session) {
      const used = await choose(session, { model: found ? found[1] : model, effort: effort || found?.[2], onNote });
      const mode = free ? 'auto' : 'default';
      await session.call('session/set_mode', { sessionId: session.sessionId, modeId: mode });
      return { model: used, modes: [mode, 'default'] };
    },
    prompt: (text, resumed) => [{ type: 'text', text: opening(() => preamble(root), options, text, resumed) }, ...enclosures(options, resumed)],
  }, { ...options, level: effective });
}

// La fenêtre de contexte d'un modèle d'Antigravity, que son mode chat ne dit pas. En agent, il l'annonce
// au choix du modèle : aucune question n'est envoyée. Sans réponse, la taille reste inconnue.
const windows = new Map();
async function antigravityContextSize({ cmd, cwd, home, model, adapter, timeoutMs = 15000 }) {
  const wanted = (model || '').replace(/-(low|medium|high|xhigh|max)$/, '');
  if (windows.has(wanted)) return windows.get(wanted);
  let child, timer, size, announced;
  try {
    fs.mkdirSync(home, { recursive: true });
    child = adapter ? P.launch(adapter[0], adapter[1], cwd) : P.launch(cmd, ['acp', '--gemini-dir', home], cwd);
    const agent = connect(child, { onPermission: async () => false,
      onUpdate(u) { if (u.sessionUpdate === 'usage_update' && u.size) { size = u.size; announced?.(); } } });
    timer = setTimeout(() => agent.fail(new Error('pas de réponse')), timeoutMs);
    await agent.call('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const session = await agent.call('session/new', { cwd, mcpServers: [] });
    if (wanted) {
      size = undefined; // celle du modèle par défaut
      await choose({ call: agent.call, sessionId: session.sessionId, config: session.configOptions }, { model: wanted });
    }
    // L'annonce peut suivre la réponse de peu.
    if (!size) await new Promise((resolve) => { announced = resolve; setTimeout(resolve, 2000); });
    if (size) windows.set(wanted, size);
  } catch { /* taille inconnue */ } finally { clearTimeout(timer); if (child) P.kill(child); }
  return size;
}

// Codex : un dossier de configuration propre à l'extension. Ni règles, ni connexions personnelles ;
// le projet y est déclaré « non fiable », sinon ses fichiers .codex suffisent à supprimer les demandes.
function prepareCodexHome(home, root, source = path.join(os.homedir(), '.codex', 'auth.json')) {
  if (!fs.existsSync(source)) throw new P.ProviderError('auth', 'Codex : connecte-toi dans un terminal avec « codex login ».');
  fs.mkdirSync(home, { recursive: true });
  // Plusieurs Codex partagent ce dossier : rien n'est réécrit sans raison.
  // Un lien, pas une copie : Codex le suit quand il renouvelle la connexion.
  const link = path.join(home, 'auth.json');
  let target;
  try { target = fs.readlinkSync(link); } catch { /* absent, ou une copie */ }
  if (target !== source) { fs.rmSync(link, { force: true }); fs.symlinkSync(source, link); }
  const config = path.join(home, 'config.toml');
  let before = '';
  try { before = fs.readFileSync(config, 'utf8'); } catch { /* premier lancement */ }
  // Les projets déjà déclarés le restent : une autre fenêtre peut y travailler. Rien d'autre n'est gardé.
  const dirs = new Set([...before.matchAll(/^\[projects\.("(?:[^"\\]|\\.)*")\]$/gm)].flatMap((m) => { try { return [JSON.parse(m[1])]; } catch { return []; } }));
  for (const start of [path.resolve(root), fs.realpathSync(root)]) {
    for (let dir = start, last; dir !== last; last = dir, dir = path.dirname(dir)) dirs.add(dir);
  }
  const wanted = [...dirs].map((d) => `[projects.${JSON.stringify(d)}]\ntrust_level = "untrusted"\n`).join('\n');
  if (wanted === before) return;
  fs.writeFileSync(`${config}.${process.pid}.tmp`, wanted);
  fs.renameSync(`${config}.${process.pid}.tmp`, config);
}

function codexProcess({ cmd, root, home, sandboxed, adapter, authSource, delegation }) {
  prepareCodexHome(home, root, authSource);
  const node = command();
  const env = { ...node.env, CODEX_HOME: home, CODEX_ACP_EXTERNAL_SANDBOX: sandboxed ? 'false' : 'true' };
  // Ses propres sous-agents, invisibles ici, sont coupés quand il a l'outil « deleguer ».
  if (delegation) env.CODEX_CONFIG = JSON.stringify({ features: { multi_agent: false, multi_agent_v2: false }, mcp_servers: { [delegation.name]: { tool_timeout_sec: 3600 } } });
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
    prompt: (text, resumed) => [{ type: 'text', text: opening(() => system || preamble(root), options, text, resumed) }, ...enclosures(options, resumed)],
  }, { ...options, level: effective });
}

// Les niveaux de réflexion d'un modèle ne sont annoncés qu'une fois celui-ci choisi. Aucune question n'est envoyée.
async function listCodexModels(options) {
  const child = codexProcess({ ...options, sandboxed: false })();
  const agent = connect(child, { onUpdate() {}, onPermission: async () => false });
  const timer = setTimeout(() => agent.fail(new Error('Codex ne répond pas.')), 30000);
  try {
    await agent.call('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const session = await agent.call('session/new', { cwd: options.root, mcpServers: [] });
    const option = modelOption(session.configOptions);
    const models = [];
    for (const { value } of option?.options || []) {
      let efforts;
      try {
        const changed = await agent.call('session/set_config_option', { sessionId: session.sessionId, configId: option.id, value });
        if (changed.configOptions) efforts = effortOption(changed.configOptions)?.options.map((o) => o.value) || [];
      } catch { /* niveaux inconnus : tous seront proposés */ }
      models.push({ id: value, efforts, current: value === option.currentValue });
    }
    return models;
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

// Efface pour de bon des sessions chez Claude ou Codex, sans question au modèle. Celles d'Antigravity et
// d'Ollama sont dans le dossier de leur conversation. Renvoie celles qui n'ont pas pu l'être.
async function eraseSessions({ provider, ids, cmd, root, home, authSource, launch }) {
  // « session/delete » de l'adaptateur Codex ne fait qu'archiver (essayé) : son serveur, lui, supprime.
  const codex = provider === 'codex';
  if (codex && !launch) prepareCodexHome(home, root, authSource);
  const node = command();
  const child = launch ? launch() : codex ? P.launch(executableOf(cmd), ['app-server'], root, { ...node.env, CODEX_HOME: home })
    : P.launch(node.cmd, [ADAPTER], root, { ...node.env, CLAUDE_CODE_EXECUTABLE: executableOf(cmd) });
  const agent = connect(child, { onUpdate() {}, onPermission: async () => false });
  const timer = setTimeout(() => agent.fail(new Error('pas de réponse')), 30000);
  const left = [];
  try {
    if (codex) {
      await agent.call('initialize', { clientInfo: { name: 'aiguilleur', title: 'Aiguilleur', version: require('../package.json').version } });
      agent.notify('initialized');
    } else await agent.call('initialize', { protocolVersion: 1, clientCapabilities: {} });
    for (const id of ids) {
      try { await (codex ? agent.call('thread/delete', { threadId: id }) : agent.call('session/delete', { sessionId: id })); }
      catch (e) { if (!/not found|no rollout/i.test(e.message)) left.push(id); }
    }
    return left;
  } finally { clearTimeout(timer); P.kill(child); }
}

// Ollama Cloud passe par le programme de Claude Code, avec des réglages à part (ni skills ni MCP personnels).
async function askOllamaAgent({ model, key, configDir, cacheDir, target, onNote = () => {}, onQuota, onContext, level, ...options }) {
  if (!key) throw new P.ProviderError('auth', 'Clé Ollama absente. Clique sur l’icône de clé en haut du chat.');
  // En libre, pas de filtre « auto » (qui tournerait sur le modèle Ollama) : le bac à sable de Claude
  // Code, limité au projet, garde l'agent. Les sites hors de SITES restent soumis à autorisation.
  if (level === 'libre') onNote('Mode libre avec Ollama : l’agent agit dans un bac à sable limité au projet ; les sites inconnus restent demandés.');
  const proxy = await startProxy({ key, target });
  try {
    fs.mkdirSync(configDir, { recursive: true });
    const env = { ANTHROPIC_BASE_URL: proxy.url, ANTHROPIC_AUTH_TOKEN: proxy.token, ANTHROPIC_API_KEY: '', CLAUDE_CONFIG_DIR: configDir, ...(level === 'libre' ? { ...cacheEnv(cacheDir), ...browserEnv(cacheDir) } : {}),
      ...Object.fromEntries(['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL'].map((k) => [k, model])) };
    const r = await askClaudeAgent({ ...options, onNote, env, cacheDir, model: undefined, level, sandboxed: level === 'libre' });
    return { ...r, model };
  } finally { proxy.close(); }
}

module.exports = { runningCommand, writtenBy, eraseSessions, antigravityContextSize, askClaudeAgent, askAntigravityAgent, askCodexAgent, askOllamaAgent, listCodexModels, codexUsage, prepareCodexHome, command, instructions, restrictions, sessionOptions, ADAPTER };
