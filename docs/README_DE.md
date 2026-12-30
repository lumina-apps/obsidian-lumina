# Lumina: All-in-One KI-Assistent (RAG + MCP + CLI-Agenten)

**`Lumina` ist ein All-in-One-KI-Assistent für Obsidian, der deinen Vault in einen vollständigen KI-Arbeitsbereich verwandelt — mit Multi-LLM-Chat (Cloud & Lokal), Terminal-CLI-Agenten, Zero-Config-RAG, Inline-Editor-KI, autonomen Agenten und bidirektionalem MCP.**

> **✨ Kern-KI-Funktionen — 100 % kostenlos** — Chat, RAG, Smart Discovery, Inline-KI, Agentenmodus, MCP und CLI-Agenten sind mit deinen eigenen API-Schlüsseln oder lokalen LLMs vollständig kostenlos nutzbar.
>
> **⚡ Optionales Lumina Pro** — Modellvergleich, Batch-Studio, KI-Sprache zu Notiz, Quelle zu Notiz, Vault-Gesundheit, Deep Research und Tagesnotiz KI sind in der Basisversion ebenfalls kostenlos nutzbar; eine einmalige Pro-Lizenz schaltet Vault-weite Verarbeitung, mehrstufige Recherche & Rückblicke, erweiterte Automatisierung und Pro-Agent-/MCP-Tools frei.

<p align="center">
  <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/README.md">English</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_KO.md">한국어</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_JA.md">日本語</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_ZH.md">简体中文</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_ZH_TW.md">繁體中文</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_ES.md">Español</a> | <b>Deutsch</b> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_FR.md">Français</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_PT.md">Português</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_RU.md">Русский</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_IT.md">Italiano</a>
</p>

<p align="center">
  <a href="obsidian://show-plugin?id=lumina"><img src="https://img.shields.io/badge/dynamic/json?logo=obsidian&logoColor=white&color=7C3AED&label=Obsidian%20Downloads&query=%24%5B%22lumina%22%5D.downloads&url=https%3A%2F%2Fraw.githubusercontent.com%2Fobsidianmd%2Fobsidian-releases%2Fmaster%2Fcommunity-plugin-stats.json&style=for-the-badge" alt="Obsidian Downloads" /></a>
  <a href="https://github.com/lumina-apps/obsidian-lumina/releases"><img src="https://img.shields.io/github/v/release/lumina-apps/obsidian-lumina?style=for-the-badge&logo=github&color=2563EB" alt="Latest Release" /></a>
  <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/LICENSE"><img src="https://img.shields.io/github/license/lumina-apps/obsidian-lumina?style=for-the-badge&color=059669" alt="License" /></a>
</p>

![Lumina Demo](readme.gif)

---

## Funktionen auf einen Blick

| Funktion | Beschreibung | Plan | Plattform |
| :--- | :--- | :---: | :---: |
| **Multi-LLM-Chat** | Kontextbewusster Seitenleisten-Chat mit Cloud- und lokalen LLMs, multimodalen Anhängen und Notiz-Staging. | Kostenlos | 💻 Desktop · 📱 Mobil* |
| **Terminal-CLI-Agenten** | Führe Claude Code, Antigravity, OpenCode oder Codex direkt in Obsidian mit Lese-/Bearbeitungs-Toggle und Live-Thinking-Stream aus. | Kostenlos | 💻 Nur Desktop |
| **Zero-Config-RAG & Smart Discovery** | Automatische Vault-Indexierung, semantische Suche, Duplikat-Warnungen sowie Ein-Klick-Tags und verwandte Links. | Kostenlos | 💻 Desktop · 📱 Mobil* |
| **Inline-Editor-KI** | Text markieren für Schnellaktionen (Zusammenfassen, Übersetzen, Korrekturlesen), Inline-Prompt-Leiste und Ghost-Text-Vervollständigung. | Kostenlos | 💻 Desktop · 📱 Mobil* |
| **Smart-Agent-Modus & MCP** | Autonomes Lesen/Bearbeiten von Notizen, Daily Notes, Websuche und bidirektionales MCP mit Inline-Diff & Genehmigungskarten. | Kostenlos | 💻 Desktop · 📱 Mobil* |
| **KI-Speicher, Skills & Projekte** | Sitzungsübergreifendes Gedächtnis, wiederverwendbare Markdown-Skills sowie projektbezogene Anweisungen und Ordner. | Kostenlos | 💻 Desktop · 📱 Mobil |
| **Semantischer Graph & Canvas** | Entdecke thematische Notiz-Cluster in der semantischen Graph-Ansicht und exportiere Notizen direkt nach Obsidian Canvas. | Kostenlos | 💻 Desktop · 📱 Mobil |
| **Modellvergleich (Split Chat)** | Vergleiche Antworten mehrerer KI-Modelle nebeneinander und bewerte sie per Blind-Arena-Abstimmung. | Kostenlos · Pro | 💻 Desktop · 📱 Mobil |
| **Batch-Studio** | Massenverarbeitung für Notizen — Tagging, Zusammenfassungen, Frontmatter-Bereinigung und automatische Ordner-Überwachung. | Kostenlos · Pro | 💻 Desktop · 📱 Mobil |
| **KI-Sprache zu Notiz (Voice-to-Note)** | Sprache aufnehmen oder Audiodateien im Sprachstudio mit Live-Untertiteln, Entwurfsprüfung und Vorlagen in Notizen verwandeln. | Kostenlos · Pro | 💻 Desktop · 📱 Mobil* |
| **Quelle zu Notiz (Source-to-Note)** | YouTube-Videos, Webartikel, PDFs und Dokumente in strukturierte, verknüpfte Obsidian-Notizen verwandeln. | Kostenlos · Pro | 💻 Desktop · 📱 Mobil |
| **Vault-Gesundheit (Vault Health)** | Prüfe deinen Vault auf semantische Duplikate, verwaiste Notizen, defekte Links, fragmentierte Tags und liegengebliebene Aufgaben — und bereinige sie mit KI-Zusammenführung und Ein-Klick-Fixes. | Kostenlos · Pro | 💻 Desktop · 📱 Mobil* |
| **Deep Research** | Führe strukturierte mehrstufige Recherchen in deinem Vault und im Web durch — mit bearbeitbaren Plänen, verifizierten Inline-Quellenangaben und Markdown-Berichten. | Kostenlos · Pro | 💻 Desktop · 📱 Mobil* |
| **Tagesnotiz KI (Daily Note AI)** | Erstelle KI-Morgenbriefings, Abendrückblicke sowie Wochen- und Monatsrückblicke mit `[[Wikilink]]`-Quellen, Aufgaben-Tracking und KI-Speicher-Sync. | Kostenlos · Pro | 💻 Desktop · 📱 Mobil |

<sub>\* <b>Plattformhinweise:</b> Lokale LLMs (Ollama, LM Studio), Terminal-CLI-Agenten, externe MCP-Server & lokaler HTTP-MCP-Server, Shell-Ausführung, lokale Offline-Embeddings und lokales Whisper-STT erfordern die Desktop-App. Auf Mobilgeräten werden Cloud-LLMs, Cloud-Embeddings (für RAG, Smart Discovery, Vault-Gesundheit & Deep Research) und Cloud-STT — oder verzögerte Erfassung mit Desktop-Synchronisierung — für KI-Sprache zu Notiz unterstützt. Ghost-Text-Vervollständigung funktioniert auf Desktop und Tablet.</sub>

**Unterstützte Anbieter:**
- **Cloud (BYOK):** Google Gemini, OpenAI, Anthropic, Groq, OpenRouter sowie jede OpenAI-kompatible API
- **Lokal (Desktop):** Ollama, LM Studio und lokale OpenAI-kompatible Server
- **CLI-Agenten (Desktop):** Claude Code, Antigravity, OpenCode, Codex

---

## Schnellstart

### Track 1: In 3 Schritten loslegen (empfohlen für Einsteiger)
1. Lumina installieren und aktivieren — [**Lumina in Obsidian öffnen**](obsidian://show-plugin?id=lumina)
2. Öffne die Lumina-Einstellungen und gib einen **kostenlosen API-Schlüssel** ein (oder verbinde deinen bevorzugten Anbieter):
   - [Google Gemini API-Schlüssel holen (Kostenlos)](https://aistudio.google.com/app/apikey)
   - [Groq API-Schlüssel holen (Kostenlos)](https://console.groq.com/keys)
3. Öffne eine beliebige Notiz und stelle Lumina im rechten Seitenbereich eine Frage. *(Auf dem Desktop startet die lokale RAG-Indexierung automatisch im Hintergrund.)*

### Track 2: Power-Workflows (CLI-Agenten & Smart-Agent-Modus)
1. Verbinde unter **Einstellungen > Dienste & Modelle** einen **Terminal-CLI-Agenten** (`Claude Code`, `Antigravity`, `OpenCode`, `Codex`), ein lokales LLM oder ein Cloud-Modell.
2. Wähle im Chat-Panel einen CLI-Agenten (mit **👁️ Nur-Lesen** / **✏️ Bearbeiten**-Umschalter) oder tippe `/mcp`, um den **Smart-Agent-Modus** einzuschalten.
3. Gib mehrstufige Aufgaben wie: *"Finde alle Besprechungsnotizen dieser Woche und erstelle eine Zusammenfassung mit Aufgaben."*

> **Du hast bereits einen Lumina Pro-Schlüssel?** Gib ihn unter **Einstellungen > Sonstiges & Extras > Lumina Pro-Lizenz** ein, um alle Pro-Funktionen sofort freizuschalten.

> [!IMPORTANT]
> **Datenschutz & Sicherheit**
> - **Verschlüsselte Schlüsselspeicherung:** Alle API-Schlüssel und Lumina Pro-Lizenzschlüssel werden niemals im Klartext gespeichert, sondern lokal über Obsidians integriertes `SecretStorage` geschützt.
> - **Offline & Local-First:** Einmal aktiviert funktioniert deine Lumina Pro-Lizenz bis zu 30 Tage offline (mit regelmäßiger Online-Überprüfung). Mit lokalen Embeddings und lokalen LLMs verlassen deine Notizen niemals dein Gerät.
> - **Vault-Sicherheit (HITL):** Dateiänderungen erfordern eine **Inline-Diff-Prüfung** im Editor inklusive automatischer Backups; sensible Aktionen (Erstellen, Löschen, Verschieben, Shell-Befehle) müssen über **Inline-Genehmigungskarten** bestätigt werden.
> - **Externe Netzwerkverbindungen & keine Telemetrie:** Lumina erhebt **keine Analysen oder Telemetrie**. Externe Anfragen erfolgen nur bei selbst konfigurierten Cloud-KI-, Websuche- oder externen MCP-Anbietern, beim Abrufen von URLs, die du explizit in Quelle zu Notiz angibst (Webseiten / YouTube-Untertitel & Playlists), oder beim Abrufen von Webseiten während Deep Research (wenn der Web-Bereich aktiviert ist), beim einmaligen Download optionaler On-Device-Modelle (lokale Embeddings / lokales Whisper) auf dem Desktop sowie bei Aktivierung und regelmäßiger Prüfung eines **Lumina Pro**-Lizenzschlüssels über Polar (`api.polar.sh`, nur für Pro-Nutzer — kostenlose Nutzer kontaktieren Polar nicht, und Notizinhalte werden niemals übertragen).

---

## Detaillierte Funktionen (zum Aufklappen klicken)

<details>
<summary><b>Multi-LLM-Chat, Projekte, Speicher & Skills</b></summary>

- **Flexibler Modellwechsel:** Chatte im dedizierten Seitenpanel mit Cloud-Modellen (Desktop & Mobil) oder lokalen LLMs über Ollama / LM Studio (Desktop).
- **Projekte:** Bündle Notizen, Ordner und eigene System-Prompts pro Projekt für fokussierten Kontext.
- **KI-Speicher:** Speichere Präferenzen und wichtige Fakten sitzungsübergreifend.
- **Wiederverwendbare Skills:** Definiere und nutze Markdown-basierte Workflows für Schreiben, Recherche oder Programmierung.
- **Schneller Kontext:** Markiere Text im Editor und sende ihn per Rechtsklick direkt an den Chat.
</details>

<details>
<summary><b>Terminal-CLI-Agenten — Nur Desktop</b></summary>

- **Unterstützte Agenten:** Anthropic **Claude Code**, Google **Antigravity**, **OpenCode** und OpenAI **Codex**.
- **Nur-Lesen / Bearbeiten:** Wechsle direkt in der Chat-Leiste zwischen **👁️ Nur-Lesen** (sicheres Analysieren ohne Dateiänderungen) und **✏️ Bearbeiten**.
- **Echtzeit-Transparenz:** Verfolge einklappbare Denkprozesse im Stream, den aktuellen Tool-Status und anklickbare Badges für geänderte Dateien.
- **Vault-Kontext & externe Synchronisierung:** Übergibt automatisch aktive Notizen und Anhänge an den CLI-Agenten und synchronisiert optional MCP-Konfigurationen für externe Terminals.
</details>

<details>
<summary><b>Zero-Config-RAG, Smart Discovery, Semantischer Graph & Canvas</b></summary>

- **Lokale Offline-Embeddings (Desktop):** Das integrierte mehrsprachige lokale Embedding-Modell indexiert deinen Vault automatisch im Hintergrund und synchronisiert in Echtzeit (`watch`). Auf Mobilgeräten kannst du RAG über ein Cloud-Embedding-Modell aktivieren.
- **Smart Discovery:** Zeigt beim Schreiben semantisch ähnliche Notizen an, warnt vor möglichen Duplikaten und fügt empfohlene Tags oder `[[Wikilinks]]` mit einem Klick ein.
- **Semantischer Graph & Canvas:** Visualisiere inhaltliche Zusammenhänge im semantischen Graphen oder exportiere Notizen und Cluster direkt als Obsidian Canvas.
</details>

<details>
<summary><b>Inline-Editor-KI (Schnellaktionen, Prompt-Leiste & Autovervollständigung)</b></summary>

- **Schnellaktionen:** Markierten Text direkt im Editor zusammenfassen, übersetzen, korrigieren, erklären oder mit eigenen Prompts bearbeiten.
- **Inline-Prompt-Leiste:** Öffne direkt am Cursor eine Prompt-Leiste zum Umschreiben, Erweitern oder Generieren mit Inline-Diff-Vorschau.
- **Ghost-Text-Autovervollständigung:** Kontextbezogene Schreibvorschläge während des Tippens *(Desktop & Tablet)*.
</details>

<details>
<summary><b>Smart-Agent-Modus & bidirektionales MCP</b></summary>

- **Autonome Vault-Workflows:** Aktiviere den Agentenmodus (`/mcp`), damit die KI Notizen sucht, liest, bearbeitet, Daily Notes verwaltet (inklusive Abfrage von Tagesnotizen nach Datumsbereich), im Web sucht und am Desktop Shell-Befehle ausführt.
- **Auch mit lokalen LLMs:** Ein dedizierter textbasierter Tool-Parser sorgt dafür, dass der Agent auch mit lokalen Modellen zuverlässig läuft.
- **Bidirektionales MCP *(Externer Client & lokaler HTTP-Server: nur Desktop)*:** Verbinde externe MCP-Server (GitHub, Datenbanken, Web-Tools) in Obsidian oder mache deinen Vault für Claude Desktop und Cursor zugänglich.
- **Integrierte Sicherheitsnetze:** Inline-Diff-Prüfung, HITL-Genehmigungskarten, automatische Backups und anpassbare Aufrufgrenzen schützen deinen Vault.
- **Lumina Pro Agent- & MCP-Tools (24 Tools):** Mit Lumina Pro musst du nicht einmal das jeweilige Studio öffnen — frage einfach in natürlicher Sprache im Lumina-Chat oder in externen KI-Apps (Claude Code, Claude Desktop, Cursor), z. B. *„Erstelle einen Monatsrückblick aus meinen Tagesnotizen des letzten Monats“*, *„Starte ein Deep Research zu diesem Thema in meinem Vault und im Web“*, *„Fasse dieses YouTube-Video als Notiz zusammen“* oder *„Prüfe die Vault-Gesundheit, führe Duplikate zusammen und repariere defekte Links.“*
</details>

<details>
<summary><b>Modellvergleich (Split Chat) — Kostenlos · Pro</b></summary>

- **Kostenlos (Basis):** Vergleiche Antworten von **2 Modellen** nebeneinander mit identischem Prompt und Vault-Kontext.
- **Lumina Pro:** Erweitere auf **bis zu 4 Modelle gleichzeitig**, **Blind-Arena-Abstimmung**, Fortsetzen des Chats aus der gewählten Antwort sowie Export als Markdown-Bericht.
</details>

<details>
<summary><b>Batch-Studio — Kostenlos · Pro</b></summary>

- **Kostenlos (Basis):** Führe KI-Stapelverarbeitungen (Tagging, Zusammenfassen, Frontmatter usw.) für **bis zu 5 Notizen pro Durchlauf** mit Diff-Vorschau aus.
- **Lumina Pro:** Verarbeitung des **gesamten Vaults**, **Ein-Klick-Massenübernahme**, **eigene Batch-Prompts** und **automatische Ordnerüberwachung im Hintergrund** für neue Notizen.
</details>

<details>
<summary><b>KI-Sprache zu Notiz (Voice-to-Note) — Kostenlos · Pro</b></summary>

- **Kostenlos (Basis):** Im dedizierten **Sprachstudio**-Tab aufnehmen, hochladen oder per Drag-&-Drop ablegen *(läuft beim Schließen im schwebenden Widget weiter)* — mit **bis zu 5 Min. kostenloser Transkription** *(längere Aufnahmen sichern das vollständige Audio weiter im Vault; Audiodateien >5 Min. erfordern Pro)* und 3 Basisvorlagen *(Wortgetreues Diktat, Strukturierte Notiz, Tagesjournal)*. Inkl. **Live-Untertitel** & Live-Notizen, **Entwurfsprüfung** *(Zeitstempel-Player, Vorschau/Bearbeiten, Vorlagen-Neuformatierung)*, **3 Speicherzielen** *(neue, Tages- oder bestehende Notiz)* sowie lokalem Whisper *(Desktop)* oder Cloud-STT *(mobile Sync-Warteschlange)*.
- **Lumina Pro:** **Unbegrenzte Transkription & lange Audiodateien**, **Meeting-/Vorlesungs-** und **eigene Vault-`.md`-Vorlagen**, automatische **`[[Wikilinks]]`** und ein **eigenes Fachwörterbuch**.
</details>

<details>
<summary><b>Quelle zu Notiz (Source-to-Note) — Kostenlos · Pro</b></summary>

- **Kostenlos (Basis):** Erfasse **YouTube-Videos** *(bis 15 Min.)*, **Webseiten** und **PDFs** *(bis 10 Seiten, mit Seitenbereichsauswahl)* — kombiniere **bis zu 2 Quellen** pro Durchlauf mit 4 integrierten Vorlagen *(Roh-Clipping, KI-Zusammenfassung, Vorlesungsnotizen, Aktionsplan)*, deterministischen `[[Wikilinks]]`, schneller Entwurfs-Nachbearbeitung sowie Browser-Bookmarklet / `obsidian://lumina-capture`-URI.
- **Lumina Pro:** Kombiniere **bis zu 10 Quellen** *(zusammengeführt oder als Stapel einzelner Notizen)*, verarbeite unbegrenzt lange Videos & PDFs per **Map-Reduce**, importiere **DOCX / EPUB / PPTX** und **YouTube-Playlists**, nutze Pro-Vorlagen *(Paper-Review, Multi-Quellen-Vergleich, Atomare Notiz)* & **eigene Vault-`.md`-Vorlagen** und verknüpfe Notizen automatisch via **semantischem RAG & MOC-Backlinks**.
</details>

<details>
<summary><b>Vault-Gesundheit (Vault Health) — Kostenlos · Pro</b></summary>

- **Kostenlos (Basis):** Scanne deinen Vault für einen **Vault-Gesundheitswert** in 5 Kategorien — semantische Duplikate *(Direktvergleich nebeneinander)*, verwaiste Notizen *(inkl. einzelner `[[Wikilink]]`-Einfügung)*, defekte Links *(lokale Kandidatensuche)*, fragmentierte Tags & fehlendes Frontmatter *(mit Diff-Vorschau)* sowie liegengebliebene Aufgaben & Inbox-Notizen.
- **Lumina Pro:** Schaltet **KI-Smart-Merge** für Duplikate *(mit automatischer Backlink-Migration und Archiv/Papierkorb)*, **Massenrettung verwaister Notizen** *(kontextuelle KI-Verlinkung, MOC-Bündelung & Massenbereinigung)*, **RAG-gestützte Massenreparatur defekter Links**, **Tag-Normalisierung**, **Inbox-Migration & KI-Bereinigungsberichte** sowie **Ein-Klick-Rollback** aus dem Verlauf frei.
</details>

<details>
<summary><b>Deep Research — Kostenlos · Pro</b></summary>

- **Kostenlos (Basis):** Führe **Quick**-Einzelrunden-Recherchen in den Bereichen **Vault, Web oder Hybrid** durch *(bis zu 3 bearbeitbare Teilfragen, bis zu 8 Vault-Quellen + 5 Web-Snippets)* mit 2 integrierten Vorlagen *(Executive Briefing, Umfassender Bericht)*, Ordnerfilterung, deterministischer `[Ek]`-Quellenprüfung *(entfernt halluzinierte Zitate)*, automatischem Literaturverzeichnis, gespeicherter Sitzungshistorie und Ein-Klick-Rückgängigmachen beim Speichern.
- **Lumina Pro:** Schaltet mehrstufige **Gap-Analyse** in **Standard** *(2 Runden, bis zu 5 Teilfragen)* und **Deep** *(3 Runden, bis zu 8 Teilfragen)* frei — bis zu **40 Vault-Quellen + 20 Webseiten mit Volltextextraktion**, 3 spezialisierte Pro-Vorlagen *(Vergleichsmatrix, Literaturüberblick, Entscheidungsmemo)* & **eigene Vault-`.md`-Vorlagen**, **Quellenkonflikt- & Wissenslücken-Callouts** sowie automatische **MOC-Backlinks**.
</details>

<details>
<summary><b>Tagesnotiz KI (Daily Note AI) — Kostenlos · Pro</b></summary>

- **Kostenlos (Basis):** Erkennt automatisch deine Obsidian-**Daily Notes**- oder **Periodic Notes**-Einstellungen. Erstelle **KI-Morgenbriefings** *(aus aktuellen Tagesnotizen, offenen Aufgaben, kürzlich geänderten Notizen & optionalem KI-Speicher)* und **Abendrückblicke** *(Tageshighlights, erledigte vs. offene Aufgaben & geänderte Notizen)* sicher als einklappbare Callouts mit Überschriften-Ziel und Ein-Klick-Undo — plus **wöchentliche KI-Rückblicke (bis zu 7 Tage)** mit verifizierten `[[Wikilink]]`-Quellen, Erkennung wiederkehrender offener Aufgaben und selektivem **KI-Speicher-Sync**.
- **Lumina Pro:** Schaltet **Monats- und benutzerdefinierte Rückblicke (bis zu 90 Tage)** *(mit automatischem 7-Tage-Chunk-**Map-Reduce** für lange Zeiträume)*, **eigene Vault-`.md`-Vorlagen** für Briefings, Abendrückblicke und Rückblicke *(inkl. Ein-Klick-Startvorlagen)* sowie **90-Tage-Tagesnotiz-Abfragen** und automatisierte Briefings/Rückblicke per MCP frei.
</details>

---

## Lumina Pro

Alle Kernfunktionen von Lumina bleiben dauerhaft kostenlos, und auch die folgenden sieben Werkzeuge lassen sich kostenlos in der Basisversion nutzen. Mit **Lumina Pro** (**einmaliger Kauf**, bis zu 30 Tage offline zwischen Online-Prüfungen) schaltest du die Verarbeitung für den gesamten Vault und erweiterte Automatisierung frei — weiterhin mit deinen eigenen API-Schlüsseln oder lokalen Modellen.

| Funktion | Kostenlos (Basis) | Lumina Pro (Einmalige Lizenz) |
| :--- | :--- | :--- |
| **Modellvergleich (Split Chat)** | Direktvergleich von 2 Modellen | Bis zu **4 Modelle**, Blind-Arena-Abstimmung, Gewinner-Antwort fortsetzen & Markdown-Bericht |
| **Batch-Studio** | Stapelverarbeitung bis zu 5 Notizen pro Durchlauf | **Gesamter Vault**, Ein-Klick-Massenübernahme, eigene Prompts & automatische Ordnerüberwachung |
| **KI-Sprache zu Notiz** | Bis 5 Min. kostenlose Transkription *(>5 Min. sichern das volle Audio weiter)*, 3 Basisvorlagen *(Wörtlich, Strukturiert, Tagesjournal)* & Sprachstudio-Entwurfsprüfung | **Unbegrenzte Transkription & lange Audiodateien**, Meeting-/Vorlesungs- & eigene `.md`-Vorlagen, automatische `[[Wikilinks]]` & eigenes Wörterbuch |
| **Quelle zu Notiz** | Bis zu 2 Quellen (YouTube ≤15 Min., Web, PDF ≤10 S.) & 4 Basisvorlagen | Bis zu **10 Quellen** (Synthese oder Stapel), unbegrenztes **Map-Reduce**, **DOCX/EPUB/PPTX** & YouTube-Playlists, Pro- & eigene `.md`-Vorlagen, semantisches RAG & MOC-Links |
| **Vault-Gesundheit** | Gesundheitswert & vollständiger 5-Kategorien-Scan (Duplikate, Verwaiste, defekte Links, Tags/Meta, alte Aufgaben) | **KI-Smart-Merge** (mit Backlink-Migration), Link- & Tag-Massenreparatur, Rettung verwaister Notizen, KI-Bereinigungsberichte & Ein-Klick-Rollback |
| **Deep Research** | Quick-Einzelrunde (≤3 Teilfragen, ≤8 Vault- + 5 Web-Snippets), 2 Basisvorlagen & Zitatprüfung | Mehrstufige **Standard- & Deep**-Gap-Analyse (≤8 Teilfragen), bis zu **40 Vault- + 20 Web-Volltextquellen**, Pro- & eigene `.md`-Vorlagen, Konflikt-/Lücken-Callouts & MOC-Backlinks |
| **Tagesnotiz KI** | Morgenbriefing, Abendrückblick, Wochenrückblick (≤7 Tage), KI-Speicher-Sync & Undo | **Monats- & benutzerdefinierte Rückblicke (≤90 Tage)** mit **Map-Reduce** sowie **eigene Vault-`.md`-Vorlagen** für Briefings & Rückblicke |
| **Agent- & externe MCP-Automatisierung** | Basis-MCP-Tools für Lesen/Schreiben, Suche, RAG & tägliche Notizen (inkl. ≤7-Tage-Zeitraum) | **24 Pro-Workflow-Tools per natürlicher Sprache im Chat oder über externe KI-Apps (Claude Code, Claude Desktop, Cursor) ausführen** — Deep Research, Tagesbriefings & Rückblicke, Quelle zu Notiz, Audio-Transkription, Vault-Gesundheitsprüfung & -Reparatur, Batch-Warteschlange und semantischer Canvas-Export *(mit Genehmigung & Rollback)* |

<p align="left">
  <a href="https://buy.polar.sh/polar_cl_sItwiVKWVsHP1zSy5TCMLFbrf6XN7tY7IpogO15xW2n"><img src="https://img.shields.io/badge/%E2%9C%A6%20Get%20Lumina%20Pro-One--Time%20License-7C3AED?style=for-the-badge" alt="Lumina Pro kaufen" /></a>
</p>

Early-Bird-Preis: **$19 einmalig** *(geplanter regulärer Preis: $29 · kein Abo)*.

---

## Debug-Modus & Fehlerberichte

Aktiviere unter **Einstellungen > Sonstiges & Extras** die **Erweiterten Einstellungen** und schalte den **Debug-Modus** ein, um interne Plugin-Protokolle einzusehen.

Bitte gib bei Fehlerberichten folgende 3 Infos an:
- **Betriebssystem** (Windows, macOS, Linux, iOS oder Android)
- **KI-Anbieter & Modell** (z. B. OpenAI / gpt-4o, Ollama / llama3)
- **Kopiertes oder heruntergeladenes Fehlerprotokoll** aus dem Debug-Modus *(bitte vorher persönliche/sensible Notizinhalte entfernen)*

👉 **[Fehler melden (GitHub Issues)](https://github.com/lumina-apps/obsidian-lumina/issues)**

---

## Unterstützung & Community

Lumina ist ein aktiv gepflegtes Open-Source-Projekt. Wenn Lumina deinen Workflow verbessert, hilft ein GitHub-Star oder ein Sponsoring über GitHub Sponsors dabei, das Projekt weiter auszubauen!

<p align="left">
  <a href="https://github.com/sponsors/lumina-apps"><img src="https://img.shields.io/badge/GitHub%20Sponsors-Sponsor-EA4AAA?style=for-the-badge&logo=githubsponsors&logoColor=white" alt="GitHub Sponsors" /></a>
  <a href="https://github.com/lumina-apps/obsidian-lumina"><img src="https://img.shields.io/github/stars/lumina-apps/obsidian-lumina?style=for-the-badge&logo=github&color=yellow" alt="GitHub Stars" /></a>
</p>
