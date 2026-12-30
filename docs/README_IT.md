# Lumina: Assistente IA Tutto-in-Uno (RAG + MCP + Agenti CLI)

**`Lumina` è un plugin assistente IA tutto-in-uno per Obsidian che trasforma il tuo vault in uno spazio di lavoro IA completo — unendo chat multi-LLM (Cloud e Locale), agenti CLI da terminale, RAG senza configurazione, IA inline nell'editor, agenti autonomi e MCP bidirezionale.**

> **✨ Funzioni IA principali — 100% gratuite** — Chat, RAG, Smart Discovery, IA inline, Modalità Agente, MCP e agenti CLI sono completamente gratuiti con le tue chiavi API o LLM locali.
>
> **⚡ Lumina Pro opzionale** — Confronto Modelli, Batch Studio, Voce in Nota IA, Fonte in Nota, Salute del vault, Ricerca Approfondita e Nota Giornaliera IA sono utilizzabili gratuitamente anche in modalità base; una licenza Pro a pagamento unico sblocca elaborazione su tutto il vault, ricerca multi-round e riepiloghi periodici, automazione avanzata e strumenti Pro per Agente/MCP.

<p align="center">
  <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/README.md">English</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_KO.md">한국어</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_JA.md">日本語</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_ZH.md">简体中文</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_ZH_TW.md">繁體中文</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_ES.md">Español</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_DE.md">Deutsch</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_FR.md">Français</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_PT.md">Português</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_RU.md">Русский</a> | <b>Italiano</b>
</p>

<p align="center">
  <a href="obsidian://show-plugin?id=lumina"><img src="https://img.shields.io/badge/dynamic/json?logo=obsidian&logoColor=white&color=7C3AED&label=Obsidian%20Downloads&query=%24%5B%22lumina%22%5D.downloads&url=https%3A%2F%2Fraw.githubusercontent.com%2Fobsidianmd%2Fobsidian-releases%2Fmaster%2Fcommunity-plugin-stats.json&style=for-the-badge" alt="Obsidian Downloads" /></a>
  <a href="https://github.com/lumina-apps/obsidian-lumina/releases"><img src="https://img.shields.io/github/v/release/lumina-apps/obsidian-lumina?style=for-the-badge&logo=github&color=2563EB" alt="Latest Release" /></a>
  <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/LICENSE"><img src="https://img.shields.io/github/license/lumina-apps/obsidian-lumina?style=for-the-badge&color=059669" alt="License" /></a>
</p>

![Demo di Lumina](readme.gif)

---

## Funzionalità a colpo d'occhio

| Funzionalità | Descrizione | Piano | Piattaforma |
| :--- | :--- | :---: | :---: |
| **Chat Multi-LLM** | Pannello laterale consapevole del contesto con modelli cloud, LLM locali, allegati multimodali e staging delle note. | Gratis | 💻 Desktop · 📱 Mobile* |
| **Agenti CLI da terminale** | Esegui Claude Code, Antigravity, OpenCode o Codex dentro Obsidian con switch Lettura/Modifica e stream di ragionamento. | Gratis | 💻 Solo Desktop |
| **RAG senza configurazione e Smart Discovery** | Indicizzazione automatica del vault, ricerca semantica, avvisi sui duplicati e inserimento in un clic di tag e link correlati. | Gratis | 💻 Desktop · 📱 Mobile* |
| **IA inline nell'editor** | Seleziona il testo per Azioni Rapide (riassumi, traduci, correggi), usa la barra prompt inline o l'autocompletamento ghost. | Gratis | 💻 Desktop · 📱 Mobile* |
| **Modalità Agente e MCP** | Lettura/modifica autonoma del vault, note giornaliere, ricerca web e MCP bidirezionale protetti da Diff inline e schede di approvazione. | Gratis | 💻 Desktop · 📱 Mobile* |
| **Memoria IA, Skill e Progetti** | Memoria persistente tra sessioni, skill Markdown riutilizzabili e istruzioni/cartelle di contesto per singolo progetto. | Gratis | 💻 Desktop · 📱 Mobile |
| **Grafo Semantico e Canvas** | Esplora cluster tematici nella vista Grafo Semantico ed esporta note o sottografi direttamente in Obsidian Canvas. | Gratis | 💻 Desktop · 📱 Mobile |
| **Confronto Modelli (Split Chat)** | Confronta fianco a fianco le risposte di più modelli IA e valutale tramite votazione Blind Arena. | Gratis · Pro | 💻 Desktop · 📱 Mobile |
| **Batch Studio** | Esegui operazioni IA in blocco — tag, riassunti, pulizia frontmatter e monitoraggio automatico cartelle. | Gratis · Pro | 💻 Desktop · 📱 Mobile |
| **Voce in Nota IA (Voice-to-Note)** | Registra o trascrivi audio nello Studio Vocale con sottotitoli live, revisione bozza e modelli. | Gratis · Pro | 💻 Desktop · 📱 Mobile* |
| **Fonte in Nota (Source-to-Note)** | Trasforma video YouTube, articoli web, PDF e documenti in note Obsidian strutturate e collegate. | Gratis · Pro | 💻 Desktop · 📱 Mobile |
| **Salute del vault (Vault Health)** | Analizza il vault per duplicati semantici, note orfane, link interrotti, tag frammentati e attività sospese — poi riparali con unione IA e interventi in un clic. | Gratis · Pro | 💻 Desktop · 📱 Mobile* |
| **Ricerca Approfondita (Deep Research)** | Esegui ricerche strutturate multi-step nel tuo vault e sul web con piani modificabili, citazioni inline verificate e generazione di report Markdown. | Gratis · Pro | 💻 Desktop · 📱 Mobile* |
| **Nota Giornaliera IA (Daily Note AI)** | Genera briefing mattutini, riepiloghi serali e retrospettive periodiche con citazioni `[[wikilink]]`, tracciamento attività e sincronizzazione Memoria IA. | Gratis · Pro | 💻 Desktop · 📱 Mobile |

<sub>\* <b>Note sulle piattaforme:</b> LLM locali (Ollama, LM Studio), agenti CLI da terminale, server MCP esterni e server HTTP MCP locale, esecuzione shell, embedding locali offline e Whisper STT locale richiedono Desktop. Su Mobile usa LLM cloud, embedding cloud (per RAG, Smart Discovery, Salute del vault e Ricerca Approfondita) e STT cloud — o acquisizione differita sincronizzata su Desktop — per Voce in Nota IA. L'autocompletamento ghost è supportato su Desktop e Tablet.</sub>

**Provider supportati:**
- **Cloud (BYOK):** Google Gemini, OpenAI, Anthropic, Groq, OpenRouter e qualsiasi API compatibile con OpenAI
- **Locale (Desktop):** Ollama, LM Studio e server locali compatibili con OpenAI
- **Agenti CLI (Desktop):** Claude Code, Antigravity, OpenCode, Codex

---

## Avvio rapido

### Percorso 1: Inizia in 3 passaggi (consigliato per principianti)
1. Installa e attiva Lumina — [**Apri Lumina in Obsidian**](obsidian://show-plugin?id=lumina)
2. Apri le impostazioni di Lumina e inserisci una **chiave API gratuita** (o collega il tuo provider preferito):
   - [Ottieni una chiave API Google Gemini (Gratis)](https://aistudio.google.com/app/apikey)
   - [Ottieni una chiave API Groq (Gratis)](https://console.groq.com/keys)
3. Apri una qualsiasi nota e fai una domanda nel pannello laterale destro. *(Su Desktop l'indicizzazione RAG locale parte automaticamente in background.)*

### Percorso 2: Flussi avanzati (Agenti CLI e Modalità Agente)
1. In **Impostazioni > Connessioni e Modelli**, collega un **Agente CLI** (`Claude Code`, `Antigravity`, `OpenCode`, `Codex`), un LLM locale o un modello cloud.
2. Seleziona un agente CLI nella chat (con interruttore **👁️ Sola lettura** / **✏️ Modifica**) oppure digita `/mcp` per attivare la **Modalità Agente**.
3. Assegna richieste multi-step come: *"Trova tutte le note di riunione di questa settimana e crea una nota riassuntiva con le azioni da fare."*

> **Hai già una chiave Lumina Pro?** Inseriscila in **Impostazioni > Varie ed Estensioni > Licenza Lumina Pro** per attivare subito tutte le funzioni Pro.

> [!IMPORTANT]
> **Privacy e sicurezza**
> - **Archiviazione crittografata delle chiavi:** Tutte le chiavi API e le licenze Lumina Pro non vengono mai salvate in testo semplice, ma conservate localmente in modo sicuro tramite il `SecretStorage` integrato di Obsidian.
> - **Offline e Local-First:** Una volta attivata, la licenza Lumina Pro funziona offline fino a 30 giorni (con riverifica periodica online). Con embedding locali e LLM locali, il contenuto delle tue note non lascia mai il dispositivo.
> - **Sicurezza del vault (HITL):** Le modifiche ai file richiedono una **revisione Diff inline** con backup automatici, mentre le azioni sensibili (creazione, eliminazione, spostamento, comandi shell) richiedono conferma tramite **schede di approvazione inline**.
> - **Rete esterna e zero telemetria:** Lumina **non raccoglie analisi né telemetria**. Le richieste esterne avvengono solo quando configuri provider AI cloud, ricerca web o server MCP esterni, quando recuperi URL inseriti esplicitamente in Fonte in Nota (pagine web / sottotitoli e playlist YouTube) o pagine web durante Ricerca Approfondita (quando l'ambito Web è abilitato), al primo download di modelli locali opzionali (embedding locali / Whisper locale) su desktop, oppure durante l'attivazione e la verifica periodica di una licenza **Lumina Pro** tramite Polar (`api.polar.sh`, solo per utenti Pro — gli utenti gratuiti non contattano mai Polar e il contenuto delle note non viene mai inviato).

---

## Funzionalità dettagliate (clicca per espandere)

<details>
<summary><b>Chat Multi-LLM, Progetti, Memoria e Skill</b></summary>

- **Cambio modello flessibile:** Chatta con provider cloud (Desktop e Mobile) o LLM locali via Ollama / LM Studio (Desktop) da un pannello dedicato.
- **Progetti:** Organizza note, cartelle e istruzioni di sistema per progetto per mantenere sempre il giusto contesto.
- **Memoria IA:** Salva preferenze e informazioni chiave tra le conversazioni senza doverti ripetere.
- **Skill riutilizzabili:** Crea e richiama flussi di lavoro in Markdown su misura per scrittura, ricerca o codice.
- **Contesto rapido:** Evidenzia del testo nell'editor e fai clic destro per inviarlo direttamente nella chat.
</details>

<details>
<summary><b>Integrazione Agenti CLI da terminale — Solo Desktop</b></summary>

- **Agenti supportati:** Anthropic **Claude Code**, Google **Antigravity**, **OpenCode** e OpenAI **Codex**.
- **Switch Sola lettura / Modifica:** Alterna in un clic tra **👁️ Sola lettura** (esplorazione sicura senza modifiche) e **✏️ Modalità Modifica** nella barra della chat.
- **Visibilità in tempo reale:** Visualizza i blocchi di ragionamento espandibili in streaming, lo stato degli strumenti e i badge cliccabili per aprire i file modificati.
- **Contesto e sincronizzazione esterna:** Passa automaticamente nota attiva e allegati al CLI e sincronizza opzionalmente i file MCP per le sessioni da terminale esterno.
</details>

<details>
<summary><b>RAG senza configurazione, Smart Discovery, Grafo Semantico e Canvas</b></summary>

- **Embedding locali offline (Desktop):** Un modello locale multilingue integrato indicizza automaticamente il vault in background e resta sincronizzato in tempo reale (`watch`). Su Mobile, seleziona un modello di embedding cloud nelle impostazioni.
- **Smart Discovery:** Mostra note semanticamente simili mentre scrivi, segnala potenziali duplicati e inserisce tag o `[[wikilink]]` consigliati con un clic.
- **Grafo Semantico e Canvas:** Visualizza le connessioni per significato nel Grafo Semantico o genera board Obsidian Canvas direttamente dalle tue note e cluster.
</details>

<details>
<summary><b>IA inline nell'editor (Azioni Rapide, Barra Prompt e Autocompletamento)</b></summary>

- **Azioni Rapide:** Seleziona il testo per riassumere, tradurre, correggere, spiegare o eseguire prompt personalizzati senza interrompere la scrittura.
- **Barra Prompt inline:** Apri una barra al cursore per riscrivere, espandere o generare contenuti con anteprima Diff inline.
- **Autocompletamento ghost:** Suggerimenti contestuali mentre scrivi *(Desktop e Tablet)*.
</details>

<details>
<summary><b>Modalità Agente e MCP bidirezionale</b></summary>

- **Flussi autonomi nel vault:** Attiva la Modalità Agente (`/mcp`) affinché l'IA cerchi, legga, organizzi, modifichi note, gestisca le note giornaliere (inclusa la lettura per intervallo di date), cerchi sul web ed esegua comandi shell su Desktop.
- **Funziona anche con LLM locali:** Include un parser testuale dedicato per gli strumenti, garantendo fluidità anche sui modelli locali.
- **MCP bidirezionale *(Client esterno e server HTTP locale: solo Desktop)*:** Collega server MCP esterni (GitHub, database, web) dentro Obsidian o esponi il tuo vault a Claude Desktop e Cursor.
- **Protezioni integrate:** Revisione Diff inline, schede di approvazione HITL, backup automatici contro sovrascritture e limiti configurabili proteggono il tuo vault.
- **Strumenti Pro per Agente e MCP (24 strumenti):** Con Lumina Pro non serve nemmeno aprire i singoli studi — chiedi semplicemente in linguaggio naturale nella chat di Lumina o da app IA esterne (Claude Code, Claude Desktop, Cursor), ad es. *«Scrivi una retrospettiva mensile dalle mie note giornaliere del mese scorso»*, *«Esegui una ricerca approfondita su questo argomento nel mio vault e sul web»*, *«Riassumi questo video YouTube in una nota»* o *«Analizza la salute del vault, unisci i duplicati e correggi i link interrotti.»*
</details>

<details>
<summary><b>Confronto Modelli (Split Chat) — Gratis · Pro</b></summary>

- **Gratis (Base):** Confronta le risposte di **2 modelli** fianco a fianco sullo stesso prompt e contesto del vault.
- **Lumina Pro:** Estendi fino a **4 modelli contemporaneamente**, votazione anonima **Blind Arena**, prosecuzione della chat dalla risposta vincente ed esportazione del report in Markdown.
</details>

<details>
<summary><b>Batch Studio — Gratis · Pro</b></summary>

- **Gratis (Base):** Esegui trasformazioni IA in blocco (tag, riassunti, frontmatter, ecc.) su **fino a 5 note per esecuzione** con anteprima Diff.
- **Lumina Pro:** Elaborazione dell'**intero vault**, **applicazione massiva in un clic**, **prompt batch personalizzati** e **monitoraggio automatico cartelle in background** per elaborare automaticamente le nuove note.
</details>

<details>
<summary><b>Voce in Nota IA (Voice-to-Note) — Gratis · Pro</b></summary>

- **Gratis (Base):** Registra, carica o trascina audio nella scheda **Studio Vocale** *(continua in una pillola flottante se chiusa)* con **fino a 5 min di trascrizione gratuita** *(le registrazioni più lunghe salvano comunque l'intero audio; i file >5 min richiedono Pro)* e 3 modelli base *(Dettatura letterale, Nota ordinata, Diario giornaliero)*. Include **sottotitoli e note live**, **revisione bozza** *(player con timestamp cliccabili, anteprima/modifica, riformattazione istantanea)*, **3 destinazioni** *(nuova nota, Nota Giornaliera o nota esistente)* e Whisper locale *(Desktop)* o STT cloud *(coda differita su Mobile)*.
- **Lumina Pro:** Sblocca **trascrizione illimitata e file audio lunghi**, modelli **Riunione / Lezione** e **`.md` personalizzati del vault**, **`[[wikilink]]` automatici** e **vocabolario personalizzato**.
</details>

<details>
<summary><b>Fonte in Nota (Source-to-Note) — Gratis · Pro</b></summary>

- **Gratis (Base):** Acquisisci **video YouTube** *(fino a 15 min)*, **pagine web** e **PDF** *(fino a 10 pagine, con selezione dell'intervallo)* — sintetizza **fino a 2 fonti** per esecuzione con 4 modelli integrati *(Ritaglio grezzo, Riassunto IA, Appunti di lezione, Piano d'azione)*, `[[wikilink]]` deterministici, rifinitura rapida della bozza e acquisizione via bookmarklet del browser o URI `obsidian://lumina-capture`.
- **Lumina Pro:** Combina **fino a 10 fonti** *(nota sintetizzata o creazione in blocco)*, elabora video e PDF senza limiti con **Map-Reduce**, importa **DOCX / EPUB / PPTX** e **playlist YouTube**, sblocca modelli Pro *(Recensione paper, Confronto multi-fonte, Nota atomica)* e **modelli `.md` personalizzati del vault**, e collega le note con **suggerimenti RAG semantici e backlink MOC**.
</details>

<details>
<summary><b>Salute del vault (Vault Health) — Gratis · Pro</b></summary>

- **Gratis (Base):** Scansiona il vault per un **punteggio di salute** su 5 categorie — duplicati semantici *(confronto affiancato)*, note orfane *(inserimento singolo di `[[wikilink]]`)*, link interrotti *(candidati locali)*, tag frammentati e frontmatter mancante *(con anteprima Diff)*, e attività o note in inbox in sospeso.
- **Lumina Pro:** Sblocca l'**Unione intelligente IA** per i duplicati *(con migrazione automatica dei backlink e archiviazione/cestino)*, **Recupero massivo note orfane** *(collegamenti contestuali IA, raggruppamento MOC e pulizia in blocco)*, **correzione massiva link interrotti tramite RAG**, **normalizzazione massiva dei tag**, **spostamento inbox e Report di pulizia IA**, e **ripristino in un clic** dalla cronologia.
</details>

<details>
<summary><b>Ricerca Approfondita (Deep Research) — Gratis · Pro</b></summary>

- **Gratis (Base):** Esegui ricerche **Quick** in un solo round su **Vault, Web o Ibrido** *(fino a 3 sotto-domande modificabili, fino a 8 fonti del vault + 5 snippet web)* con 2 modelli integrati *(Briefing esecutivo, Report completo)*, filtro per cartelle, verifica deterministica delle citazioni `[Ek]` *(rimuovendo le citazioni inventate)*, bibliografia automatica, cronologia sessioni e annullamento salvataggio in un clic.
- **Lumina Pro:** Sblocca l'**analisi delle lacune (Gap Analysis)** multi-round **Standard** *(2 round, fino a 5 sotto-domande)* e **Deep** *(3 round, fino a 8 sotto-domande)*, fino a **40 fonti del vault + 20 pagine web con estrazione integrale**, 3 modelli Pro specializzati *(Matrice di confronto, Rassegna bibliografica, Memo decisionale)* e **modelli `.md` personalizzati del vault**, callout di **conflitti tra fonti e lacune di conoscenza** e **backlink MOC automatici**.
</details>

<details>
<summary><b>Nota Giornaliera IA (Daily Note AI) — Gratis · Pro</b></summary>

- **Gratis (Base):** Rileva automaticamente le impostazioni di **Daily Notes** o **Periodic Notes** di Obsidian. Genera **Briefing mattutini** *(da note giornaliere recenti, attività riportate, note modificate di recente e Memoria IA opzionale)* e **Riepiloghi serali** *(punti salienti, attività completate vs aperte e note modificate)* inseriti in modo sicuro come callout comprimibili con destinazione intestazione e annullamento in un clic — oltre a **Retrospettive settimanali IA (fino a 7 giorni)** con citazioni `[[wikilink]]` verificate, rilevamento attività ricorrenti e sincronizzazione selettiva con **Memoria IA**.
- **Lumina Pro:** Sblocca retrospettive **mensili e su intervallo personalizzato (fino a 90 giorni)** *(con **Map-Reduce** automatico a blocchi di 7 giorni per lunghi periodi)*, **modelli `.md` personalizzati del vault** per briefing, riepiloghi e retrospettive *(con modelli iniziali in un clic)*, più lettura di note giornaliere fino a **90 giorni** e automazione briefing/retrospettive tramite MCP.
</details>

---

## Lumina Pro

Tutte le funzionalità principali di Lumina restano gratuite per sempre e anche i sette strumenti qui sotto possono essere usati gratuitamente in modalità base. Passa a **Lumina Pro** (**pagamento unico**, fino a 30 giorni offline tra una verifica online e l'altra) quando desideri elaborazione sull'intero vault e automazione avanzata, continuando a usare le tue chiavi API o modelli locali.

| Funzionalità | Gratis (Base) | Lumina Pro (Licenza a pagamento unico) |
| :--- | :--- | :--- |
| **Confronto Modelli (Split Chat)** | Confronto fianco a fianco di 2 modelli | Fino a **4 modelli**, votazione Blind Arena, prosecuzione dalla risposta scelta ed export Markdown |
| **Batch Studio** | Elaborazione in blocco fino a 5 note per volta | **Elaborazione dell'intero vault**, applicazione in un clic, prompt personalizzati e monitoraggio automatico cartelle |
| **Voce in Nota IA** | Fino a 5 min di trascrizione gratuita *(oltre i 5 min salva comunque l'audio intero)*, 3 modelli base *(Letterale, Ordinata, Diario)* e revisione bozza | **Trascrizione illimitata e file lunghi**, modelli Riunione / Lezione e `.md` personalizzati, `[[wikilink]]` automatici e vocabolario personalizzato |
| **Fonte in Nota** | Fino a 2 fonti (YouTube ≤15 min, web, PDF ≤10 p.) e 4 modelli base | Fino a **10 fonti** (sintesi o blocco), **Map-Reduce** illimitato, **DOCX/EPUB/PPTX** e playlist YouTube, modelli Pro e `.md` personalizzati, RAG semantico e link MOC |
| **Salute del vault** | Punteggio di salute e scansione completa in 5 categorie (duplicati, orfane, link interrotti, tag/meta, attività sospese) | **Unione intelligente IA** (con migrazione backlink), correzione massiva link e tag, recupero orfane, Report di pulizia IA e ripristino in un clic |
| **Ricerca Approfondita** | Ricerca Quick 1 round (≤3 sotto-domande, ≤8 note + 5 snippet web), 2 modelli base e verifica citazioni | Analisi lacune multi-round **Standard e Deep** (≤8 sotto-domande), fino a **40 note + 20 pagine web complete**, modelli Pro e `.md` personalizzati, callout conflitti/lacune e backlink MOC |
| **Nota Giornaliera IA** | Briefing mattutino, riepilogo serale, retrospettiva settimanale (≤7 giorni), sync Memoria IA e annullamento | Retrospettive **mensili e personalizzate (≤90 giorni)** con **Map-Reduce**, più **modelli `.md` personalizzati** per briefing e retrospettive |
| **Automazione Agente e MCP esterno** | Strumenti MCP di base (lettura/scrittura, ricerca, RAG e note giornaliere, incluso intervallo ≤7 giorni) | **Esegui 24 strumenti Pro in linguaggio naturale dalla chat o da app IA esterne (Claude Code, Claude Desktop, Cursor)** — ricerca approfondita, briefing giornalieri e retrospettive, acquisizione fonti, trascrizione audio, diagnosi e riparazione del vault, coda batch ed esportazione Canvas semantica *(con approvazione e ripristino)* |

<p align="left">
  <a href="https://buy.polar.sh/polar_cl_sItwiVKWVsHP1zSy5TCMLFbrf6XN7tY7IpogO15xW2n"><img src="https://img.shields.io/badge/%E2%9C%A6%20Get%20Lumina%20Pro-One--Time%20License-7C3AED?style=for-the-badge" alt="Ottieni Lumina Pro" /></a>
</p>

Prezzo Early Bird: **$19 una tantum** *(prezzo regolare previsto: $29 · nessun abbonamento)*.

---

## Modalità Debug e segnalazione bug

Attiva le **Impostazioni avanzate** e poi la **Modalità Debug** in **Impostazioni > Varie ed Estensioni** per consultare i log interni del plugin.

Quando segnali un problema, includi per favore:
- **Il tuo sistema operativo** (Windows, macOS, Linux, iOS o Android)
- **Provider IA e modello** (es. OpenAI / gpt-4o, Ollama / llama3)
- **Log di errore copiato o scaricato** dalla Modalità Debug *(rimuovi eventuali dati personali o sensibili prima di inviarlo)*

👉 **[Segnala un bug (GitHub Issues)](https://github.com/lumina-apps/obsidian-lumina/issues)**

---

## Supporto e community

Lumina è un progetto open source sviluppato e mantenuto attivamente. Se Lumina migliora il tuo flusso di lavoro, lasciare una stella o sponsorizzare lo sviluppo su GitHub aiuta il progetto a crescere!

<p align="left">
  <a href="https://github.com/sponsors/lumina-apps"><img src="https://img.shields.io/badge/GitHub%20Sponsors-Sponsor-EA4AAA?style=for-the-badge&logo=githubsponsors&logoColor=white" alt="GitHub Sponsors" /></a>
  <a href="https://github.com/lumina-apps/obsidian-lumina"><img src="https://img.shields.io/github/stars/lumina-apps/obsidian-lumina?style=for-the-badge&logo=github&color=yellow" alt="GitHub Stars" /></a>
</p>
