# Aiguilleur

Un chat dans la barre latérale de VSCodium. Chaque question part vers Ollama Cloud, Antigravity ou Claude Code selon sa difficulté et tes quotas.

## Mise en route

1. Installe le `.vsix` : Extensions > `…` > Installer depuis un VSIX.
2. Connecte-toi une fois dans un terminal : `claude auth login`, puis `agy login`.
3. Crée une clé sur ollama.com/settings/keys, puis clique sur l'icône de clé en haut du chat.
4. Lance « Aiguilleur : Choisir les modèles Ollama » depuis la palette de commandes.

Un service non configuré est simplement sauté.

## Routage

| Tâche | Ordre d'essai par défaut |
|---|---|
| Simple | Ollama (petit modèle), Antigravity, Codex, Claude Code |
| Moyenne | Antigravity, Codex, Ollama (gros modèle), Claude Code |
| Difficile | Claude Code, Codex, Antigravity |

Dans les réglages : un ordre par niveau (`aiguilleur.order.*`) et un interrupteur par IA (`aiguilleur.*.enabled`). Une IA désactivée n'est jamais appelée ; désactiver Ollama coupe aussi le modèle de décision. **Codex n'est pas encore branché** : il est ignoré.

La difficulté est jugée par **Clef**, un modèle de décision sur Ollama Cloud. S'il ne répond pas en 5 secondes, ou sans clé Ollama, des règles locales (`src/router.js`) prennent le relais. Pour n'utiliser que les règles : réglage `aiguilleur.decision.mode` sur `regles`.

Un service qui a atteint sa limite est écarté jusqu'à sa remise à zéro (une heure si la date est inconnue). Sous 10 % restants, il passe en dernier. 

## Quotas

- **Antigravity :** lus avec `agy usage --json` (version 1.5.22 ou plus récente).
- **Claude Code :** connus après la première réponse, quand le service les transmet.
- **Ollama :** tokens comptés ici seulement. L'estimation en dollars utilise `aiguilleur.ollama.prices` (tarifs de décembre 2026) : complète-le si tu changes de modèle. L'usage fait ailleurs n'est pas vu.

## Confidentialité

- Les jetons de Claude Code et d'Antigravity ne sont jamais lus : l'extension lance les programmes officiels.
- La conversation, code joint compris, est envoyée au service choisi. Après une bascule, le suivant la reçoit aussi.
- En mode Auto, le texte de chaque question passe aussi par Ollama pour la décision, même si un autre service répond. Le code joint n'est pas envoyé pour cette étape, sauf si tu le colles dans la question.
- Les outils de Claude sont désactivés. Antigravity tourne en mode plan, avec bac à sable, dans un dossier vide.
