# Aiguilleur

Un chat dans la barre latérale droite de VSCodium (`⌥⌘B` pour l'afficher ou la masquer). Chaque question part vers Ollama Cloud, Antigravity, Codex ou Claude Code selon sa difficulté et tes quotas.

## Mise en route

1. Installe le `.vsix` : Extensions > `…` > Installer depuis un VSIX.
2. Connecte-toi une fois dans un terminal : `claude auth login`, `agy login`, `codex login`.
3. Crée une clé sur ollama.com/settings/keys, puis clique sur l'icône de clé en haut du chat.
4. Lance « Aiguilleur : Choisir les modèles Ollama » depuis la palette de commandes.

Un service non configuré est simplement sauté.

## Routage

| Tâche | Ordre d'essai par défaut |
|---|---|
| Simple | Ollama `inkling-2-small`, Antigravity (Neon, effort léger), Codex, Claude Haiku |
| Moyenne | Antigravity (Neon, effort moyen), Codex, Ollama (gros modèle), Claude Sonnet |
| Difficile | Claude Opus, Codex, Antigravity (Neon, effort élevé), Claude Sonnet |

Chaque entrée des réglages `aiguilleur.order.*` s'écrit `ia` ou `ia:modèle`. La commande « Aiguilleur : Composer l'ordre des modèles » les compose à partir des modèles disponibles. Un interrupteur par IA (`aiguilleur.*.enabled`) ; désactiver Ollama coupe aussi le modèle de décision. Les modèles Claude d'Antigravity sont écartés.

| Niveau | Demandes |
|---|---|
| Simple | question de fait ou de définition ; traduire, reformuler ; déplacer, renommer, créer des dossiers |
| Moyenne | tenir des fichiers à jour ; coder sans toucher aux données ; expliquer ou comparer |
| Difficile | concevoir un projet ; toucher aux données ; panne inexpliquée ; sécurité, connexion, paiement, déploiement |

Les règles locales ne voient que des mots : sans Clef, une demande qu'elles ne reconnaissent pas est classée moyenne, même si elle est difficile. « Relancer avec plus fort » monte d'un niveau.

La difficulté est jugée par **Clef**, un modèle de décision sur Ollama Cloud. S'il ne répond pas en 5 secondes, ou sans clé Ollama, des règles locales (`src/router.js`) prennent le relais. Le modèle se choisit dans le réglage `aiguilleur.decision.model` (`clef-2` par défaut, ou `clef`). Pour n'utiliser que les règles : réglage `aiguilleur.decision.mode` sur `regles`.

Un service qui a atteint sa limite est écarté jusqu'à sa remise à zéro (une heure si la date est inconnue). Sous 10 % restants, il passe en dernier. 

## Agent

Avec un dossier ouvert et approuvé, l'IA choisie agit sur ses fichiers.

| IA | Comment | « Libre » | Ce qu'elle charge de toi |
|---|---|---|---|
| Claude Code | adaptateur ACP | mode « auto » | `CLAUDE.md`, skills, hooks, MCP |
| Antigravity | `agy acp`, réglages isolés | mode « auto » | `AGENTS.md` du projet |
| Codex | adaptateur ACP, configuration isolée | bac à sable limité au projet | `AGENTS.md` du projet |
| Ollama Cloud | programme de Claude Code, configuration à part | pas de mode libre | `CLAUDE.md` et réglages du projet |

| Réglage `aiguilleur.agent.level` | Sans demander | Demandé |
|---|---|---|
| Équilibré (défaut) | modifier un fichier du projet, lire, commandes de lecture (`ls`) | commandes qui agissent, écriture hors du projet ou dans `.git`, `.claude`, `.vscode`, `.husky`, `.devcontainer`, web |
| Prudent | lire, commandes de lecture | en plus, chaque modification |

- **Libre (filtré)** : l'agent agit seul, avec le filtre propre à chaque IA (tableau ci-dessus). Claude peut alors agir hors du projet et par les services MCP ; son filtre peut se tromper. Tes interdictions et tes règles « à confirmer » de Claude restent actives.
- Codex, hors mode libre, demande aussi avant de lire un fichier, et un refus arrête son tour.
- Antigravity et Codex ignorent tes autorisations personnelles et celles du projet.
- Sans git, « Équilibré » se comporte comme « Prudent ».
- Claude ignore tes règles « toujours autoriser » ; tes interdictions restent. Hors mode libre, chaque appel MCP est demandé.
- Les hooks s'exécutent sans demander : n'approuve que des dossiers de confiance.
- Chaque question ouvre une nouvelle session : l'agent reçoit l'historique du chat et relit les fichiers.
- Interrompu après avoir agi, l'agent ne passe pas le relais : il montre les fichiers modifiés, les commandes et leur sort, puis propose **Continuer**.
- **Continuer** : en « Auto », une autre IA reprend au même niveau ; la liste du bas permet d'en imposer une. Elle reçoit ce qui a été fait, avec la consigne de vérifier avant d'agir. Vérifie quand même le résultat (`git diff`).

## En bas du panneau

| Élément | Ce qu'il fait |
|---|---|
| Réflexion | Niveau demandé au modèle. « Auto » garde le réglage de chaque service et le modèle de la liste d'ordre. Sinon, le niveau le plus proche que le modèle propose. |
| Permissions | Équilibré, prudent ou libre (voir « Agent »). |
| Compteur de contexte | Place prise au dernier échange dans la mémoire de travail du modèle. Il signale les anciens messages non renvoyés (au-delà de 60 000 caractères). Taille totale inconnue pour Antigravity. |

## Pièces jointes

- « Joindre un fichier », clic droit « Aiguilleur : Joindre au chat » dans l'explorateur, ou glisser-déposer **en tenant Maj** (sans Maj, VSCodium ouvre le fichier).
- 10 pièces au plus. Image : 5 Mo ; PDF et autres : 20 Mo.
- Un texte jusqu'à 50 000 caractères va à tous les services.
- Image, PDF, fichier non textuel ou texte plus long : Claude Code seulement, pour toute la suite de la conversation. Un fichier non textuel demande l'agent, qui peut devoir lancer une commande pour le lire.

## Quotas

- **Antigravity :** lus avec `agy usage --json` (version 1.5.22 ou plus récente).
- **Claude Code :** connus après la première réponse, quand le service les transmet.
- **Codex :** non lus. Une limite atteinte n'est reconnue que par le texte de l'erreur.
- **Ollama :** tokens comptés ici seulement. L'estimation en dollars utilise `aiguilleur.ollama.prices` (tarifs de décembre 2026) : complète-le si tu changes de modèle. L'usage fait ailleurs n'est pas vu.

## Confidentialité

- Les jetons de Claude Code, d'Antigravity et de Codex ne sont jamais lus : l'extension lance les programmes officiels. Codex reçoit un lien vers ton fichier de connexion.
- La clé Ollama n'entre pas dans l'environnement de l'agent : un relais local l'ajoute aux requêtes.
- La conversation, code joint compris, est envoyée au service choisi. Après une bascule, le suivant la reçoit aussi.
- En mode Auto, le texte de chaque question passe aussi par Ollama pour la décision, même si un autre service répond. Le code joint n'est pas envoyé pour cette étape, sauf si tu le colles dans la question.
- Sans dossier approuvé, aucune IA n'agit : Claude sans outils, Antigravity en mode plan dans un dossier vide, Codex avec tout refusé.
