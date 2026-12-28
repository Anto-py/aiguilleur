# Aiguilleur

Un chat dans la barre latérale droite de VSCodium (`⌥⌘B` pour l'afficher ou la masquer). Chaque question part vers Ollama Cloud, Antigravity, Codex ou Claude Code selon sa difficulté et tes quotas. Dans un dossier approuvé, l'IA choisie agit sur tes fichiers.

> **Projet personnel et jeune**, partagé tel quel. Essayé sur macOS avec VSCodium seulement ; VS Code, Windows et Linux ne sont pas testés.

## Avant de t'en servir

- **L'agent modifie des fichiers et lance des commandes.** Travaille dans un projet sous git, lis les demandes d'autorisation, et n'approuve que des dossiers de confiance.
- **Tes questions et ton code partent vers des services en ligne** (voir « Confidentialité »). N'y mets pas de données personnelles, les tiennes ou celles d'autrui.
- **Tu utilises tes propres comptes, à leurs conditions.** Pour Claude, Anthropic demande aux développeurs qui emploient son Agent SDK, comme ici, de passer par une clé d'API, tout en permettant à chacun de se connecter à Claude Code avec son abonnement ([page juridique](https://code.claude.com/docs/en/legal-and-compliance)). Cette extension se situe entre les deux : à toi de juger. Les conditions de Codex et d'Antigravity n'ont pas été vérifiées.
- Aucun lien avec Anthropic, OpenAI, Google ni Ollama.

## Ce qu'il te faut

- VSCodium 1.106 ou plus récent.
- Node.js 22 ou plus récent, avec `npm`.
- Au moins une des IA ci-dessous. Une IA non configurée est simplement sautée.

| IA | À installer et connecter | Essayée avec |
|---|---|---|
| Claude Code | programme `claude`, puis `claude auth login` | 2.1.358 |
| Antigravity | programme `agy`, puis `agy login` | 1.6.4 |
| Codex | programme `codex`, puis `codex login` | 0.180.0 |
| Ollama Cloud | une clé créée sur ollama.com/settings/keys ; en agent, il faut aussi le programme `claude` | |

Le modèle de décision d'Ollama demande un forfait payant ou des crédits. Sans lui, des règles locales trient les demandes.

## Installation

L'extension se construit sur ta machine :

```bash
git clone https://github.com/Anto-py/aiguilleur.git
cd aiguilleur
npm ci --omit=optional
npm run package
```

`--omit=optional` évite de télécharger des centaines de Mo de moteurs : l'extension lance ceux que tu as installés.

Puis, dans VSCodium : Extensions > `…` > Installer depuis un VSIX, et choisis le fichier `aiguilleur-….vsix` créé dans le dossier. Recharge la fenêtre.

Pour Ollama : clique sur l'icône de clé en haut du chat, puis lance « Aiguilleur : Choisir les modèles Ollama » depuis la palette de commandes.

## Routage

| Tâche | Ordre d'essai par défaut |
|---|---|
| Simple | Ollama `inkling-2-small`, Antigravity (Neon, effort léger), Codex, Claude Haiku |
| Moyenne | Antigravity (Neon, effort moyen), Codex, Ollama (gros modèle), Claude Sonnet |
| Difficile | Claude Opus, Codex, Antigravity (Neon, effort élevé), Claude Sonnet |

Chaque entrée des réglages `aiguilleur.order.*` s'écrit `ia` ou `ia:modèle`. Pour Claude Code et Codex, un niveau de réflexion peut suivre (`claude:opus@high`, `codex@low`) : il se choisit sur la carte du modèle. Chez Antigravity, le niveau fait partie du nom du modèle (`antigravity:gemini-4-neon-high`) : il se choisit aussi sur la carte, parmi les variantes que le service annonce, et le sélecteur ne montre qu'un seul `gemini-4-neon`. La commande « Aiguilleur : Composer l'ordre des modèles » édite trois profils de coût mémorisés : **Éco**, **Équilibré** et **Max** (`aiguilleur.cost`, `aiguilleur.profiles`), chacun avec un bouton de réinitialisation. Le sélecteur **Coût** en bas du panneau bascule d'un profil à l'autre sans écraser tes personnalisations. Un interrupteur par IA (`aiguilleur.*.enabled`) ; désactiver Ollama coupe aussi le modèle de décision. Les modèles Claude d'Antigravity sont écartés.

| Niveau | Demandes |
|---|---|
| Simple | question de fait ou de définition ; traduire, reformuler ; déplacer, renommer, créer des dossiers |
| Moyenne | tenir des fichiers à jour ; clôture de session (`wrapup`), commit, push et publication de dépôt ; coder sans toucher aux données ; expliquer ou comparer |
| Difficile | concevoir un projet ; toucher aux données ; panne inexpliquée ; sécurité, connexion, paiement, déploiement serveur |

Les règles locales ne voient que des mots : sans Clef, une demande qu'elles ne reconnaissent pas est classée moyenne, même si elle est difficile. « Relancer avec plus fort » monte d'un niveau.

La difficulté est jugée par **Clef**, un modèle de décision sur Ollama Cloud. S'il ne répond pas en 5 secondes, ou sans clé Ollama, des règles locales (`src/router.js`) prennent le relais. Le modèle se choisit dans le réglage `aiguilleur.decision.model` (`clef-2` par défaut, ou `clef`). Pour n'utiliser que les règles : réglage `aiguilleur.decision.mode` sur `regles`. Une réponse courte à une proposition ne descend jamais sous le niveau précédent.

Un service qui a atteint sa limite est écarté jusqu'à sa remise à zéro (une heure si la date est inconnue). Sous 10 % restants, il passe en dernier.

**Répartition** : en tâche simple ou moyenne, parmi les IA dont le quota est **lu**, celle à qui il reste le plus passe devant. Une IA au quota estimé (Ollama) ou inconnu garde sa place. En tâche difficile, ton ordre est suivi tel quel.

## Agent

Avec un dossier ouvert et approuvé, l'IA choisie agit sur ses fichiers.

| IA | Comment | « Libre » | Ce qu'elle charge de toi |
|---|---|---|---|
| Claude Code | adaptateur ACP | mode « auto » | `CLAUDE.md`, skills, hooks, MCP |
| Antigravity | `agy acp`, réglages isolés | mode « auto » | `AGENTS.md` du projet |
| Codex | adaptateur ACP, configuration isolée | bac à sable limité au projet | `AGENTS.md` du projet |
| Ollama Cloud | programme de Claude Code, configuration à part | bac à sable de Claude Code, limité au projet | `CLAUDE.md` et réglages du projet |

| Réglage `aiguilleur.agent.level` | Sans demander | Demandé |
|---|---|---|
| Équilibré (défaut) | modifier un fichier du projet, lire, commandes de lecture (`ls`) | commandes qui agissent, écriture hors du projet ou dans `.git`, `.claude`, `.vscode`, `.husky`, `.devcontainer`, web |
| Prudent | lire, commandes de lecture | en plus, chaque modification |

- **Libre (filtré)** : l'agent agit seul, avec le filtre propre à chaque IA (tableau ci-dessus). Claude peut alors agir hors du projet et par les services MCP ; son filtre peut se tromper. Tes interdictions et tes règles « à confirmer » de Claude restent actives.
- Avec Ollama Cloud en libre, l'agent agit dans le bac à sable de Claude Code : il modifie le projet sans demander, l'écriture hors du projet est bloquée par macOS (Claude Code te demande alors l'accord pour sortir du bac à sable), et toute commande réseau (installation, envoi) demande ton accord. La lecture hors du projet reste possible.
- Codex, hors mode libre, demande aussi avant de lire un fichier, et un refus arrête son tour.
- Antigravity et Codex ignorent tes autorisations personnelles et celles du projet.
- Sans git, « Équilibré » se comporte comme « Prudent ».
- Claude ignore tes règles « toujours autoriser » ; tes interdictions restent. Hors mode libre, chaque appel MCP est demandé.
- Les hooks s'exécutent sans demander : n'approuve que des dossiers de confiance.
- Chaque question ouvre une nouvelle session : l'agent reçoit l'historique du chat et relit les fichiers.
- Interrompu après avoir agi, l'agent ne passe pas le relais : il montre les fichiers modifiés, les commandes et leur sort, puis propose **Continuer**.
- **Continuer** : en « Auto », une autre IA reprend au même niveau ; la liste du bas permet d'en imposer une. Elle reçoit ce qui a été fait, avec la consigne de vérifier avant d'agir. Vérifie quand même le résultat (`git diff`).

## Sous-agents

L'agent principal peut confier une mission à un **sous-agent** : une autre IA, au contexte vierge, choisie selon la difficulté de la mission, ton ordre et tes quotas. Cela allège son contexte et répartit la consommation.

- **Quand** : pour les demandes jugées difficiles, ou quand ta demande parle de sous-agents ou de déléguer. Claude Code, Codex et Antigravity peuvent diriger ; Ollama exécute seulement. Si tu demandes des sous-agents et qu’Ollama est en tête, l’IA suivante de ton ordre répond.
- **Ce que tu vois** : une carte par sous-agent, avec sa mission, l'IA, son action en cours et son état (en cours, attend ton accord, terminé, échec, arrêté). Elle se déplie pour le détail et la réponse reçue, et reste dans l'historique.
- **Accords** : déléguer ne demande rien. Les commandes et écritures du sous-agent suivent le même réglage de permissions que l'agent principal.
- Un seul sous-agent travaille à la fois, et il ne délègue pas. « Arrêter » arrête aussi les sous-agents.
- Si un sous-agent a modifié un fichier et que l'agent principal tombe, aucune autre IA ne reprend seule : utilise « Continuer ».
- **La mission est envoyée au fournisseur du sous-agent**, qui peut différer de celui de l'agent principal.
- **Sous-agents internes** (lancés par le programme lui-même) : ils ont aussi leur carte. Claude Code et Ollama transmettent mission, action en cours et réponse ; Antigravity, la mission seulement. Ceux de Codex sont coupés pendant qu’il dirige.
- Réglage `aiguilleur.delegation.enabled` pour tout couper.

## En bas du panneau

| Élément | Ce qu'il fait |
|---|---|
| Coût | Profil Éco, Équilibré ou Max (`aiguilleur.cost`) : charge l'ordre des modèles mémorisé pour ce profil (`aiguilleur.profiles`, ou l'ordre par défaut tant qu'il n'est pas personnalisé) et vaut pour la prochaine question. Chaque profil se modifie et se réinitialise dans « Composer l'ordre des modèles ». |
| Réflexion | Niveau demandé au modèle, qui l'emporte sur l'ordre des modèles. « Auto » suit le niveau écrit dans l'ordre, sinon le réglage de chaque service. Sinon, le niveau le plus proche que le modèle propose. |
| Permissions | Équilibré, prudent ou libre (voir « Agent »). |
| Trombone, `</>`, flèche | Joindre un fichier ; joindre la sélection ou le fichier ouvert ; envoyer (carré pendant une réponse : arrêter ; Entrée met alors le message en attente). |
| Compteur de contexte | Place prise au dernier échange dans la mémoire de travail du modèle. Il signale les anciens messages non renvoyés (au-delà de 60 000 caractères). Taille totale inconnue pour Antigravity. Détail en jetons au survol. |

Pendant une réponse, une ligne au-dessus de la saisie montre l'activité (réfléchit, écrit, agit, sous-agents au travail, accord attendu) et le temps écoulé. L'animation s'arrête quand un accord est attendu, et reste fixe si les animations sont réduites.

Tu peux écrire pendant une réponse : **Entrée** met le message en attente, et il part quand la réponse est finie, avec ses pièces jointes et l'IA choisie. « Arrêter » le fait partir aussitôt ; la question arrêtée reste dans la conversation. Après une panne (quota, connexion), rien ne part : le message revient dans le champ de saisie. « Reprendre » le retire de la file.

Les actions de l'agent (commandes, fichiers lus) défilent dans une fenêtre de quatre lignes. Les demandes d'accord restent en dehors.

En haut du panneau, une ligne donne le quota restant de chaque IA (« ? » : inconnu) ; le survol donne le détail et l'heure de remise à zéro.

## Conversations

- Le bouton horloge, en haut du panneau, liste les conversations du dossier ouvert, la plus récente d'abord. Tape pour chercher dans les titres (la première question), Entrée pour reprendre.
- Reprendre renvoie l'historique à l'IA avec ta prochaine question, même si ce n'est pas la même IA. L'agent ne sait pas ce qui a changé dans les fichiers depuis.
- « Nouvelle conversation » garde l'ancienne. La corbeille de la liste supprime, après confirmation, la conversation et les copies de ses pièces jointes. Rien n'est effacé automatiquement.
- Impossible de changer de conversation pendant une réponse.

## Pièces jointes

- Bouton trombone, clic droit « Aiguilleur : Joindre au chat » dans l'explorateur, ou glisser-déposer **en tenant Maj** (sans Maj, VSCodium ouvre le fichier).
- 10 pièces au plus. Image : 5 Mo ; PDF et autres : 20 Mo.
- Un texte jusqu'à 50 000 caractères va à tous les services.
- Image, PDF, fichier non textuel ou texte plus long : Claude Code seulement, pour toute la suite de la conversation. Un fichier non textuel demande l'agent, qui peut devoir lancer une commande pour le lire.

## Quotas

- **Antigravity :** lus avec `agy usage --json` (version 1.5.22 ou plus récente).
- **Claude Code :** connus après sa première réponse, qui les transmet. La période la plus entamée est affichée.
- **Codex :** lus avec `codex app-server`, à l'ouverture et après chaque réponse.
- **Ollama :** tokens comptés ici seulement. La jauge compare leur coût à `aiguilleur.ollama.monthlyBudgetUsd` (les crédits du forfait, pas son prix : 60 $ pour Pro à 20 $), remis à zéro au jour `aiguilleur.ollama.resetDay`. Elle utilise `aiguilleur.ollama.prices` (tarifs de décembre 2026, heures pleines) : complète-le si tu changes de modèle, sinon pas de jauge. L'usage fait ailleurs n'est pas vu.

## Confidentialité

- Les jetons de Claude Code, d'Antigravity et de Codex ne sont jamais lus : l'extension lance les programmes officiels. Codex reçoit un lien vers ton fichier de connexion.
- Les conversations et les copies des pièces jointes restent **en clair** sur ton disque, dans le stockage de l'extension, jusqu'à ce que tu les supprimes.
- La clé Ollama n'entre pas dans l'environnement de l'agent : un relais local l'ajoute aux requêtes.
- La conversation, code joint compris, est envoyée au service choisi. Après une bascule, le suivant la reçoit aussi.
- En mode Auto, le texte de chaque question passe aussi par Ollama pour la décision, même si un autre service répond. Le code joint n'est pas envoyé pour cette étape, sauf si tu le colles dans la question. Avec un message de moins de 200 caractères, les 800 derniers caractères de la réponse précédente partent aussi, pour que le juge voie ce à quoi tu réponds ; ils peuvent reprendre des données lues dans tes fichiers.
- Sans dossier approuvé, aucune IA n'agit : Claude sans outils, Antigravity en mode plan dans un dossier vide, Codex avec tout refusé.

## Licence

[MIT](LICENSE.txt) pour le code de ce dépôt. Les paquets qu'il télécharge gardent leur propre licence ; le SDK d'Anthropic est sous « tous droits réservés ».

---

Par [Antonin Bareau](https://antoninbareau.eu).
