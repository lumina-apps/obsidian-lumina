# Lumina: All-in-One AI Assistant (RAG + MCP + CLI Agents)

**`Lumina` is an all-in-one AI assistant plugin for Obsidian that turns your vault into a complete AI workspace — combining multi-LLM chat (Cloud & Local), terminal CLI agents, zero-config RAG, inline editor AI, autonomous agents, and bidirectional MCP.**

> **✨ Core AI Features — 100% Free** — Chat, RAG, Smart Discovery, Inline AI, Agent Mode, MCP, and CLI Agents are completely free with your own API keys or local LLMs.
>
> **⚡ Optional Lumina Pro** — Model Compare, Batch Studio, Voice-to-Note, Source-to-Note, Vault Health, Deep Research, and Daily Note AI are also free to use in their core mode; a one-time Pro license unlocks full-vault scale, multi-round research & rollups, advanced automation, and Pro Agent/MCP tools.

<p align="center">
  <b>English</b> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_KO.md">한국어</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_JA.md">日本語</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_ZH.md">简体中文</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_ZH_TW.md">繁體中文</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_ES.md">Español</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_DE.md">Deutsch</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_FR.md">Français</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_PT.md">Português</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_RU.md">Русский</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_IT.md">Italiano</a>
</p>

<p align="center">
  <a href="obsidian://show-plugin?id=lumina"><img src="https://img.shields.io/badge/dynamic/json?logo=obsidian&logoColor=white&color=7C3AED&label=Obsidian%20Downloads&query=%24%5B%22lumina%22%5D.downloads&url=https%3A%2F%2Fraw.githubusercontent.com%2Fobsidianmd%2Fobsidian-releases%2Fmaster%2Fcommunity-plugin-stats.json&style=for-the-badge" alt="Obsidian Downloads" /></a>
  <a href="https://github.com/lumina-apps/obsidian-lumina/releases"><img src="https://img.shields.io/github/v/release/lumina-apps/obsidian-lumina?style=for-the-badge&logo=github&color=2563EB" alt="Latest Release" /></a>
  <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/LICENSE"><img src="https://img.shields.io/github/license/lumina-apps/obsidian-lumina?style=for-the-badge&color=059669" alt="License" /></a>
</p>

![Lumina Demo](docs/readme.gif)

---

## Features at a Glance

| Feature | Description | Plan | Platform |
| :--- | :--- | :---: | :---: |
| **Multi-LLM Chat** | Context-aware sidebar chat with cloud models, local LLMs, multimodal attachments, and note staging. | Free | 💻 Desktop · 📱 Mobile* |
| **Terminal CLI Agents** | Run Claude Code, Antigravity, OpenCode, or Codex inside Obsidian with Read/Edit toggle and live thinking stream. | Free | 💻 Desktop Only |
| **Zero-Config RAG & Smart Discovery** | Automatic vault indexing, semantic search, duplicate note alerts, and one-click related links & tag suggestions. | Free | 💻 Desktop · 📱 Mobile* |
| **Inline Editor AI** | Highlight text for Quick Actions (summarize, translate, proofread), edit via the inline Prompt Bar, or write with ghost autocomplete. | Free | 💻 Desktop · 📱 Mobile* |
| **Smart Agent Mode & MCP** | Autonomous vault reading, editing, daily notes, web search, and bidirectional MCP protected by inline Diff & approval cards. | Free | 💻 Desktop · 📱 Mobile* |
| **AI Memory, Skills & Projects** | Persistent cross-session memory, reusable Markdown skills, and per-project instructions & context folders. | Free | 💻 Desktop · 📱 Mobile |
| **Semantic Graph & Canvas** | Explore meaning-based note clusters in a semantic graph view and export notes or subgraphs directly to Obsidian Canvas. | Free | 💻 Desktop · 📱 Mobile |
| **Model Compare (Split Chat)** | Compare responses from multiple AI models side by side and evaluate them with Blind Arena voting. | Free · Pro | 💻 Desktop · 📱 Mobile |
| **Batch Studio** | Run bulk AI workflows across notes — tagging, summarizing, frontmatter cleanup, and background folder auto-watch. | Free · Pro | 💻 Desktop · 📱 Mobile |
| **AI Voice-to-Note** | Record voice or transcribe audio in Voice Studio with live captions, draft review, and templates. | Free · Pro | 💻 Desktop · 📱 Mobile* |
| **Source-to-Note** | Turn YouTube videos, web articles, PDFs, and documents into structured, linked Obsidian notes. | Free · Pro | 💻 Desktop · 📱 Mobile |
| **Vault Health** | Audit your vault for semantic duplicates, orphan notes, broken links, fragmented tags, and stale tasks — then heal them with AI merge and one-click fixes. | Free · Pro | 💻 Desktop · 📱 Mobile* |
| **Deep Research** | Run structured multi-step research across your vault and the web with editable plans, verified inline citations, and Markdown report generation. | Free · Pro | 💻 Desktop · 📱 Mobile* |
| **Daily Note AI** | Generate AI Morning Briefings, Evening Wrap-ups, and periodic retrospectives with `[[wikilink]]` citations, task tracking, and AI Memory sync. | Free · Pro | 💻 Desktop · 📱 Mobile |

<sub>\* <b>Platform notes:</b> Local LLMs (Ollama, LM Studio), Terminal CLI Agents, external MCP servers & local HTTP MCP server, shell execution, offline local embeddings, and local Whisper STT require a desktop runtime. On Mobile, use Cloud LLMs, Cloud Embeddings (for RAG, Smart Discovery, Vault Health & Deep Research), and Cloud STT — or deferred capture synced to Desktop — for Voice-to-Note. Ghost-text autocomplete is supported on Desktop & Tablet.</sub>

**Supported Providers:**
- **Cloud (BYOK):** Google Gemini, OpenAI, Anthropic, Groq, OpenRouter, and any OpenAI-compatible API
- **Local (Desktop):** Ollama, LM Studio, and local OpenAI-compatible servers
- **CLI Agents (Desktop):** Claude Code, Antigravity, OpenCode, Codex

---

## Quick Start

### Track 1: Start in 3 Steps (Recommended for Beginners)
1. Install and enable Lumina — [**Open Lumina in Obsidian**](obsidian://show-plugin?id=lumina)
2. Open Lumina Settings and enter a **free API key** (or connect your preferred provider):
   - [Get Google Gemini API Key (Free)](https://aistudio.google.com/app/apikey)
   - [Get Groq API Key (Free)](https://console.groq.com/keys)
3. Open any note and ask Lumina a question in the right sidebar panel. *(On Desktop, local RAG indexing starts automatically in the background.)*

### Track 2: Power Workflows (CLI Agents & Smart Agent Mode)
1. In **Settings > Connections**, connect a **Terminal CLI Agent** (`Claude Code`, `Antigravity`, `OpenCode`, `Codex`), a local LLM, or a cloud model.
2. Pick a CLI agent in the chat panel (with **👁️ Read-Only** / **✏️ Edit** toggle), or type `/mcp` to turn on **Smart Agent Mode**.
3. Give multi-step instructions such as: *"Find all meeting notes from this week and compile an action-item summary note."*

> **Have a Lumina Pro key?** Enter it under **Settings > Misc & Extensions > Lumina Pro License** to unlock all Pro workflows immediately.

> [!IMPORTANT]
> **Privacy & Security**
> - **Encrypted Key Storage:** All API keys and Lumina Pro license keys are never saved as plain text. They are securely stored locally via Obsidian's built-in `SecretStorage`.
> - **Offline & Local-First:** Once activated, your Lumina Pro license works offline for up to 30 days (with periodic online re-verification). When using built-in local embeddings and local LLMs, your note content never leaves your device.
> - **Vault Safety (HITL):** File edits require editor **inline Diff review** with automatic backups, and sensitive actions (create, delete, move, shell commands) require explicit approval via **inline approval cards**.
> - **External Network Use & No Telemetry:** Lumina collects **no analytics or telemetry**. External network requests occur only when you configure cloud AI / web search / external MCP providers, when fetching URLs you explicitly provide in Source-to-Note (web pages / YouTube captions & playlists) or web pages during Deep Research (when Web scope is enabled), when downloading optional on-device models (local embeddings / local Whisper) on first desktop use, or when activating/verifying a **Lumina Pro** license key via Polar (`api.polar.sh`, Pro users only — free users never contact Polar, and note content is never sent).

---

## Detailed Features (Click to Expand)

<details>
<summary><b>Multi-LLM Chat, Projects, Memory & Skills</b></summary>

- **Flexible Model Switching:** Chat with cloud providers (Desktop & Mobile) or local LLMs via Ollama / LM Studio (Desktop) from a dedicated side panel.
- **Projects:** Group notes, folders, and custom system instructions per project so the AI stays focused on the right context.
- **AI Memory:** Save preferences and key facts across conversations so you don't repeat yourself.
- **Reusable Skills:** Define and invoke specialized Markdown-based workflows tailored to your writing, research, or coding habits.
- **Quick Context:** Highlight text in the editor and right-click to send it directly into the chat as context.
</details>

<details>
<summary><b>Terminal CLI Agents Integration — Desktop Only</b></summary>

- **Supported Agents:** Anthropic **Claude Code**, Google **Antigravity**, **OpenCode**, and OpenAI **Codex**.
- **Read-Only & Edit Toggle:** Switch between **👁️ Read-Only** (safe exploration without file edits) and **✏️ Edit Mode** directly in the chat toolbar.
- **Live Visibility:** Stream collapsible reasoning blocks, see real-time tool progress, and jump straight to modified files via clickable badges.
- **Vault Context & External Sync:** Automatically pass your active note and attachments to the CLI prompt, and optionally sync MCP configs so external terminal sessions can access your vault too.
</details>

<details>
<summary><b>Zero-Config RAG, Smart Discovery, Graph & Canvas</b></summary>

- **Offline Local Embeddings (Desktop):** Built-in multilingual local embedding model indexes your vault automatically in the background and stays synced in real time (`watch` mode). On Mobile, select a cloud embedding model in settings to enable RAG.
- **Smart Discovery:** Surfaces semantically similar notes as you write, warns about potential duplicate notes, and lets you insert recommended tags or `[[wikilinks]]` with one click.
- **Semantic Graph & Canvas:** Visualize meaning-based connections across your vault in the Semantic Graph view, or generate structured Obsidian Canvas boards directly from your notes and graph clusters.
</details>

<details>
<summary><b>Inline Editor AI (Quick Actions, Prompt Bar & Autocomplete)</b></summary>

- **Quick Actions:** Select text to summarize, translate, proofread, explain, or run custom prompts without leaving the editor.
- **Inline Prompt Bar:** Trigger an in-editor prompt bar to rewrite, expand, or generate content right at your cursor with inline Diff preview.
- **Ghost-Text Autocomplete:** Context-aware inline writing suggestions as you type *(Desktop & Tablet)*.
</details>

<details>
<summary><b>Smart Agent Mode & Bidirectional MCP</b></summary>

- **Autonomous Vault Workflows:** Enable Agent Mode (`/mcp`) so the AI can search, read, organize, edit notes, manage daily notes (including date-range daily note lookup), search the web, and run desktop shell commands to finish multi-step tasks.
- **Works with Local LLMs Too:** Includes a dedicated text-based tool parser so agent capabilities work smoothly even on local models.
- **Bidirectional MCP *(External Client & HTTP Server: Desktop Only)*:** Connect external MCP servers (GitHub, databases, web tools) inside Obsidian, or expose your vault to external AI apps like Claude Desktop and Cursor.
- **Built-In Guardrails:** Inline Diff review, explicit HITL approval cards, automatic overwrite backups, and configurable call/length limits keep your vault safe.
- **Lumina Pro Agent & MCP Tools (24 Tools):** With Lumina Pro, you don't even have to open each studio — just ask in plain language from Lumina Chat or external AI apps (Claude Code, Claude Desktop, Cursor), e.g., *"Write a monthly retrospective from last month's daily notes"*, *"Run deep research on this topic across my vault and the web"*, *"Summarize this YouTube video into a note"*, or *"Audit vault health, merge duplicates, and fix broken links."*
</details>

<details>
<summary><b>Model Compare (Split Chat) — Free · Pro</b></summary>

- **Free (Core):** Compare responses from **2 models** side by side on the same prompt and vault context.
- **Lumina Pro:** Expand to **up to 4 models simultaneously**, run **Blind Arena voting** (anonymized outputs for unbiased evaluation), continue the conversation from your winning answer, and export full comparison reports as Markdown notes.
</details>

<details>
<summary><b>Batch Studio — Free · Pro</b></summary>

- **Free (Core):** Run bulk AI transformations (tagging, summarizing, frontmatter cleanup, etc.) on **up to 5 notes per run** with Diff preview before applying.
- **Lumina Pro:** Process your **entire vault at once**, unlock **one-click bulk apply**, create **custom batch prompts**, and enable **background folder auto-watch** to process new notes automatically.
</details>

<details>
<summary><b>AI Voice-to-Note — Free · Pro</b></summary>

- **Free (Core):** Record, upload, or drop audio in the dedicated **Voice Studio** tab *(continues in a floating pill when closed)* with **up to 5-min free transcription** *(longer recordings still save full audio safely; >5m audio files require Pro)* and 3 core templates *(Verbatim, AI Clean Note, Daily Journal)*. Includes **Live Captions** & live notes, **Draft Review** *(timestamp playback, preview/edit, template re-format)*, **3 save targets** *(new, Daily, or existing note)*, and local Whisper *(Desktop)* or cloud STT *(Mobile deferred sync)*.
- **Lumina Pro:** Unlock **unlimited transcription & long audio files**, **Meeting / Lecture** & **Custom vault `.md` templates**, automatic **`[[wikilink]]` linking**, and a **custom vocabulary dictionary** for domain terms and proper nouns.
</details>

<details>
<summary><b>Source-to-Note — Free · Pro</b></summary>

- **Free (Core):** Capture **YouTube videos** *(up to 15 min)*, **web pages**, and **PDFs** *(up to 10 pages, with page-range selection)* — synthesize **up to 2 sources** per run with 4 built-in templates *(Clipping, Summary, Lecture, Action Items)*, deterministic `[[wikilinks]]`, quick draft refinement, and browser bookmarklet / `obsidian://lumina-capture` URI capture.
- **Lumina Pro:** Combine **up to 10 sources** *(single synthesized note or batch-created notes)*, process unlimited-length videos & PDFs via **Map-Reduce**, import **DOCX / EPUB / PPTX** files and **YouTube playlists**, unlock Pro templates *(Paper, Comparison, Atomic)* & **Custom vault `.md` templates**, and connect notes automatically with **semantic RAG suggestions & MOC backlinks**.
</details>

<details>
<summary><b>Vault Health — Free · Pro</b></summary>

- **Free (Core):** Scan your vault for a **Vault Health Score** across 5 categories — semantic duplicates *(side-by-side comparison)*, orphan notes *(with single `[[wikilink]]` insertion)*, broken links *(local candidate matching)*, fragmented tags & missing frontmatter *(with Diff preview)*, and stale tasks & inbox notes.
- **Lumina Pro:** Unlock **AI Smart Merge** for duplicate notes *(with automatic backlink migration and archive/trash cleanup)*, **bulk Orphan Note Rescue** *(AI contextual linking, MOC bundling & bulk cleanup)*, **RAG-matched bulk broken link fixes**, **bulk tag normalization**, **stale inbox migration & AI Cleanup Reports**, and **one-click rollback** from change history.
</details>

<details>
<summary><b>Deep Research — Free · Pro</b></summary>

- **Free (Core):** Run **Quick** single-round research across **Vault, Web, or Hybrid** scopes *(up to 3 editable sub-questions, up to 8 vault sources + 5 web snippets)* with 2 built-in templates *(Executive Briefing, Comprehensive Report)*, folder filtering, deterministic `[Ek]` inline citation verification *(stripping hallucinated IDs)*, auto-generated references, saved session history, and one-click save undo.
- **Lumina Pro:** Unlock **Standard** *(2 rounds, up to 5 sub-questions)* and **Deep** *(3 rounds, up to 8 sub-questions)* multi-round **Gap Analysis**, up to **40 vault sources + 20 full-text extracted web sources**, 3 specialized Pro templates *(Comparison Matrix, Literature Review, Decision Memo)* & **Custom vault `.md` templates**, **Source Conflict & Knowledge Gap** insight callouts, and automatic **MOC backlinks**.
</details>

<details>
<summary><b>Daily Note AI — Free · Pro</b></summary>

- **Free (Core):** Automatically detects your Obsidian **Daily Notes** or **Periodic Notes** settings. Generate **AI Morning Briefings** *(from recent daily notes, carry-over tasks, recently modified notes & optional AI Memory)* and **Evening Wrap-ups** *(today's highlights, completed vs. open tasks & modified notes)* inserted safely as collapsible callouts with heading targeting & one-click undo — plus **Weekly AI Rollups (up to 7 days)** with verified `[[wikilink]]` citations, recurring open-task detection, and selective **AI Memory** sync.
- **Lumina Pro:** Unlock **Monthly & Custom-Range (up to 90 days)** AI rollups *(with automatic 7-day chunk **Map-Reduce** for long periods)*, **Custom vault `.md` templates** for briefings, wrap-ups, and rollups *(with one-click starter templates)*, and up to **90-day daily note range queries** & Pro briefing/rollup automation via MCP.
</details>

---

## Lumina Pro

All core features in Lumina remain free forever, and the seven workflows below are also usable in their free core mode. Upgrade to **Lumina Pro** (**one-time purchase**, up to 30 days offline between online checks) when you want full-vault scale and advanced automation — while continuing to use your own API keys or local models.

| Feature | Free (Core) | Lumina Pro (One-Time License) |
| :--- | :--- | :--- |
| **Model Compare (Split Chat)** | Side-by-side comparison of 2 models | Up to **4 models**, Blind Arena voting, winner continuation & Markdown report export |
| **Batch Studio** | Batch processing up to 5 notes per run | **Full-vault bulk processing**, one-click bulk apply, custom prompts & background folder auto-watch |
| **AI Voice-to-Note** | Up to 5-min free transcription *(>5m recordings still save full audio safely)*, 3 core templates *(Verbatim, Clean Note, Daily Journal)* & Voice Studio draft review | **Unlimited transcription & long audio files**, Meeting / Lecture & Custom `.md` templates, auto `[[wikilinks]]` & custom vocabulary |
| **Source-to-Note** | Up to 2 sources (YouTube ≤15m, Web, PDF ≤10p) & 4 core templates | Up to **10 sources** (synthesize or batch), unlimited **Map-Reduce**, **DOCX/EPUB/PPTX** & YouTube playlists, Pro & custom `.md` templates, semantic RAG & MOC linking |
| **Vault Health** | Health score & full 5-category vault scan (duplicates, orphans, broken links, tags/meta, stale tasks) | **AI Smart Merge** (with backlink migration), bulk broken-link & tag fixes, Orphan Note Rescue, AI Cleanup Reports & one-click rollback |
| **Deep Research** | Quick single-round research (≤3 sub-questions, ≤8 vault + 5 web snippets), 2 core templates & citation verification | **Standard & Deep** multi-round gap analysis (≤8 sub-questions), up to **40 vault + 20 full-text web** sources, Pro & custom `.md` templates, conflict/gap callouts & MOC backlinks |
| **Daily Note AI** | Morning Briefing, Evening Wrap-up, Weekly Rollup (≤7 days), AI Memory sync & undo | **Monthly & custom-range (≤90 days)** rollups with **Map-Reduce**, plus **custom vault `.md` templates** for briefings, wrap-ups & rollups |
| **Agent & External MCP Automation** | Core vault read/write, search, RAG & daily note MCP tools (including ≤7-day daily note range) | **Run 24 Pro workflow tools via natural language from Chat or external AI apps (Claude Code, Claude Desktop, Cursor)** — deep research, daily briefings & periodic rollups, source capture, audio transcription, vault health audit & healing, batch queueing, and semantic canvas export *(with approval & rollback)* |

<p align="left">
  <a href="https://buy.polar.sh/polar_cl_sItwiVKWVsHP1zSy5TCMLFbrf6XN7tY7IpogO15xW2n"><img src="https://img.shields.io/badge/%E2%9C%A6%20Get%20Lumina%20Pro-One--Time%20License-7C3AED?style=for-the-badge" alt="Get Lumina Pro" /></a>
</p>

Early bird pricing: **$19 one-time** *(planned regular price: $29 · no subscription)*.

---

## Debug Mode & Bug Reports

To inspect plugin logs, enable **Advanced Settings** and turn on **Debug Mode** under **Settings > Misc & Extensions**.

When reporting an issue, please include:
- **Your OS** (Windows, macOS, Linux, iOS, or Android)
- **AI Provider & Model** (e.g., OpenAI / gpt-4o, Ollama / llama3)
- **Copied or downloaded error log** from Debug Mode *(please remove any personal/sensitive note content before posting)*

👉 **[Report a Bug (GitHub Issues)](https://github.com/lumina-apps/obsidian-lumina/issues)**

---

## Support & Community

Lumina is an open-source project actively developed and maintained. If Lumina has improved your workflow, leaving a star or sponsoring development on GitHub helps keep the free core growing!

<p align="left">
  <a href="https://github.com/sponsors/lumina-apps"><img src="https://img.shields.io/badge/GitHub%20Sponsors-Sponsor-EA4AAA?style=for-the-badge&logo=githubsponsors&logoColor=white" alt="GitHub Sponsors" /></a>
  <a href="https://github.com/lumina-apps/obsidian-lumina"><img src="https://img.shields.io/github/stars/lumina-apps/obsidian-lumina?style=for-the-badge&logo=github&color=yellow" alt="GitHub Stars" /></a>
</p>
