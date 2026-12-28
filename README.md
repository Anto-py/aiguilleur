# Aiguilleur

Un chat dans la barre latérale droite de VSCodium (`⌥⌘B` pour l'afficher ou la masquer). Chaque question part vers Ollama Cloud, Antigravity ou Claude Code selon sa difficulté et tes quotas.

## Mise en route

1. Installe le `.vsix` : Extensions > `…` > Installer depuis un VSIX.
2. Connecte-toi une fois dans un terminal : `claude auth login`, puis `agy login`.
3. Crée une clé sur ollama.com/settings/keys, puis clique sur l'icône de clé en haut du chat.
4. Lance « Aiguilleur : Choisir les modèles Ollama » depuis la palette de commandes.

Un service non configuré est simplement sauté.

## Routage

| Tâche | Ordre d'essai par défaut |
|---|---|
| Simple | Ollama `inkling-2-small`, Antigravity (Neon, effort léger), Claude Haiku |
| Moyenne | Antigravity (Neon, effort moyen), Claude Sonnet, Ollama (gros modèle) |
| Difficile | Claude Opus, Antigravity (Neon, effort élevé), Claude Sonnet |

Chaque entrée des réglages `aiguilleur.order.*` s'écrit `ia` ou `ia:modèle`. La commande « Aiguilleur : Composer l'ordre des modèles » les compose à partir des modèles disponibles. Un interrupteur par IA (`aiguilleur.*.enabled`) ; désactiver Ollama coupe aussi le modèle de décision. Les modèles Claude d'Antigravity sont écartés. **Codex n'est pas encore branché** : ses entrées sont ignorées.

La difficulté est jugée par **Clef**, un modèle de décision sur Ollama Cloud. S'il ne répond pas en 5 secondes, ou sans clé Ollama, des règles locales (`src/router.js`) prennent le relais. Pour n'utiliser que les règles : réglage `aiguilleur.decision.mode` sur `regles`.

Un service qui a atteint sa limite est écarté jusqu'à sa remise à zéro (une heure si la date est inconnue). Sous 10 % restants, il passe en dernier. 

## Agent

Avec un dossier ouvert et approuvé, Claude Code agit sur ses fichiers. Les autres IA ne font que répondre.

| Réglage `aiguilleur.agent.level` | Sans demander | Demandé |
|---|---|---|
| Équilibré (défaut) | modifier un fichier du projet, lire, commandes de lecture (`ls`) | commandes qui agissent, écriture hors du projet ou dans `.git`, `.claude`, `.vscode`, `.husky`, `.devcontainer`, web |
| Prudent | lire, commandes de lecture | en plus, chaque modification |

- Sans git, « Équilibré » se comporte comme « Prudent ».
- Tes réglages Claude Code (règles, hooks, skills, MCP) ne sont pas chargés. Seul l'`AGENTS.md` (ou `CLAUDE.md`) à la racine du projet est transmis, sans ses imports `@`.
- Chaque question ouvre une nouvelle session : l'agent reçoit l'historique du chat et relit les fichiers.
- Interrompu après avoir agi, l'agent ne passe pas le relais : il montre ce qui a changé.

## Quotas

- **Antigravity :** lus avec `agy usage --json` (version 1.5.22 ou plus récente).
- **Claude Code :** connus après la première réponse, quand le service les transmet.
- **Ollama :** tokens comptés ici seulement. L'estimation en dollars utilise `aiguilleur.ollama.prices` (tarifs de décembre 2026) : complète-le si tu changes de modèle. L'usage fait ailleurs n'est pas vu.

## Confidentialité

- Les jetons de Claude Code et d'Antigravity ne sont jamais lus : l'extension lance les programmes officiels.
- La conversation, code joint compris, est envoyée au service choisi. Après une bascule, le suivant la reçoit aussi.
- En mode Auto, le texte de chaque question passe aussi par Ollama pour la décision, même si un autre service répond. Le code joint n'est pas envoyé pour cette étape, sauf si tu le colles dans la question.
- Claude Code n'a d'outils qu'en agent (voir « Agent »). Antigravity tourne en mode plan, avec bac à sable, dans un dossier vide.
