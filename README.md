# Aiguilleur

Un assistant d'IA dans une barre à droite de l'éditeur [VSCodium](https://vscodium.com). Tu écris une demande, et l'extension choisit qui y répond : Claude Code, Antigravity (Google), Codex (OpenAI) ou Ollama Cloud. Elle choisit selon la difficulté de la demande et ce qu'il te reste de quota chez chacun.

L'IA choisie ne fait pas que répondre : dans un dossier que tu approuves, elle peut lire et modifier tes fichiers. C'est ce qu'on appelle ici un **agent**.

Tu peux changer d'IA en cours de conversation sans tout réexpliquer. Une IA qui a déjà répondu se souvient de ce qu'elle a lu et fait. Une IA qui prend le relais reçoit vos échanges et un relevé du travail accompli, comme un collègue à qui l'on transmet un dossier : il connaît l'essentiel, mais doit rouvrir les documents pour en voir le détail.

> **Projet personnel et jeune**, partagé tel quel. Essayé sur macOS avec VSCodium seulement ; VS Code, Windows et Linux ne sont pas testés.

## Avant de t'en servir

- **L'agent modifie des fichiers et lance des commandes.** Travaille dans un projet sous git, lis les demandes d'autorisation, et n'approuve que des dossiers de confiance.
- **Tes questions et ton code partent vers des services en ligne** (voir « Confidentialité »). N'y mets pas de données personnelles, les tiennes ou celles d'autrui.
- **Tu utilises tes propres comptes, à leurs conditions.** Pour Claude, Anthropic demande aux développeurs qui emploient son Agent SDK, comme ici, de passer par une clé d'API, tout en permettant à chacun de se connecter à Claude Code avec son abonnement ([page juridique](https://code.claude.com/docs/en/legal-and-compliance)). Cette extension se situe entre les deux : à toi de juger. Les conditions de Codex et d'Antigravity n'ont pas été vérifiées.
- Aucun lien avec Anthropic, OpenAI, Google ni Ollama.

## Les mots à connaître

| Mot | Sens |
|---|---|
| Terminal | La fenêtre où l'on tape des commandes. Sur Mac, l'application « Terminal ». |
| Palette de commandes | La barre de recherche des actions de VSCodium : `⇧⌘P` sur Mac. |
| VSIX | Le fichier d'installation d'une extension. |
| git | Un outil qui garde l'historique d'un projet et permet de revenir en arrière. |
| Dossier approuvé | Un dossier dont tu as dit à VSCodium que tu lui fais confiance. |
| Quota | La quantité d'usage que ton abonnement permet avant une pause. |
| Jeton | Un morceau de mot. Les IA mesurent en jetons ce qu'elles lisent et écrivent. |
| Contexte | La mémoire de travail d'une IA : tout ce qu'elle a sous les yeux pour répondre. Sa taille est limitée et dépend du modèle. |
| Session | Le fil de travail d'une IA dans une conversation, avec son contexte. La fermer vide cette mémoire, sans effacer la conversation. |

## Installation

**1. Installe [VSCodium](https://vscodium.com)**, version 1.106 ou plus récente.

**2. Installe au moins une IA** et connecte-la à ton compte. Pour un premier essai, une seule suffit. Celles qui manquent sont simplement sautées.

| IA | Comment l'obtenir | Pour te connecter, dans le terminal | Essayée avec |
|---|---|---|---|
| Claude Code | [guide d'installation](https://code.claude.com/docs/en/setup) | `claude auth login` | 2.1.358 |
| Antigravity | [guide de démarrage](https://antigravity.google/docs/getting-started/) | `agy login` | 1.6.4 |
| Codex | [page du projet](https://github.com/openai/codex) | `codex login` | 0.180.0 |
| Ollama Cloud | une clé créée sur [ollama.com/settings/keys](https://ollama.com/settings/keys) ; pour agir sur tes fichiers, il faut aussi le programme `claude` | voir plus bas | |

**3. Télécharge l'extension** : sur la [page de la dernière version](https://github.com/Anto-py/aiguilleur/releases/latest), sous « Assets », prends le fichier `aiguilleur-….vsix`.

**4. Installe-le dans VSCodium** : ouvre le panneau Extensions, clique sur `…`, puis « Installer depuis un VSIX », et choisis le fichier `aiguilleur-….vsix`. Recharge ensuite la fenêtre (palette de commandes, « Recharger la fenêtre »).

**Si tu utilises Ollama** : en haut du chat, clique sur l'icône de clé et colle ta clé. Puis, dans la palette de commandes, lance « Aiguilleur : Choisir les modèles Ollama ». Le modèle qui juge la difficulté demande un forfait payant ou des crédits ; sans lui, des règles simples trient les demandes.

## Choisir et brancher tes IA

Au premier lancement, une notification propose de configurer les IA. Tu peux la relancer à tout moment : palette de commandes (⇧⌘P), « Aiguilleur : Configurer les IA ». Un bouton « Première fois ? Configurer les IA » apparaît aussi dans la zone de saisie vide du chat.

L'assistant te demande lesquelles des quatre IA tu veux utiliser. Celles que tu décoches sont désactivées dans les réglages (`aiguilleur.*.enabled`) et ne seront jamais appelées. Ensuite, pour chaque IA cochée mais pas prête, il te guide : la page d'installation pour Claude Code, Antigravity ou Codex, et pour Ollama Cloud un lien vers la création de clé (ou son enregistrement directement). Il se termine par un bilan.

## Vérifier que tout est branché

Si tu as juste besoin d'un état des lieux, sans rien changer : palette de commandes, « Aiguilleur : Vérifier la connexion des IA ». Le bilan regarde, sur ta machine seulement :

- que les programmes `claude`, `agy` et `codex` sont trouvés, et pour Codex que `~/.codex/auth.json` existe (signe que tu t'es connecté) ;
- que la clé Ollama est enregistrée ;
- où en est le composant Claude (installé, ou proposé au premier usage) ;
- si le dossier ouvert est approuvé, sinon l'agent n'agit pas.

Il s'écrit dans le canal de sortie « Aiguilleur ». Il ne contacte aucun service : la connexion réelle ne se prouve qu'à la première réponse. Si une IA manque, le message nomme la commande à lancer (`claude auth login`, `agy login`, `codex login`, ou l'icône de clé pour Ollama).

## Ton premier essai

Ce parcours utilise Claude Code. Il se fait dans un dossier vide, pour ne rien risquer.

1. Crée un dossier vide, par exemple `essai_aiguilleur`, et ouvre-le dans VSCodium (Fichier > Ouvrir le dossier).
2. Affiche la barre de droite avec `⌥⌘B`, puis choisis Aiguilleur.
3. Lis la ligne sous la zone de saisie. Si elle dit que le dossier n'est pas approuvé, clique sur **Approuver ce dossier**. Tu dois voir « ● Agent dans « essai_aiguilleur » ».
4. En bas, dans la première liste, remplace « Auto » par « Claude Code ».
5. Écris : `Crée un fichier bonjour.txt qui contient une phrase de bienvenue.` puis appuie sur Entrée.
6. La première fois, une fenêtre propose de télécharger le composant Claude. Accepte (voir ci-dessous).
7. Comme ce dossier n'est pas suivi par git, l'agent demande ton accord avant d'écrire. Lis la demande, puis clique sur **Autoriser** ou **Refuser**.
8. Ouvre `bonjour.txt` pour vérifier le résultat.
9. Demande ensuite : `Quelle phrase as-tu écrite ?` Sous la zone de saisie, « repris » apparaît à côté du contexte : l'IA a gardé le fil.

Tu peux ensuite remettre « Auto » : l'extension choisira l'IA à ta place.

**Le composant Claude.** Pour que Claude Code ou Ollama Cloud agissent sur tes fichiers, il faut une brique d'Anthropic (le Claude Agent SDK) qui n'est pas fournie avec l'extension. Elle est téléchargée depuis npm, avec ton accord. Une copie est gardée pour les mises à jour suivantes : la question ne revient que si l'extension passe à une autre version de ce composant.

## Mettre à jour ou retirer

- **Mettre à jour** : télécharge le nouveau fichier sur la [page de la dernière version](https://github.com/Anto-py/aiguilleur/releases/latest) et installe-le de la même façon. L'extension ne se met pas à jour seule.
- **Retirer** : panneau Extensions, Aiguilleur, « Désinstaller ». Supprime d'abord tes conversations (bouton horloge) et ta clé Ollama (palette de commandes, « Aiguilleur : Supprimer la clé Ollama ») si tu ne veux pas les garder.

## Les réglages du bas

**Attention, « Équilibré » apparaît dans deux listes différentes.** Dans la liste **Coût**, il choisit quels modèles sont essayés. Dans la liste **Permissions**, il règle ce que l'agent fait sans te demander.

| Élément | Ce qu'il fait |
|---|---|
| Liste des IA | « Auto » laisse l'extension choisir ; sinon, l'IA nommée répond. |
| Bouton à trois traits | Composer l'ordre des modèles : quelle IA est essayée avant quelle autre, pour chaque profil de coût. |
| Coût | Profil Éco, Équilibré ou Max (`aiguilleur.cost`) : charge l'ordre des modèles mémorisé pour ce profil (`aiguilleur.profiles`, ou l'ordre par défaut tant qu'il n'est pas personnalisé) et vaut pour la prochaine question. Chaque profil se modifie et se réinitialise dans « Composer l'ordre des modèles ». |
| Réflexion | Niveau demandé au modèle, qui l'emporte sur l'ordre des modèles. « Auto » suit le niveau écrit dans l'ordre, sinon le réglage de chaque service. Sinon, le niveau le plus proche que le modèle propose. |
| Permissions | Équilibré, prudent ou libre (voir « Agent »). |
| Trombone, `</>`, flèche | Joindre un fichier ; joindre la sélection ou le fichier ouvert ; envoyer (carré pendant une réponse : arrêter ; Entrée met alors le message en attente). |
| Micro | Dicter au lieu d'écrire (voir « Dictée vocale »). |
| Compteur de contexte | Place prise au dernier échange dans la mémoire de travail du modèle. « repris » : l'IA a rouvert sa session et se souvient de ce qu'elle a lu. Il signale aussi les anciens messages non renvoyés (au-delà de 60 000 caractères, dans une session neuve). La place totale est celle du modèle qui vient de répondre, lue auprès de chaque IA. Détail en jetons au survol. |

Pendant une réponse, une ligne au-dessus de la saisie montre l'activité (réfléchit, écrit, agit, sous-agents au travail, accord attendu) et le temps écoulé. L'animation s'arrête quand un accord est attendu, et reste fixe si les animations sont réduites. Chaque action de l'agent est dite en une phrase ; clique dessus pour voir la commande exacte. Quand une commande tourne depuis plus d'une minute, une seconde ligne la nomme et dit depuis combien de temps ; ■ arrête la réponse. Sans aucun signe de l'IA pendant 5 minutes, Aiguilleur abandonne (réglage `aiguilleur.timeoutSeconds`), sauf si une commande est en cours : c'est alors à toi de l'arrêter.

Tu peux écrire pendant une réponse : **Entrée** met le message en attente, et il part quand la réponse est finie, avec ses pièces jointes et l'IA choisie. « Arrêter » le fait partir aussitôt ; la question arrêtée reste dans la conversation. Après une panne (quota, connexion), rien ne part : le message revient dans le champ de saisie. « Reprendre » le retire de la file.

Les actions de l'agent (commandes, fichiers lus ou modifiés) et ses sous-agents s'affichent dans le texte, à l'endroit où ils ont eu lieu, et y restent une fois la réponse finie. Plus de quatre actions d'affilée tiennent dans un encadré de quatre lignes, qui défile. Une demande d'accord attend en bas de la réponse ; ensuite, la ligne de l'action garde ta décision (« autorisé par toi », « refusé par toi »).

En haut du panneau, une ligne donne le quota restant de chaque IA (« ? » : inconnu) : celui de la session de cinq heures, puis, plus gris, celui de la semaine. Un service qui n'a pas ces deux périodes n'a qu'un chiffre. La barre suit la limite la plus basse ; le survol donne le détail et l'heure de remise à zéro.

## Comment l'IA est choisie

L'extension juge d'abord la difficulté de ta demande :

| Difficulté | Demandes |
|---|---|
| Simple | question de fait ou de définition ; traduire, reformuler ; déplacer, renommer, créer des dossiers |
| Moyenne | tenir des fichiers à jour ; clôture de session (`wrapup`), commit, push et publication de dépôt ; coder sans toucher aux données ; expliquer ou comparer |
| Difficile | concevoir un projet ; toucher aux données ; panne inexpliquée ; sécurité, connexion, paiement, déploiement serveur |

Ce jugement vient de **Clef**, un petit modèle hébergé chez Ollama, dont le seul rôle est de trier. S'il ne répond pas en 20 secondes, ou sans clé Ollama, des règles locales (`src/router.js`) prennent le relais. Le modèle se choisit dans le réglage `aiguilleur.decision.model` (`clef-2` par défaut, ou `clef`).

**Prendre un autre modèle pour trier** : dans la palette de commandes, lance « Aiguilleur : Choisir le modèle de décision ». Tu peux prendre un modèle de Mistral, OpenRouter, OpenAI, Google Gemini ou Groq, un modèle installé sur ton ordinateur (Ollama, LM Studio), ou écrire une autre adresse, si le service accepte le format d'OpenAI. L'assistant demande la clé, propose les modèles, puis essaie ton choix sur trois demandes avant de l'enregistrer. Chaque demande en mode Auto coûte alors un petit appel à ce service. Le même menu permet de revenir à Clef, ou de n'utiliser que les règles.

Une réponse courte à une proposition ne descend jamais sous le niveau précédent.

Les règles locales ne voient que des mots : sans modèle de décision, une demande qu'elles ne reconnaissent pas est classée moyenne, même si elle est difficile. « Relancer avec plus fort » monte d'un niveau.

Ensuite, elle essaie les IA dans l'ordre prévu pour cette difficulté. « Effort » désigne le temps de réflexion demandé au modèle.

| Difficulté | Ordre d'essai par défaut |
|---|---|
| Simple | Ollama `inkling-2-small`, Antigravity (Neon, effort léger), Codex, Claude Haiku |
| Moyenne | Antigravity (Neon, effort moyen), Codex, Ollama (gros modèle), Claude Sonnet |
| Difficile | Claude Opus, Codex, Antigravity (Neon, effort élevé), Claude Sonnet |

Un service qui a atteint sa limite est écarté jusqu'à sa remise à zéro (une heure si la date est inconnue). Sous 10 % restants, il passe en dernier.

**Répartition** : en tâche simple ou moyenne, parmi les IA dont le quota est **lu**, celle à qui il reste le plus passe devant. Une IA au quota inconnu, ou seulement estimé, garde sa place. En tâche difficile, ton ordre est suivi tel quel.

### Changer l'ordre

Chaque entrée des réglages `aiguilleur.order.*` s'écrit `ia` ou `ia:modèle`. Pour Claude Code et Codex, un niveau de réflexion peut suivre (`claude:opus@high`, `codex@low`) : il se choisit sur la carte du modèle. Chez Antigravity, le niveau fait partie du nom du modèle (`antigravity:gemini-4-neon-high`) : il se choisit aussi sur la carte, parmi les variantes que le service annonce, et le sélecteur ne montre qu'un seul `gemini-4-neon`. Sans niveau, le modèle garde le sien. Pour le modèle par défaut d'Antigravity, écris `antigravity@high`.

La commande « Aiguilleur : Composer l'ordre des modèles » édite trois profils de coût mémorisés : **Éco**, **Équilibré** et **Max** (`aiguilleur.cost`, `aiguilleur.profiles`), chacun avec un bouton de réinitialisation. Le sélecteur **Coût** en bas du panneau bascule d'un profil à l'autre sans écraser tes personnalisations.

Il y a un interrupteur par IA (`aiguilleur.*.enabled`) ; désactiver Ollama coupe aussi Clef, mais pas un modèle de décision pris ailleurs. Les modèles Claude d'Antigravity sont proposés aussi ; ils ont leur propre quota, suivi à part de celui des modèles Gemini.

**Choisir le modèle à la main** : quand tu choisis une IA à la place d'« Auto » sous la zone de saisie, un menu « Modèle » apparaît à côté. « Modèle auto » garde celui de ton ordre.

## Ce que l'agent peut faire

Avec un dossier ouvert et approuvé, l'IA choisie agit sur ses fichiers.

Termes employés ci-dessous : **ACP**, le protocole par lequel l'extension pilote un agent ; **MCP**, des connecteurs vers d'autres services ; **hooks**, des commandes lancées automatiquement ; **skills**, des modes d'emploi que l'IA charge au besoin ; **bac à sable**, un enclos qui empêche d'agir hors du projet.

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
- Avec Ollama Cloud en libre, l'agent agit dans le bac à sable de Claude Code : il modifie le projet sans demander, l'écriture hors du projet est bloquée par macOS (Claude Code te demande alors l'accord pour sortir du bac à sable), et tout site inconnu demande ton accord. La lecture hors du projet reste possible.
- **Sans demande en libre, avec Ollama et Antigravity** : les paquets Python et npm, et `git pull`, `commit` et `push`. Un envoi forcé (`git push --force`), qui peut effacer l'historique en ligne, est toujours demandé. Avec Ollama, les ports locaux (tests, serveurs d'essai) sont ouverts aussi, et tout `github.com` : une commande malveillante pourrait y envoyer des données. N'utilise pas ce niveau dans un projet dont tu ne connais pas l'origine.
- Avec Ollama en libre, une commande composée (`export …`, boucle) et la lecture d'un fichier hors du projet passent aussi : le bac à sable contient déjà la première. Lire un fichier de clés ou de mots de passe reste demandé.
- **Voir une page avec Ollama en libre** : l'agent peut ouvrir une page dans un navigateur sans fenêtre (Chromium, par l'outil Playwright) et en faire une capture. Le premier téléchargement demande ton accord pour `storage.googleapis.com`, où ce navigateur est hébergé. Vérifié sur macOS.
- **Juge du mode libre** (`aiguilleur.agent.reviewModel`, vide par défaut) : un modèle d'Ollama Cloud approuve à ta place les actions sans danger d'Ollama et d'Antigravity, comme le mode auto de Claude Code. Claude et Codex ont déjà le leur. Il reçoit tes derniers messages et les commandes de l'agent. S'il hésite, la question te revient avec sa raison. Sa fiabilité n'a pas encore été mesurée : laisse ce réglage vide si tu n'es pas prêt à le surveiller.
- **La phrase d'une demande d'accord vient de l'IA**, qui peut se tromper. La commande affichée dessous est ce qui sera vraiment lancé : c'est elle qui compte.
- **Autoriser pour cette conversation** : la même commande exacte, ou le même site, ne sera plus demandé dans cette conversation, jusqu'à la fermeture de l'éditeur. Ce bouton n'existe ni pour les fichiers, ni pour un envoi forcé.
- Avec Antigravity en libre, son propre filtre décide du reste. Il peut laisser une commande qu'il juge anodine écrire hors du projet.
- Codex, hors mode libre, demande aussi avant de lire un fichier, et un refus arrête son tour.
- Antigravity et Codex ignorent tes autorisations personnelles et celles du projet.
- Sans git, « Équilibré » se comporte comme « Prudent ».
- Claude ignore tes règles « toujours autoriser » ; tes interdictions restent. Hors mode libre, chaque appel MCP est demandé.
- Les hooks s'exécutent sans demander : n'approuve que des dossiers de confiance.
- D'une question à l'autre, chaque IA reprend sa session (voir « Conversations »). Une IA qui arrive dans la conversation reçoit l'historique et le relevé des actions, puis rouvre les fichiers.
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

## Conversations

- Le bouton horloge, en haut du panneau, liste les conversations du dossier ouvert, la plus récente d'abord. Tape pour chercher dans les titres (la première question), Entrée pour reprendre.
- **Mémoire** : dans un dossier approuvé, une IA qui a déjà répondu dans la conversation reprend sa session, avec ce qu'elle a lu et fait, même après une fermeture de l'éditeur. Si d'autres IA ont répondu entre-temps, elle reçoit les échanges manqués.
- **Changement d'IA** : la nouvelle ne voit pas la mémoire de la précédente. Elle reçoit les messages et un relevé : fichiers lus et modifiés, commandes et leur sort.
- **Fermer une session** : c'est toi qui décides quand. Clique sur le compteur de contexte, sous la saisie : la conversation reste, et l'IA qui vient de répondre repartira d'une session neuve, avec l'historique et le relevé. Le compteur passe en jaune à 40 % et en rouge à 80 %, sans rien fermer.
- Une session neuve s'ouvre aussi si l'ancienne est introuvable, ou restée sur une question arrêtée ou en panne.
- L'agent ne sait pas ce que tu as changé toi-même dans les fichiers depuis sa dernière réponse.
- « Nouvelle conversation » garde l'ancienne. La corbeille de la liste supprime, après confirmation, la conversation, les copies de ses pièces jointes et ses sessions chez les IA. Rien n'est effacé automatiquement.
- **Plusieurs à la fois** : pendant une réponse, « + » ou la liste ouvre une autre conversation, et la réponse continue derrière. Dans la liste, celles où une IA travaille passent en tête avec « en cours », suivies des réponses non lues (« non lu »). Y revenir montre la réponse là où elle en est.
- Trois réponses avancent en même temps au plus ; la suivante attend son tour. Plus de réponses à la fois, c'est aussi un quota consommé plus vite.
- La pastille sur l'icône compte les conversations à regarder : accord attendu, ou réponse pas encore vue. Si une conversation cachée attend ton accord, une notification permet de l'ouvrir.
- **Attention aux fichiers communs** : toutes les conversations travaillent dans le même dossier. Aiguilleur te prévient quand deux réponses en cours modifient le même fichier, mais après coup. Pour une commande du terminal, il ne voit que les fichiers nommés dans la commande, pas ceux qu'un script modifie de lui-même.
- Pour supprimer une conversation où une réponse est en cours, arrête d'abord la réponse.

## Pièces jointes

- Bouton trombone, clic droit « Aiguilleur : Joindre au chat » dans l'explorateur, ou glisser-déposer **en tenant Maj** (sans Maj, VSCodium ouvre le fichier).
- 10 pièces au plus. Image : 5 Mo ; PDF et autres : 20 Mo.
- Un texte jusqu'à 50 000 caractères va à tous les services.
- Les autres pièces vont à la première IA de ton ordre qui sait les lire, et Claude Code prend le relais si aucune ne le peut :

| | Image | PDF | Autre fichier, ou texte plus long |
|---|---|---|---|
| Claude Code | oui | oui | oui, avec l'agent |
| Antigravity | oui, dans un dossier approuvé | oui, dans un dossier approuvé | non |
| Codex | oui | non | non |
| Ollama Cloud | PNG et JPEG, si le modèle voit les images | non | non |

- Cette règle vaut pour toute la suite de la conversation : une question qui suit un PDF va aussi à une IA qui lit les PDF.
- En mode Auto, Clef juge la difficulté en voyant la pièce. Pour lire le texte d'un PDF, il faut `pdftotext` (paquet `poppler`) sur l'ordinateur ; sans lui, Clef n'a que son nom, son type et sa taille. Les documents Word sont lus sur macOS seulement.
- Une image ou un PDF peut donc partir chez Google, OpenAI ou Ollama. Pour un document sensible, choisis l'IA à la main.

## Dictée vocale

Un clic sur le micro pour parler, un autre pour finir, Échap pour annuler. Le texte arrive dans la zone de saisie, là où est le curseur : relis-le, puis envoie-le toi-même. La dictée est la même pour toutes les IA.

- **Au premier clic**, une fenêtre propose de télécharger ce qui manque : deux composants libres (le micro et la transcription) et un modèle Whisper, léger (190 Mo) ou précis (574 Mo). Un modèle déjà rangé dans `~/.cache/whisper.cpp` est réutilisé.
- **Le système demande l'accès au micro** pour l'éditeur : accepte. En cas de refus, l'autorisation se change dans ses réglages de confidentialité.
- **Réglages :** `aiguilleur.dictation.model` (léger ou précis) et `aiguilleur.dictation.language` (`fr` par défaut, `auto` pour deviner la langue).
- Une dictée dure cinq minutes au plus. Si le panneau est caché pendant l'écoute, elle s'arrête et le texte t'attend.
- **Essayée sur un Mac à puce Apple seulement.** Windows et Linux ont leurs composants, mais n'ont pas été testés. Sur un Mac Intel, ou dans un éditeur connecté à une autre machine (SSH, conteneur), le bouton n'apparaît pas.

## Quotas

- **Antigravity :** lus avec `agy usage --json` (version 1.5.22 ou plus récente).
- **Claude Code :** connus après sa première réponse, qui les transmet. La période la plus entamée est affichée.
- **Codex :** lus avec `codex app-server`, à l'ouverture et après chaque réponse.
- **Ollama :** lu sur ton compte avec ta clé (`/api/balance`), à l'ouverture et après chaque réponse ; l'usage fait ailleurs est donc compté. Session et semaine pour les anciens forfaits, crédits du mois pour les nouveaux. Si la lecture n'a jamais réussi, la jauge est une estimation (l'infobulle le dit) : le coût des tokens passés par Aiguilleur, selon `aiguilleur.ollama.prices`, `monthlyBudgetUsd` et `resetDay`. Quand le juge (Clef) tourne sur Ollama, les derniers 5 % du forfait sont réservés à ses jugements : en dessous, Ollama ne reçoit plus de réponses, sauf s'il ne reste aucune autre IA.

## Confidentialité

- Les jetons (les clés d'accès à tes comptes) de Claude Code, d'Antigravity et de Codex ne sont jamais lus : l'extension lance les programmes officiels. Codex reçoit un lien vers ton fichier de connexion.
- Les conversations et les copies des pièces jointes restent **en clair** sur ton disque, dans le stockage de l'extension, jusqu'à ce que tu les supprimes.
- Les sessions des IA restent aussi en clair sur ton disque : celles de Claude Code dans son dossier habituel (`~/.claude`), les autres dans le stockage de l'extension. Elles partent avec la conversation ; un message te prévient si l'une n'a pas pu être effacée. Celles d'avant la 0.13.0 restent.
- Ta voix reste sur ton ordinateur : elle est transcrite sur place et le son n'est jamais enregistré sur le disque. Le texte dicté, une fois envoyé, suit le même chemin qu'un texte écrit.
- La clé Ollama n'entre pas dans l'environnement de l'agent : un relais local l'ajoute aux requêtes.
- La conversation, code joint compris, est envoyée au service choisi. Après une bascule, le suivant la reçoit aussi.
- En mode Auto, le texte de chaque question passe aussi par le modèle de décision, donc par Ollama ou par le service que tu as choisi, même si une autre IA répond. Avec un modèle installé sur ton ordinateur, ce tri n'envoie rien. La clé de chaque service reste dans le stockage sécurisé de l'éditeur et ne part que vers son adresse. **Les pièces jointes partent aussi vers Clef (Ollama)** : nom, type, taille et contenu (20 000 caractères au plus, 4 images, la première page d'un PDF scanné). Un autre service de décision n'en reçoit que le type et la taille. Si tu choisis l'IA à la main, rien ne passe par le modèle de décision. Avec un message de moins de 200 caractères, les 800 derniers caractères de la réponse précédente partent aussi, pour que le juge voie ce à quoi tu réponds ; ils peuvent reprendre des données lues dans tes fichiers.
- Sans dossier approuvé, aucune IA n'agit : Claude sans outils, Antigravity en mode plan dans un dossier vide, Codex avec tout refusé.

## Fabriquer le fichier soi-même

Pour qui veut lire ou modifier le code. Il faut [git](https://git-scm.com/downloads) et [Node.js](https://nodejs.org) 22 ou plus récent :

```bash
git clone https://github.com/Anto-py/aiguilleur.git
cd aiguilleur
npm ci --omit=optional
npm run package
```

`--omit=optional` évite de télécharger des centaines de Mo : l'extension lance les programmes que tu as installés.

## Licence

[MIT](LICENSE.txt) pour le code de ce dépôt. Les paquets qu'il utilise gardent leur propre licence ; le SDK d'Anthropic, sous « tous droits réservés », n'est pas redistribué : l'extension le télécharge avec ton accord. Il en va de même pour la dictée : [decibri](https://www.npmjs.com/package/decibri) (Apache 2.0), [whisper.node](https://github.com/mybigday/whisper.node) (MIT) et les modèles de [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (MIT).

---

Par [Antonin Bareau](https://antoninbareau.eu).
