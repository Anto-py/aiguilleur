'use strict';
// Décide de ce que l'agent fait sans demander. En cas de doute, on demande.
const fs = require('fs');
const os = require('os');
const path = require('path');

// Écrire ici peut faire exécuter des commandes plus tard, ou élargir les autorisations.
const PROTECTED = ['.git', '.claude', '.codex', '.agents', '.gemini', '.vscode', '.husky', '.devcontainer'];

const present = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };

// Chemin réel, liens symboliques suivis, même si le fichier n'existe pas encore.
function realTarget(file) {
  let current = file;
  const rest = [];
  while (!present(current)) {
    const parent = path.dirname(current);
    if (parent === current) return null;
    rest.unshift(path.basename(current));
    current = parent;
  }
  try { return path.join(fs.realpathSync(current), ...rest); } catch { return null; } // lien cassé
}

function insideProject(root, file) {
  if (typeof file !== 'string' || !file) return false;
  const target = realTarget(path.resolve(root, file));
  if (!target) return false;
  const rel = path.relative(fs.realpathSync(root), target);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return false;
  return !rel.split(path.sep).some((part) => PROTECTED.includes(part.toLowerCase()));
}

function editedPaths(call) {
  const raw = call?.rawInput || {};
  return [...new Set([
    ...(call?.locations || []).map((l) => l.path),
    ...(call?.content || []).filter((c) => c.type === 'diff').map((c) => c.path),
    raw.file_path, raw.notebook_path,
  ].filter((p) => typeof p === 'string' && p))];
}

// Les outils « deleguer » et « attendre » d'Aiguilleur, sous les trois formes observées. « server » est le nom tiré au hasard
// pour cette question. Une commande du terminal n'y correspond jamais.
const DELEGATION = ['deleguer', 'attendre'];
function delegationCall(call, server) {
  if (!server || !call) return false;
  const raw = call.rawInput || {};
  if (raw.command || raw.CommandLine) return false;
  if (raw.server === server && DELEGATION.includes(raw.tool)) return true;
  if (raw.ServerName === server && DELEGATION.includes(raw.ToolName)) return true;
  return call.kind === 'other' && DELEGATION.some((tool) => call.title === `${server}: ${tool}`);
}

// level : « equilibre » ou « prudent ».
function autoAllow(call, { level, root }) {
  if (level !== 'equilibre' || call?.kind !== 'edit') return false;
  const paths = editedPaths(call);
  return paths.length > 0 && paths.every((p) => insideProject(root, p));
}

// Ce que le mode libre laisse passer dans les bacs à sable : les dépôts de paquets Python et npm, GitHub pour git, et les
// sites du navigateur d'essai. Ils renvoient aussi vers storage.googleapis.com, où chacun peut déposer : demandé, lui.
const PACKAGES = ['pypi.org', 'files.pythonhosted.org', 'registry.npmjs.org'];
const SITES = [...PACKAGES, 'github.com', 'cdn.playwright.dev', 'playwright.download.prss.microsoft.com'];
// Un envoi qui peut effacer l'historique distant : toujours demandé.
const FORCE_PUSH = /\bgit\b.*\bpush\b.*\s(?:-[a-zA-Z]*[fd]\b|--force|--mirror|--delete|--prune|\+|:)/s;

// Ce que « Autoriser pour cette conversation » retient : ce site, ou cette commande exacte, au même endroit et avec
// le même enclos. Rien pour le reste (fichiers, envoi forcé), qui se demande à chaque fois.
const outsideSandbox = (raw) => raw?.dangerouslyDisableSandbox === true || raw?.BypassSandbox === true;
const networkHost = (call) => (call?._meta?.claudeCode?.toolName === 'SandboxNetworkAccess' && typeof call.rawInput?.host === 'string' ? call.rawInput.host : undefined);
const webHost = (call) => { try { return call?._meta?.claudeCode?.toolName === 'WebFetch' ? new URL(call.rawInput.url).host : undefined; } catch { return undefined; } };
function grantKey(call) {
  const raw = call?.rawInput || {}, host = networkHost(call) || webHost(call);
  if (host) return JSON.stringify(['site', host]);
  if (call?.kind !== 'execute' || !raw.command || FORCE_PUSH.test([].concat(raw.command).join(' '))) return undefined;
  return JSON.stringify(['commande', raw.command, raw.cwd || raw.Cwd || '', outsideSandbox(raw)]);
}

// Des clés et des mots de passe : les lire se demande toujours.
const SECRET = /(^|\/)(\.ssh|\.aws|\.azure|\.okta|\.gnupg|\.secrets|\.kube|\.docker|gcloud|Keychains|\.netrc|\.npmrc|\.pypirc|\.vault-token|\.terraformrc|\.terraform\.d|\.env[^/]*|auth\.json|\.?credentials[^/]*|[^/]*\.(pem|key|p12))(\/|$)/i;

// « rm » sur le projet entier, le dossier personnel, .git, ou une cible qu'on ne connaît pas.
function wideRemoval(command, root) {
  const wide = new Set(['', '.', '..', '~', '*', '$PWD', '${PWD}', '$HOME', '${HOME}', os.homedir(), path.dirname(os.homedir()), path.resolve(root)]);
  return [...command.matchAll(/\b(?:rm|rmdir)\s+([^;&|\n]*)/g)].some((m) => m[1].split(/\s+/).map((w) => w.replace(/["'`)]/g, '')).filter((w) => w && !w.startsWith('-'))
    .some((w) => { const target = w.replace(/(\/\*?)+$/, ''); return wide.has(target) || /(^|\/)\.git$/.test(target) || /^\$[\w{}]+$/.test(target); }));
}

// Dans son bac à sable, Claude Code redemande pour toute commande composée (variable, boucle) et toute lecture hors du projet.
// L'enclos les contient déjà : on répond oui. files : les réglages que le programme lit ; un seul qui touche au bac à sable
// ou qui porte une règle sur les commandes ou les fichiers, et la question te revient.
function sandboxAllows(call, { root, files, rules }) {
  const raw = call?.rawInput || {}, tool = call?._meta?.claudeCode?.toolName;
  if ([...rules.ask, ...rules.deny].some((r) => !String(r).startsWith('mcp__'))) return false;
  for (const file of files) {
    try { if (JSON.parse(fs.readFileSync(file, 'utf8')).sandbox) return false; } catch (e) { if (e.code !== 'ENOENT') return false; }
  }
  if (tool === 'WebSearch') return true;
  if (tool === 'Read') {
    const target = typeof raw.file_path === 'string' && realTarget(path.resolve(root, raw.file_path));
    return !!target && !SECRET.test(target) && !SECRET.test(raw.file_path);
  }
  if (tool !== 'Bash' || typeof raw.command !== 'string' || outsideSandbox(raw)) return false;
  return !/\bpush\b/.test(raw.command) && !wideRemoval(raw.command, root);
}

// Ce que le juge du niveau « libre » a le droit de trancher, ou rien : un envoi forcé, un grand effacement, un secret,
// un fichier, un outil MCP ou une règle « à confirmer » sur les commandes te reviennent toujours.
function reviewable(call, { root, rules }) {
  const raw = call?.rawInput || {}, host = networkHost(call);
  if ([...rules.ask, ...rules.deny].some((r) => !String(r).startsWith('mcp__'))) return undefined;
  if (host) return { type: 'connect to a site', host };
  if (webHost(call)) return { type: 'read a web page', url: raw.url };
  if (call?.kind !== 'execute' || typeof raw.command !== 'string') return undefined;
  if (FORCE_PUSH.test(raw.command) || wideRemoval(raw.command, root) || raw.command.split(/[\s'"=;|&<>()]+/).some((w) => SECRET.test(w))) return undefined;
  return { type: 'command', command: raw.command, outside_sandbox: outsideSandbox(raw), folder: raw.cwd || raw.Cwd || root };
}

function hasGit(root) {
  for (let dir = path.resolve(root); ; dir = path.dirname(dir)) {
    if (present(path.join(dir, '.git'))) return true;
    if (path.dirname(dir) === dir) return false;
  }
}

module.exports = { reviewable, sandboxAllows, PACKAGES, SITES, FORCE_PUSH, outsideSandbox, networkHost, grantKey, autoAllow, delegationCall, insideProject, editedPaths, hasGit, PROTECTED };
