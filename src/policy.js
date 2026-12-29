'use strict';
// Décide de ce que l'agent fait sans demander. En cas de doute, on demande.
const fs = require('fs');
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

// Ce que le mode libre laisse passer dans les bacs à sable : les dépôts de paquets Python et npm, et GitHub pour git.
const PACKAGES = ['pypi.org', 'files.pythonhosted.org', 'registry.npmjs.org'];
const SITES = [...PACKAGES, 'github.com'];
// Un envoi qui peut effacer l'historique distant : toujours demandé.
const FORCE_PUSH = /\bgit\b.*\bpush\b.*\s(?:-[a-zA-Z]*[fd]\b|--force|--mirror|--delete|--prune|\+|:)/s;

// Ce que « Autoriser pour cette conversation » retient : ce site, ou cette commande exacte, au même endroit et avec
// le même enclos. Rien pour le reste (fichiers, envoi forcé), qui se demande à chaque fois.
const outsideSandbox = (raw) => raw?.dangerouslyDisableSandbox === true || raw?.BypassSandbox === true;
const networkHost = (call) => (call?._meta?.claudeCode?.toolName === 'SandboxNetworkAccess' && typeof call.rawInput?.host === 'string' ? call.rawInput.host : undefined);
function grantKey(call) {
  const raw = call?.rawInput || {}, host = networkHost(call);
  if (host) return JSON.stringify(['site', host]);
  if (call?.kind !== 'execute' || !raw.command || FORCE_PUSH.test([].concat(raw.command).join(' '))) return undefined;
  return JSON.stringify(['commande', raw.command, raw.cwd || raw.Cwd || '', outsideSandbox(raw)]);
}

function hasGit(root) {
  for (let dir = path.resolve(root); ; dir = path.dirname(dir)) {
    if (present(path.join(dir, '.git'))) return true;
    if (path.dirname(dir) === dir) return false;
  }
}

module.exports = { PACKAGES, SITES, FORCE_PUSH, outsideSandbox, networkHost, grantKey, autoAllow, delegationCall, insideProject, editedPaths, hasGit, PROTECTED };
