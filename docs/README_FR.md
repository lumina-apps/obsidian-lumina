# Lumina : Assistant IA Tout-en-Un (RAG + MCP + Agents CLI)

**`Lumina` est un plugin d'assistant IA tout-en-un pour Obsidian qui transforme votre coffre en espace de travail IA complet — combinant chat multi-LLM (Cloud & Local), agents CLI de terminal, RAG sans configuration, IA en ligne dans l'éditeur, agents autonomes et MCP bidirectionnel.**

> **✨ Fonctions IA principales — 100 % gratuites** — Chat, RAG, Smart Discovery, IA en ligne, Mode Agent, MCP et agents CLI sont entièrement gratuits avec vos propres clés API ou modèles locaux.
>
> **⚡ Lumina Pro en option** — Comparateur de Modèles, Studio par Lots, Voix vers Note IA, Source vers Note, Santé du coffre, Recherche Approfondie et Note Quotidienne IA sont aussi utilisables gratuitement en mode de base ; une licence Pro à achat unique débloque le traitement à l'échelle du coffre, la recherche multi-tours et les bilans périodiques, l'automatisation avancée et les outils Pro d'Agent/MCP.

<p align="center">
  <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/README.md">English</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_KO.md">한국어</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_JA.md">日本語</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_ZH.md">简体中文</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_ZH_TW.md">繁體中文</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_ES.md">Español</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_DE.md">Deutsch</a> | <b>Français</b> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_PT.md">Português</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_RU.md">Русский</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_IT.md">Italiano</a>
</p>

<p align="center">
  <a href="obsidian://show-plugin?id=lumina"><img src="https://img.shields.io/badge/dynamic/json?logo=obsidian&logoColor=white&color=7C3AED&label=Obsidian%20Downloads&query=%24%5B%22lumina%22%5D.downloads&url=https%3A%2F%2Fraw.githubusercontent.com%2Fobsidianmd%2Fobsidian-releases%2Fmaster%2Fcommunity-plugin-stats.json&style=for-the-badge" alt="Obsidian Downloads" /></a>
  <a href="https://github.com/lumina-apps/obsidian-lumina/releases"><img src="https://img.shields.io/github/v/release/lumina-apps/obsidian-lumina?style=for-the-badge&logo=github&color=2563EB" alt="Latest Release" /></a>
  <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/LICENSE"><img src="https://img.shields.io/github/license/lumina-apps/obsidian-lumina?style=for-the-badge&color=059669" alt="License" /></a>
</p>

![Démo Lumina](readme.gif)

---

## Aperçu des fonctionnalités

| Fonctionnalité | Description | Offre | Plateforme |
| :--- | :--- | :---: | :---: |
| **Chat Multi-LLM** | Panneau latéral sensible au contexte avec modèles cloud, LLM locaux, pièces jointes multimodales et sélection de notes. | Gratuit | 💻 Bureau · 📱 Mobile* |
| **Agents CLI de terminal** | Exécutez Claude Code, Antigravity, OpenCode ou Codex dans Obsidian avec bascule Lecture/Édition et raisonnement en direct. | Gratuit | 💻 Bureau uniquement |
| **RAG sans configuration & Smart Discovery** | Indexation automatique, recherche sémantique, alertes de doublons et insertion en un clic de tags et liens associés. | Gratuit | 💻 Bureau · 📱 Mobile* |
| **IA en ligne dans l'éditeur** | Sélectionnez du texte pour les Actions Rapides (résumer, traduire, corriger), utilisez la barre de prompt ou l'autocomplétion fantôme. | Gratuit | 💻 Bureau · 📱 Mobile* |
| **Mode Agent & MCP** | Lecture/édition autonome du coffre, notes quotidiennes, recherche web et MCP bidirectionnel protégés par Diff en ligne et cartes d'approbation. | Gratuit | 💻 Bureau · 📱 Mobile* |
| **Mémoire IA, Skills & Projets** | Mémoire persistante entre sessions, skills Markdown réutilisables et instructions/dossiers de contexte par projet. | Gratuit | 💻 Bureau · 📱 Mobile |
| **Graphe Sémantique & Canvas** | Explorez les groupes thématiques dans un graphe sémantique et exportez notes ou sous-graphes vers Obsidian Canvas. | Gratuit | 💻 Bureau · 📱 Mobile |
| **Comparateur de Modèles (Split Chat)** | Comparez côte à côte les réponses de plusieurs modèles d'IA et évaluez-les via le vote Blind Arena. | Gratuit · Pro | 💻 Bureau · 📱 Mobile |
| **Studio par Lots (Batch Studio)** | Exécutez des traitements IA en masse — tags, résumés, frontmatter et surveillance automatique de dossiers. | Gratuit · Pro | 💻 Bureau · 📱 Mobile |
| **Voix vers Note IA (Voice-to-Note)** | Enregistrez ou transcrivez de l'audio dans le Studio Vocal avec sous-titres en direct, révision de brouillon et modèles. | Gratuit · Pro | 💻 Bureau · 📱 Mobile* |
| **Source vers Note (Source-to-Note)** | Transformez vidéos YouTube, articles web, PDF et documents en notes Obsidian structurées et reliées. | Gratuit · Pro | 💻 Bureau · 📱 Mobile |
| **Santé du coffre (Vault Health)** | Auditez votre coffre pour détecter doublons sémantiques, notes orphelines, liens cassés, tags fragmentés et tâches oubliées — puis réparez-les par fusion IA en un clic. | Gratuit · Pro | 💻 Bureau · 📱 Mobile* |
| **Recherche Approfondie (Deep Research)** | Menez des recherches structurées multi-étapes dans votre coffre et sur le web avec plans modifiables, citations en ligne vérifiées et génération de rapports Markdown. | Gratuit · Pro | 💻 Bureau · 📱 Mobile* |
| **Note Quotidienne IA (Daily Note AI)** | Générez des briefings matinaux, bilans du soir et rétrospectives périodiques avec citations `[[wikilink]]`, suivi des tâches et synchronisation avec la Mémoire IA. | Gratuit · Pro | 💻 Bureau · 📱 Mobile |

<sub>\* <b>Notes de plateforme :</b> Les LLM locaux (Ollama, LM Studio), agents CLI de terminal, serveurs MCP externes et serveur HTTP MCP local, commandes shell, embeddings locaux hors ligne et Whisper STT local nécessitent la version Bureau. Sur Mobile, utilisez des LLM cloud, embeddings cloud (pour RAG, Smart Discovery, Santé du coffre & Recherche Approfondie) et STT cloud — ou capture différée synchronisée sur Bureau — pour Voix vers Note IA. L'autocomplétion fantôme est prise en charge sur Bureau et Tablette.</sub>

**Fournisseurs pris en charge :**
- **Cloud (BYOK) :** Google Gemini, OpenAI, Anthropic, Groq, OpenRouter et toute API compatible OpenAI
- **Local (Bureau) :** Ollama, LM Studio et serveurs locaux compatibles OpenAI
- **Agents CLI (Bureau) :** Claude Code, Antigravity, OpenCode, Codex

---

## Démarrage rapide

### Parcours 1 : Démarrer en 3 étapes (recommandé pour débuter)
1. Installez et activez Lumina — [**Ouvrir Lumina dans Obsidian**](obsidian://show-plugin?id=lumina)
2. Ouvrez les paramètres de Lumina et saisissez une **clé API gratuite** (ou connectez votre fournisseur préféré) :
   - [Obtenir une clé API Google Gemini (Gratuit)](https://aistudio.google.com/app/apikey)
   - [Obtenir une clé API Groq (Gratuit)](https://console.groq.com/keys)
3. Ouvrez n'importe quelle note et posez une question dans le panneau latéral droit. *(Sur Bureau, l'indexation RAG locale démarre automatiquement en arrière-plan.)*

### Parcours 2 : Workflows avancés (Agents CLI & Mode Agent)
1. Dans **Paramètres > Connexions et Modèles**, connectez un **Agent CLI** (`Claude Code`, `Antigravity`, `OpenCode`, `Codex`), un LLM local ou un modèle cloud.
2. Choisissez un agent CLI dans le panneau de chat (avec bascule **👁️ Lecture seule** / **✏️ Édition**) ou tapez `/mcp` pour activer le **Mode Agent**.
3. Donnez des consignes complexes, par exemple : *« Trouve toutes les notes de réunion de cette semaine et compile une note récapitulative des actions. »*

> **Vous avez une clé Lumina Pro ?** Saisissez-la dans **Paramètres > Divers et Extensions > Licence Lumina Pro** pour activer immédiatement toutes les fonctions Pro.

> [!IMPORTANT]
> **Confidentialité et sécurité**
> - **Stockage chiffré des clés :** Toutes les clés API et licences Lumina Pro ne sont jamais stockées en clair ; elles sont conservées localement de façon sécurisée via le `SecretStorage` intégré d'Obsidian.
> - **Hors ligne & Local-First :** Une fois activée, votre licence Lumina Pro fonctionne hors ligne jusqu'à 30 jours (avec revérification périodique en ligne). Avec les embeddings locaux et un LLM local, vos notes ne quittent jamais votre appareil.
> - **Sécurité du coffre (HITL) :** Les modifications de fichiers passent par une **revue Diff en ligne** avec sauvegarde automatique, et les actions sensibles (création, suppression, déplacement, commandes shell) exigent une validation via des **cartes d'approbation en ligne**.
> - **Réseau externe & zéro télémétrie :** Lumina ne collecte **aucune donnée d'analyse ni télémétrie**. Des requêtes externes ont lieu uniquement lorsque vous configurez des fournisseurs d'IA cloud, de recherche web ou de serveurs MCP externes, lors de la récupération d'URLs fournies explicitement dans Source vers Note (pages web / sous-titres et playlists YouTube) ou de pages web pendant la Recherche Approfondie (lorsque la portée Web est activée), lors du premier téléchargement de modèles locaux optionnels (embeddings locaux / Whisper local) sur ordinateur, ou lors de l'activation et la vérification périodique d'une licence **Lumina Pro** via Polar (`api.polar.sh`, réservé aux utilisateurs Pro — les utilisateurs gratuits ne contactent jamais Polar et le contenu des notes n'est jamais envoyé).

---

## Fonctionnalités détaillées (cliquer pour développer)

<details>
<summary><b>Chat Multi-LLM, Projets, Mémoire & Skills</b></summary>

- **Changement de modèle fluide :** Discutez avec des modèles cloud (Bureau & Mobile) ou des LLM locaux via Ollama / LM Studio (Bureau) depuis un panneau dédié.
- **Projets :** Regroupez notes, dossiers et instructions système propres à chaque projet pour garder un contexte pertinent.
- **Mémoire IA :** Conservez vos préférences et informations clés d'une session à l'autre.
- **Skills réutilisables :** Créez et invoquez des workflows Markdown adaptés à vos habitudes d'écriture, de recherche ou de code.
- **Contexte rapide :** Sélectionnez du texte dans l'éditeur et faites un clic droit pour l'envoyer directement dans le chat.
</details>

<details>
<summary><b>Intégration des Agents CLI de terminal — Bureau uniquement</b></summary>

- **Agents pris en charge :** Anthropic **Claude Code**, Google **Antigravity**, **OpenCode** et OpenAI **Codex**.
- **Bascule Lecture seule / Édition :** Passez en un clic entre **👁️ Lecture seule** (exploration sans modification) et **✏️ Mode Édition** depuis la barre du chat.
- **Visibilité en direct :** Suivez le raisonnement en blocs dépliables, l'avancement des outils en temps réel et ouvrez les fichiers modifiés via des badges cliquables.
- **Contexte & synchronisation externe :** Transmet automatiquement la note active et les pièces jointes au CLI, avec synchronisation MCP optionnelle pour vos sessions en terminal externe.
</details>

<details>
<summary><b>RAG sans configuration, Smart Discovery, Graphe Sémantique & Canvas</b></summary>

- **Embeddings locaux hors ligne (Bureau) :** Un modèle local multilingue indexe automatiquement votre coffre en arrière-plan et le synchronise en temps réel (`watch`). Sur Mobile, sélectionnez un modèle d'embeddings cloud dans les paramètres.
- **Smart Discovery :** Affiche les notes sémantiquement proches pendant que vous écrivez, signale les doublons potentiels et insère tags ou `[[liens]]` en un clic.
- **Graphe Sémantique & Canvas :** Explorez les liens de sens dans le Graphe Sémantique ou générez directement des tableaux Obsidian Canvas depuis vos notes et clusters.
</details>

<details>
<summary><b>IA en ligne dans l'éditeur (Actions Rapides, Barre de Prompt & Autocomplétion)</b></summary>

- **Actions Rapides :** Sélectionnez du texte pour résumer, traduire, corriger, expliquer ou lancer vos propres prompts sans quitter l'éditeur.
- **Barre de Prompt en ligne :** Ouvrez une barre au curseur pour réécrire, développer ou générer du texte avec aperçu Diff en ligne.
- **Autocomplétion fantôme :** Suggestions de rédaction contextuelles pendant la frappe *(Bureau & Tablette)*.
</details>

<details>
<summary><b>Mode Agent & MCP bidirectionnel</b></summary>

- **Workflows autonomes :** Activez le Mode Agent (`/mcp`) pour permettre à l'IA de rechercher, lire, organiser, modifier vos notes, gérer vos notes quotidiennes (y compris la lecture par plage de dates), chercher sur le web et exécuter des commandes shell sur Bureau.
- **Compatible LLM locaux :** Un parseur d'outils textuel dédié permet au mode agent de fonctionner aussi avec des modèles locaux.
- **MCP bidirectionnel *(Client externe & serveur HTTP local : Bureau uniquement)* :** Connectez des serveurs MCP externes (GitHub, bases de données, outils web) dans Obsidian ou exposez votre coffre à Claude Desktop et Cursor.
- **Garde-fous intégrés :** Revue Diff en ligne, cartes d'approbation HITL, sauvegardes automatiques et limites configurables protègent votre coffre.
- **Outils Pro d'Agent et MCP (24 outils) :** Avec Lumina Pro, vous n'avez même pas besoin d'ouvrir chaque studio — demandez simplement en langage naturel depuis le chat Lumina ou une app IA externe (Claude Code, Claude Desktop, Cursor), par ex. *« Rédige une rétrospective mensuelle à partir de mes notes quotidiennes du mois dernier »*, *« Lance une recherche approfondie sur ce sujet dans mon coffre et sur le web »*, *« Résume cette vidéo YouTube en une note »* ou *« Audite la santé du coffre, fusionne les doublons et corrige les liens cassés. »*
</details>

<details>
<summary><b>Comparateur de Modèles (Split Chat) — Gratuit · Pro</b></summary>

- **Gratuit (Base) :** Comparez côte à côte les réponses de **2 modèles** avec le même prompt et contexte.
- **Lumina Pro :** Jusqu'à **4 modèles simultanément**, vote anonyme **Blind Arena**, poursuite de la conversation à partir de la réponse retenue et export en rapport Markdown.
</details>

<details>
<summary><b>Studio par Lots (Batch Studio) — Gratuit · Pro</b></summary>

- **Gratuit (Base) :** Lancez des traitements IA par lots (tags, résumés, frontmatter, etc.) sur **jusqu'à 5 notes par exécution** avec aperçu Diff.
- **Lumina Pro :** Traitement de **tout le coffre**, **application en masse en un clic**, **prompts personnalisés** et **surveillance automatique de dossiers en arrière-plan** pour traiter automatiquement les nouvelles notes.
</details>

<details>
<summary><b>Voix vers Note IA (Voice-to-Note) — Gratuit · Pro</b></summary>

- **Gratuit (Base) :** Enregistrez, importez ou déposez un audio dans l'onglet **Studio Vocal** *(se poursuit dans une pastille flottante s'il est fermé)* avec **jusqu'à 5 min de transcription gratuite** *(les enregistrements plus longs sauvegardent tout l'audio en sécurité ; les fichiers >5 min nécessitent Pro)* et 3 modèles de base *(Dictée littérale, Note structurée, Journal quotidien)*. Inclut **sous-titres et notes en direct**, **révision de brouillon** *(lecteur horodaté, aperçu/édition, reformatage instantané)*, **3 cibles d'enregistrement** *(nouvelle note, Note Quotidienne ou note existante)* et Whisper local *(Bureau)* ou STT cloud *(file différée sur Mobile)*.
- **Lumina Pro :** Débloquez **transcription illimitée et fichiers audio longs**, modèles **Réunion / Cours** et **`.md` personnalisés du coffre**, **`[[wikilinks]]` automatiques** et **vocabulaire personnalisé**.
</details>

<details>
<summary><b>Source vers Note (Source-to-Note) — Gratuit · Pro</b></summary>

- **Gratuit (Base) :** Capturez des **vidéos YouTube** *(jusqu'à 15 min)*, **pages web** et **PDF** *(jusqu'à 10 pages, avec sélection de plage)* — synthétisez **jusqu'à 2 sources** par exécution avec 4 modèles intégrés *(Capture brute, Résumé IA, Notes de cours, Plan d'action)*, `[[wikilinks]]` déterministes, affinage rapide du brouillon et capture par bookmarklet navigateur ou URI `obsidian://lumina-capture`.
- **Lumina Pro :** Combinez **jusqu'à 10 sources** *(note synthétisée ou création par lots)*, traitez vidéos et PDF sans limite via **Map-Reduce**, importez **DOCX / EPUB / PPTX** et **playlists YouTube**, débloquez les modèles Pro *(Revue d'article, Comparaison multi-sources, Note atomique)* & **modèles `.md` personnalisés du coffre**, et reliez automatiquement vos notes via **suggestions RAG sémantiques & rétroliens MOC**.
</details>

<details>
<summary><b>Santé du coffre (Vault Health) — Gratuit · Pro</b></summary>

- **Gratuit (Base) :** Analysez votre coffre pour obtenir un **score de santé** sur 5 catégories — doublons sémantiques *(comparaison côte à côte)*, notes orphelines *(insertion individuelle de `[[wikilink]]`)*, liens cassés *(candidats locaux)*, tags fragmentés et frontmatter manquant *(avec aperçu Diff)*, et tâches ou notes de boîte de réception oubliées.
- **Lumina Pro :** Débloquez la **fusion intelligente par IA** des doublons *(avec migration automatique des rétroliens et archivage/corbeille)*, le **sauvetage groupé des notes orphelines** *(liens contextuels IA, regroupement en MOC et nettoyage en lot)*, la **correction en masse des liens cassés via RAG**, la **normalisation de tags**, la **migration de boîte de réception et les rapports de nettoyage IA**, ainsi que la **restauration en un clic** depuis l'historique.
</details>

<details>
<summary><b>Recherche Approfondie (Deep Research) — Gratuit · Pro</b></summary>

- **Gratuit (Base) :** Lancez une recherche **Quick** en un tour sur votre **coffre, le web ou en mode hybride** *(jusqu'à 3 sous-questions modifiables, jusqu'à 8 sources du coffre + 5 extraits web)* avec 2 modèles intégrés *(Note de synthèse, Rapport complet)*, filtrage par dossier, vérification déterministe des citations `[Ek]` *(suppression des citations inventées)*, bibliographie automatique, historique des sessions et annulation d'enregistrement en un clic.
- **Lumina Pro :** Débloquez l'**analyse des lacunes (Gap Analysis)** multi-tours **Standard** *(2 tours, jusqu'à 5 sous-questions)* et **Deep** *(3 tours, jusqu'à 8 sous-questions)*, jusqu'à **40 sources du coffre + 20 pages web extraites en texte intégral**, 3 modèles Pro spécialisés *(Matrice comparative, Revue de littérature, Mémo de décision)* et **modèles `.md` personnalisés du coffre**, encarts **conflits de sources et lacunes**, ainsi que les **rétroliens MOC automatiques**.
</details>

<details>
<summary><b>Note Quotidienne IA (Daily Note AI) — Gratuit · Pro</b></summary>

- **Gratuit (Base) :** Détecte automatiquement vos réglages **Daily Notes** ou **Periodic Notes** d'Obsidian. Générez des **Briefings matinaux** *(notes quotidiennes récentes, tâches reportées, notes récemment modifiées et Mémoire IA optionnelle)* et des **Bilans du soir** *(faits marquants, tâches terminées vs ouvertes et notes modifiées)* insérés en toute sécurité sous forme de callouts repliables avec ciblage de titre et annulation en un clic — plus des **Rétrospectives hebdomadaires IA (jusqu'à 7 jours)** avec citations `[[wikilink]]` vérifiées, détection des tâches récurrentes et synchronisation sélective avec la **Mémoire IA**.
- **Lumina Pro :** Débloquez les rétrospectives **mensuelles et sur période personnalisée (jusqu'à 90 jours)** *(avec **Map-Reduce** automatique par tranches de 7 jours pour les longues périodes)*, les **modèles `.md` personnalisés du coffre** pour briefings, bilans et rétrospectives *(avec modèles de démarrage en un clic)*, ainsi que la lecture jusqu'à **90 jours** et l'automatisation des briefings/rétrospectives via MCP.
</details>

---

## Lumina Pro

Toutes les fonctionnalités principales de Lumina restent gratuites pour toujours, et les sept workflows ci-dessous sont aussi accessibles en mode de base gratuit. Passez à **Lumina Pro** (**achat unique**, jusqu'à 30 jours hors ligne entre deux vérifications en ligne) pour débloquer le traitement à l'échelle du coffre et l'automatisation avancée, tout en gardant vos propres clés API ou modèles locaux.

| Fonctionnalité | Gratuit (Base) | Lumina Pro (Licence à achat unique) |
| :--- | :--- | :--- |
| **Comparateur de Modèles (Split Chat)** | Comparaison côte à côte de 2 modèles | Jusqu'à **4 modèles**, vote Blind Arena, poursuite depuis la réponse choisie & export Markdown |
| **Studio par Lots** | Traitement par lots jusqu'à 5 notes par exécution | **Traitement de tout le coffre**, application en un clic, prompts personnalisés & surveillance automatique de dossiers |
| **Voix vers Note IA** | Jusqu'à 5 min de transcription gratuite *(l'audio complet reste sauvegardé au-delà)*, 3 modèles de base *(Littérale, Structurée, Journal quotidien)* & révision de brouillon | **Transcription illimitée & fichiers longs**, modèles Réunion / Cours & `.md` personnalisés, `[[wikilinks]]` automatiques & vocabulaire personnalisé |
| **Source vers Note** | Jusqu'à 2 sources (YouTube ≤15 min, web, PDF ≤10 p.) & 4 modèles de base | Jusqu'à **10 sources** (synthèse ou lot), **Map-Reduce** illimité, **DOCX/EPUB/PPTX** & playlists YouTube, modèles Pro & `.md` personnalisés, RAG sémantique & liens MOC |
| **Santé du coffre** | Score de santé & analyse complète sur 5 catégories (doublons, orphelines, liens cassés, tags/méta, tâches oubliées) | **Fusion intelligente IA** (migration des rétroliens), correction en masse des liens & tags, sauvetage d'orphelines, rapports de nettoyage IA & restauration en un clic |
| **Recherche Approfondie** | Recherche Quick 1 tour (≤3 sous-questions, ≤8 notes + 5 extraits web), 2 modèles de base & vérification des citations | Analyse des lacunes multi-tours **Standard & Deep** (≤8 sous-questions), jusqu'à **40 notes + 20 pages web complètes**, modèles Pro & `.md` personnalisés, encarts conflits/lacunes & rétroliens MOC |
| **Note Quotidienne IA** | Briefing matinal, bilan du soir, rétrospective hebdomadaire (≤7 jours), sync Mémoire IA & annulation | Rétrospectives **mensuelles et personnalisées (≤90 jours)** avec **Map-Reduce**, plus **modèles `.md` personnalisés** pour briefings & rétrospectives |
| **Automatisation Agent & MCP externe** | Outils MCP de base (lecture/écriture, recherche, RAG & notes quotidiennes, dont plage ≤7 jours) | **Exécutez 24 outils Pro en langage naturel depuis le chat ou des apps IA externes (Claude Code, Claude Desktop, Cursor)** — recherche approfondie, briefings quotidiens & rétrospectives, capture de sources, transcription audio, audit & réparation du coffre, file par lots et export Canvas sémantique *(avec approbation & restauration)* |

<p align="left">
  <a href="https://buy.polar.sh/polar_cl_sItwiVKWVsHP1zSy5TCMLFbrf6XN7tY7IpogO15xW2n"><img src="https://img.shields.io/badge/%E2%9C%A6%20Get%20Lumina%20Pro-One--Time%20License-7C3AED?style=for-the-badge" alt="Obtenir Lumina Pro" /></a>
</p>

Tarif Early Bird : **$19 en achat unique** *(tarif normal prévu : $29 · sans abonnement)*.

---

## Mode débogage et signalement de bugs

Activez les **Paramètres avancés** puis le **Mode débogage** dans **Paramètres > Divers et Extensions** pour consulter les journaux internes du plugin.

Pour signaler un problème, merci d'inclure :
- **Votre système d'exploitation** (Windows, macOS, Linux, iOS ou Android)
- **Fournisseur IA & modèle** (ex. OpenAI / gpt-4o, Ollama / llama3)
- **Le journal d'erreur copié ou téléchargé** depuis le Mode débogage *(pensez à retirer toute donnée personnelle ou sensible avant publication)*

👉 **[Signaler un bug (GitHub Issues)](https://github.com/lumina-apps/obsidian-lumina/issues)**

---

## Soutien et communauté

Lumina est un projet open source activement développé et maintenu. Si Lumina améliore votre quotidien sur Obsidian, laisser une étoile ou sponsoriser le développement sur GitHub aide à faire grandir le projet !

<p align="left">
  <a href="https://github.com/sponsors/lumina-apps"><img src="https://img.shields.io/badge/GitHub%20Sponsors-Sponsor-EA4AAA?style=for-the-badge&logo=githubsponsors&logoColor=white" alt="GitHub Sponsors" /></a>
  <a href="https://github.com/lumina-apps/obsidian-lumina"><img src="https://img.shields.io/github/stars/lumina-apps/obsidian-lumina?style=for-the-badge&logo=github&color=yellow" alt="GitHub Stars" /></a>
</p>
