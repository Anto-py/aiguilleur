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

function hasGit(root) {
  for (let dir = path.resolve(root); ; dir = path.dirname(dir)) {
    if (present(path.join(dir, '.git'))) return true;
    if (path.dirname(dir) === dir) return false;
  }
}

module.exports = { autoAllow, delegationCall, insideProject, editedPaths, hasGit, PROTECTED };
