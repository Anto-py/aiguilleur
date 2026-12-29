'use strict';
// Dit une action en une phrase, pour qui ne lit pas le code. La phrase aide à suivre ; elle ne sert jamais à autoriser.
const { editedPaths, networkHost } = require('./policy');

const tidy = (s) => { const t = String(s).replace(/\s+/g, ' ').trim(); return t.length > 160 ? `${t.slice(0, 159)}…` : t; };
const upper = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// Ce que l'IA dit de sa commande : Claude et Ollama par « description », Antigravity par « toolSummary », Codex rien.
function said(call) {
  const raw = call?.rawInput || {}, text = raw.description || raw.toolSummary;
  return typeof text === 'string' && text.trim() ? tidy(text) : undefined;
}

// Sans phrase de l'IA : seulement des commandes qui ne font que regarder, ou les tests. Un doute sur un seul morceau
// (écriture, substitution, programme inconnu) et on dit « Lance une commande », plutôt qu'une phrase fausse.
const PLAIN = [
  [/^(cd|pwd|echo|true)\b/, ''],
  [/^(ls|tree)\b/, 'liste des fichiers'], [/^find\b(?!.*\s-(delete|exec|ok|fprint|fls))/, 'liste des fichiers'],
  [/^(cat|head|tail|nl)\b/, 'lit des fichiers'], [/^sed -n [\d,$]+p\b/, 'lit des fichiers'],
  [/^(rg|grep)\b(?!.*\s--pre\b)/, 'cherche dans des fichiers'], [/^wc\b/, 'compte des lignes'],
  [/^git (status|diff|log|show)\b(?!.*\s--(output|ext-diff))/, 'regarde l’état du projet (git)'],
  [/^(npm (run )?test|node --test)\b/, 'lance les tests'],
];
// Après « | », ces programmes ne font que trier ou raccourcir ce qui précède.
const FILTER = /^(cat|head|tail|nl|wc|rg|grep|sort|uniq|sed -n [\d,$]+p)\b(?!.*\s(-o|--output|--pre)\b)/;
function plain(command) {
  const shell = /^\S*sh -lc (['"])([\s\S]*)\1$/.exec(command);
  const text = (shell ? shell[2] : command).replace(/\s2>(&1|\s?\/dev\/null)/g, '')
    .replace(/'([^']*)'|"([^"$`]*)"/g, (_, a, b) => (/^[\d,$]+p$/.test(a ?? b) ? a ?? b : 'Q'));
  if (/[<>`$\\'"](?!p\b)/.test(text)) return undefined;
  const labels = new Set();
  for (const piece of text.split(/&&|\|\||[;&\n]|(?=\|)/).map((p) => p.trim()).filter(Boolean)) {
    const part = piece.replace(/^\|\s*/, '');
    if (part !== piece && FILTER.test(part)) continue;
    const found = PLAIN.find(([re]) => re.test(part));
    if (!found) return undefined;
    if (found[1]) labels.add(found[1]);
  }
  return labels.size ? upper([...labels].join(', ')) : undefined;
}

const VERBS = { read: 'Lit', edit: 'Modifie', delete: 'Supprime', move: 'Déplace' };
const host = (url) => { try { return new URL(url).host; } catch { return undefined; } };

// { title, command } : la phrase, et la commande exacte s'il y en a une. local : l'adresse courte d'un fichier.
function phrase(call, local = (f) => f) {
  const raw = call.rawInput || {}, title = String(call.title || '');
  if (call.kind === 'execute') {
    const command = [].concat(raw.command || []).join(' ');
    if (command) return { title: said(call) || plain(command) || 'Lance une commande', command };
    return { title: /^(terminal|bash)?$/i.test(title) ? 'Prépare une commande' : tidy(title) };
  }
  // Codex range ses listes parmi les lectures.
  const listed = call.kind === 'read' && /^List files(?: in '(.*)')?$/.exec(title);
  if (listed) return { title: tidy(listed[1] ? `Liste les fichiers de ${local(listed[1])}` : 'Liste les fichiers') };
  if (VERBS[call.kind]) {
    const files = [...new Set([...editedPaths(call), raw.Path].filter((f) => typeof f === 'string' && f))].map(local);
    const named = files.length ? files.slice(0, 3).join(', ') + (files.length > 3 ? ` et ${files.length - 3} autres` : '')
      : title.replace(/^(read|write|edit|delete|move|create|view|file)\b\s*/i, '').replace(/^(files?|image)\b\s*/i, '').replace(/^'(.*)'$/, '$1');
    const verb = call._meta?.claudeCode?.toolName === 'Write' ? 'Écrit' : VERBS[call.kind];
    return { title: tidy(`${verb} ${named || 'un fichier'}`) };
  }
  const site = networkHost(call) || host(raw.url);
  if (site) return { title: `Se connecte à ${site}` };
  if (typeof raw.query === 'string' && call.kind === 'fetch') return { title: tidy(`Cherche sur le web « ${raw.query} »`) };
  if (call.kind === 'search') return { title: typeof raw.pattern === 'string' ? tidy(`Cherche « ${raw.pattern} »`) : 'Cherche dans les fichiers' };
  return { title: tidy(title) || 'Utilise un outil' };
}

module.exports = { phrase, said };
