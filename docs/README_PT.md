# Lumina: Assistente de IA Tudo-em-Um (RAG + MCP + Agentes CLI)

**`Lumina` é um plugin de assistente de IA tudo-em-um para o Obsidian que transforma seu cofre em um espaço de trabalho completo com IA — combinando chat multi-LLM (Nuvem e Local), agentes CLI de terminal, RAG sem configuração, IA inline no editor, agentes autônomos e MCP bidirecional.**

> **✨ Recursos principais de IA — 100% gratuitos** — Chat, RAG, Smart Discovery, IA inline, Modo Agente, MCP e agentes CLI são totalmente gratuitos usando suas próprias chaves de API ou LLMs locais.
>
> **⚡ Lumina Pro opcional** — Comparador de Modelos, Estúdio em Lote, Voz para Nota IA, Fonte para Nota, Saúde do cofre, Pesquisa Profunda e Nota Diária IA também podem ser usados gratuitamente no modo básico; uma licença Pro de compra única desbloqueia escala completa do cofre, pesquisa em múltiplas rodadas e retrospectivas, automação avançada e ferramentas Pro de Agente/MCP.

<p align="center">
  <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/README.md">English</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_KO.md">한국어</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_JA.md">日本語</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_ZH.md">简体中文</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_ZH_TW.md">繁體中文</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_ES.md">Español</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_DE.md">Deutsch</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_FR.md">Français</a> | <b>Português</b> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_RU.md">Русский</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_IT.md">Italiano</a>
</p>

<p align="center">
  <a href="obsidian://show-plugin?id=lumina"><img src="https://img.shields.io/badge/dynamic/json?logo=obsidian&logoColor=white&color=7C3AED&label=Obsidian%20Downloads&query=%24%5B%22lumina%22%5D.downloads&url=https%3A%2F%2Fraw.githubusercontent.com%2Fobsidianmd%2Fobsidian-releases%2Fmaster%2Fcommunity-plugin-stats.json&style=for-the-badge" alt="Obsidian Downloads" /></a>
  <a href="https://github.com/lumina-apps/obsidian-lumina/releases"><img src="https://img.shields.io/github/v/release/lumina-apps/obsidian-lumina?style=for-the-badge&logo=github&color=2563EB" alt="Latest Release" /></a>
  <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/LICENSE"><img src="https://img.shields.io/github/license/lumina-apps/obsidian-lumina?style=for-the-badge&color=059669" alt="License" /></a>
</p>

![Demo do Lumina](readme.gif)

---

## Recursos em resumo

| Recurso | Descrição | Plano | Plataforma |
| :--- | :--- | :---: | :---: |
| **Chat Multi-LLM** | Painel lateral sensível ao contexto com modelos na nuvem, LLMs locais, anexos multimodais e seleção de notas. | Grátis | 💻 Desktop · 📱 Mobile* |
| **Agentes CLI de terminal** | Execute Claude Code, Antigravity, OpenCode ou Codex direto no Obsidian com alternância Leitura/Edição e raciocínio ao vivo. | Grátis | 💻 Apenas Desktop |
| **RAG sem configuração e Smart Discovery** | Indexação automática do cofre, busca semântica, alertas de duplicatas e inserção em um clique de tags e links relacionados. | Grátis | 💻 Desktop · 📱 Mobile* |
| **IA inline no editor** | Selecione texto para Ações Rápidas (resumir, traduzir, revisar), use a barra de prompt inline ou o autocompletar fantasma. | Grátis | 💻 Desktop · 📱 Mobile* |
| **Modo Agente e MCP** | Leitura/edição autônoma do cofre, notas diárias, busca na web e MCP bidirecional protegidos por Diff inline e cartões de aprovação. | Grátis | 💻 Desktop · 📱 Mobile* |
| **Memória IA, Skills e Projetos** | Memória persistente entre sessões, skills reutilizáveis em Markdown e instruções/pastas de contexto por projeto. | Grátis | 💻 Desktop · 📱 Mobile |
| **Grafo Semântico e Canvas** | Explore grupos conceituais em um grafo semântico e exporte notas ou subgrafos direto para o Obsidian Canvas. | Grátis | 💻 Desktop · 📱 Mobile |
| **Comparador de Modelos (Split Chat)** | Compare respostas de vários modelos de IA lado a lado e avalie-os com votação Blind Arena. | Grátis · Pro | 💻 Desktop · 📱 Mobile |
| **Estúdio em Lote (Batch Studio)** | Execute operações de IA em massa — tags, resumos, limpeza de frontmatter e monitoramento automático de pastas. | Grátis · Pro | 💻 Desktop · 📱 Mobile |
| **Voz para Nota IA (Voice-to-Note)** | Grave ou transcreva áudio no Estúdio de Voz com legendas ao vivo, revisão de rascunho e modelos. | Grátis · Pro | 💻 Desktop · 📱 Mobile* |
| **Fonte para Nota (Source-to-Note)** | Transforme vídeos do YouTube, artigos web, PDFs e documentos em notas estruturadas e conectadas no Obsidian. | Grátis · Pro | 💻 Desktop · 📱 Mobile |
| **Saúde do cofre (Vault Health)** | Audite seu cofre em busca de duplicatas semânticas, notas órfãs, links quebrados, tags fragmentadas e tarefas antigas — e corrija tudo com mesclagem por IA em um clique. | Grátis · Pro | 💻 Desktop · 📱 Mobile* |
| **Pesquisa Profunda (Deep Research)** | Execute pesquisas estruturadas em várias etapas no seu cofre e na web com planos editáveis, citações inline verificadas e geração de relatórios em Markdown. | Grátis · Pro | 💻 Desktop · 📱 Mobile* |
| **Nota Diária IA (Daily Note AI)** | Gere briefings matinais, fechamentos noturnos e retrospectivas periódicas com citações `[[wikilink]]`, controle de tarefas e sincronização com Memória IA. | Grátis · Pro | 💻 Desktop · 📱 Mobile |

<sub>\* <b>Notas de plataforma:</b> LLMs locais (Ollama, LM Studio), agentes CLI de terminal, servidores MCP externos e servidor HTTP MCP local, execução de comandos shell, embeddings locais offline e Whisper STT local exigem Desktop. No Mobile, use LLMs na nuvem, embeddings na nuvem (para RAG, Smart Discovery, Saúde do cofre e Pesquisa Profunda) e STT na nuvem — ou captura adiada sincronizada com o Desktop — para Voz para Nota IA. O autocompletar fantasma é compatível com Desktop e Tablet.</sub>

**Provedores compatíveis:**
- **Nuvem (BYOK):** Google Gemini, OpenAI, Anthropic, Groq, OpenRouter e qualquer API compatível com OpenAI
- **Local (Desktop):** Ollama, LM Studio e servidores locais compatíveis com OpenAI
- **Agentes CLI (Desktop):** Claude Code, Antigravity, OpenCode, Codex

---

## Início rápido

### Trilha 1: Comece em 3 passos (recomendado para iniciantes)
1. Instale e ative o Lumina — [**Abrir Lumina no Obsidian**](obsidian://show-plugin?id=lumina)
2. Abra as configurações do Lumina e insira uma **chave de API gratuita** (ou conecte seu provedor preferido):
   - [Obter chave de API do Google Gemini (Grátis)](https://aistudio.google.com/app/apikey)
   - [Obter chave de API do Groq (Grátis)](https://console.groq.com/keys)
3. Abra qualquer nota e faça uma pergunta no painel lateral direito. *(No Desktop, a indexação RAG local começa automaticamente em segundo plano.)*

### Trilha 2: Fluxos avançados (Agentes CLI e Modo Agente)
1. Em **Configurações > Conexões e Modelos**, conecte um **Agente CLI** (`Claude Code`, `Antigravity`, `OpenCode`, `Codex`), um LLM local ou um modelo na nuvem.
2. Escolha um agente CLI no painel de chat (com alternância **👁️ Somente leitura** / **✏️ Edição**) ou digite `/mcp` para ativar o **Modo Agente**.
3. Dê comandos em várias etapas como: *"Encontre todas as notas de reunião desta semana e compile uma nota resumo com as pendências."*

> **Já tem uma chave Lumina Pro?** Insira em **Configurações > Diversos e Extensões > Licença Lumina Pro** para liberar todos os recursos Pro imediatamente.

> [!IMPORTANT]
> **Privacidade e segurança**
> - **Armazenamento criptografado de chaves:** Todas as chaves de API e licenças Lumina Pro nunca são salvas em texto puro — ficam protegidas localmente via `SecretStorage` integrado do Obsidian.
> - **Offline e Local-First:** Uma vez ativada, sua licença Lumina Pro funciona offline por até 30 dias (com revalidação online periódica). Ao usar embeddings locais e LLMs locais, o conteúdo das suas notas nunca sai do dispositivo.
> - **Segurança do cofre (HITL):** Edições de arquivos passam por **revisão Diff inline** com backups automáticos, e ações sensíveis (criar, excluir, mover, comandos shell) exigem confirmação em **cartões de aprovação inline**.
> - **Uso de rede externa e sem telemetria:** O Lumina **não coleta análises nem telemetria**. Requisições externas ocorrem apenas quando você configura provedores de IA em nuvem, busca web ou servidores MCP externos, ao buscar URLs fornecidas explicitamente no Fonte para Nota (páginas web / legendas e playlists do YouTube) ou páginas web durante a Pesquisa Profunda (quando o escopo Web está ativado), no primeiro download de modelos locais opcionais (embeddings locais / Whisper local) no desktop, ou ao ativar e verificar periodicamente uma licença **Lumina Pro** via Polar (`api.polar.sh`, apenas para usuários Pro — usuários gratuitos nunca contatam a Polar e o conteúdo das notas nunca é enviado).

---

## Recursos detalhados (clique para expandir)

<details>
<summary><b>Chat Multi-LLM, Projetos, Memória e Skills</b></summary>

- **Troca flexível de modelos:** Converse com provedores na nuvem (Desktop e Mobile) ou LLMs locais via Ollama / LM Studio (Desktop) em um painel lateral dedicado.
- **Projetos:** Agrupe notas, pastas e instruções de sistema por projeto para manter o foco no contexto certo.
- **Memória IA:** Salve preferências e informações importantes entre sessões sem precisar se repetir.
- **Skills reutilizáveis:** Defina e acione fluxos em Markdown sob medida para escrita, pesquisa ou código.
- **Contexto rápido:** Selecione texto no editor e clique com o botão direito para enviá-lo direto ao chat.
</details>

<details>
<summary><b>Integração com Agentes CLI de terminal — Apenas Desktop</b></summary>

- **Agentes suportados:** Anthropic **Claude Code**, Google **Antigravity**, **OpenCode** e OpenAI **Codex**.
- **Alternância Leitura / Edição:** Troque entre **👁️ Somente leitura** (exploração segura sem alterar arquivos) e **✏️ Modo Edição** direto na barra do chat.
- **Visibilidade em tempo real:** Acompanhe blocos de raciocínio recolhíveis em streaming, progresso das ferramentas e links clicáveis para arquivos modificados.
- **Contexto e sincronização externa:** Envia automaticamente a nota ativa e anexos ao CLI e opcionalmente sincroniza configurações MCP para uso no terminal externo.
</details>

<details>
<summary><b>RAG sem configuração, Smart Discovery, Grafo Semântico e Canvas</b></summary>

- **Embeddings locais offline (Desktop):** Modelo multilíngue integrado indexa seu cofre automaticamente em segundo plano e sincroniza em tempo real (`watch`). No Mobile, selecione um modelo de embeddings na nuvem nas configurações.
- **Smart Discovery:** Exibe notas semanticamente relacionadas enquanto você escreve, alerta sobre possíveis duplicatas e insere tags ou `[[wikilinks]]` em um clique.
- **Grafo Semântico e Canvas:** Explore conexões por significado na visualização de Grafo Semântico ou gere quadros Obsidian Canvas direto das suas notas e clusters.
</details>

<details>
<summary><b>IA inline no editor (Ações Rápidas, Barra de Prompt e Autocompletar)</b></summary>

- **Ações Rápidas:** Selecione texto para resumir, traduzir, revisar, explicar ou rodar prompts personalizados sem sair do editor.
- **Barra de Prompt inline:** Abra uma barra no cursor para reescrever, expandir ou gerar conteúdo com prévia Diff inline.
- **Autocompletar fantasma:** Sugestões contextuais de continuação enquanto você digita *(Desktop e Tablet)*.
</details>

<details>
<summary><b>Modo Agente e MCP bidirecional</b></summary>

- **Fluxos autônomos no cofre:** Ative o Modo Agente (`/mcp`) para que a IA pesquise, leia, organize, edite notas, gerencie notas diárias (incluindo consulta por intervalo de datas), busque na web e execute comandos shell no Desktop.
- **Também funciona com LLMs locais:** Inclui um parser de ferramentas baseado em texto para rodar bem até em modelos locais.
- **MCP bidirecional *(Cliente externo e servidor HTTP local: apenas Desktop)*:** Conecte servidores MCP externos (GitHub, bancos de dados, web) dentro do Obsidian ou exponha seu cofre ao Claude Desktop e Cursor.
- **Proteções integradas:** Revisão Diff inline, cartões de aprovação HITL, backups automáticos e limites configuráveis protegem seu cofre.
- **Ferramentas Pro de Agente e MCP (24 ferramentas):** Com o Lumina Pro você nem precisa abrir cada estúdio — basta pedir em linguagem natural no chat do Lumina ou em apps de IA externos (Claude Code, Claude Desktop, Cursor), ex.: *"Escreva uma retrospectiva mensal das minhas notas diárias do mês passado"*, *"Faça uma pesquisa profunda sobre este tema no meu cofre e na web"*, *"Resuma este vídeo do YouTube em uma nota"* ou *"Audite a saúde do cofre, mescle duplicatas e corrija links quebrados."*
</details>

<details>
<summary><b>Comparador de Modelos (Split Chat) — Grátis · Pro</b></summary>

- **Grátis (Básico):** Compare respostas de **2 modelos** lado a lado usando o mesmo prompt e contexto do cofre.
- **Lumina Pro:** Expanda para **até 4 modelos simultâneos**, votação anônima **Blind Arena**, continuação da conversa a partir da resposta escolhida e exportação de relatórios em Markdown.
</details>

<details>
<summary><b>Estúdio em Lote (Batch Studio) — Grátis · Pro</b></summary>

- **Grátis (Básico):** Execute transformações de IA em lote (tags, resumos, frontmatter etc.) em **até 5 notas por execução** com prévia Diff.
- **Lumina Pro:** Processamento de **todo o cofre**, **aplicação em massa com um clique**, **prompts personalizados** e **monitoramento automático de pastas em segundo plano** para processar novas notas automaticamente.
</details>

<details>
<summary><b>Voz para Nota IA (Voice-to-Note) — Grátis · Pro</b></summary>

- **Grátis (Básico):** Grave, envie ou arraste áudios na aba **Estúdio de Voz** *(continua em uma pílula flutuante ao fechar)* com **até 5 min de transcrição gratuita** *(gravações mais longas continuam salvando o áudio completo com segurança; arquivos >5 min exigem Pro)* e 3 modelos básicos *(Ditado literal, Nota organizada, Diário)*. Inclui **legendas e anotações ao vivo**, **revisão de rascunho** *(player com timestamps clicáveis, prévia/edição, reformatação instantânea)*, **3 destinos de salvamento** *(nova nota, Nota Diária ou nota existente)* e Whisper local *(Desktop)* ou STT na nuvem *(fila adiada no Mobile)*.
- **Lumina Pro:** Desbloqueie **transcrição ilimitada e arquivos de áudio longos**, modelos de **Reunião / Aula** e **`.md` personalizados do cofre**, **`[[wikilinks]]` automáticos** e **vocabulário personalizado**.
</details>

<details>
<summary><b>Fonte para Nota (Source-to-Note) — Grátis · Pro</b></summary>

- **Grátis (Básico):** Capture **vídeos do YouTube** *(até 15 min)*, **páginas web** e **PDFs** *(até 10 páginas, com seleção de intervalo)* — sintetize **até 2 fontes** por execução com 4 modelos integrados *(Recorte bruto, Resumo IA, Notas de aula, Plano de ação)*, `[[wikilinks]]` determinísticos, refinamento rápido de rascunho e captura via bookmarklet do navegador ou URI `obsidian://lumina-capture`.
- **Lumina Pro:** Combine **até 10 fontes** *(nota sintetizada ou criação em lote)*, processe vídeos e PDFs sem limite via **Map-Reduce**, importe **DOCX / EPUB / PPTX** e **playlists do YouTube**, desbloqueie modelos Pro *(Revisão de artigo, Comparação multifonte, Nota atômica)* e **modelos `.md` personalizados do cofre**, e conecte notas com **sugestões RAG semânticas e backlinks em MOCs**.
</details>

<details>
<summary><b>Saúde do cofre (Vault Health) — Grátis · Pro</b></summary>

- **Grátis (Básico):** Escaneie seu cofre para obter uma **pontuação de saúde** em 5 categorias — duplicatas semânticas *(comparação lado a lado)*, notas órfãs *(inserção individual de `[[wikilink]]`)*, links quebrados *(candidatos locais)*, tags fragmentadas e frontmatter ausente *(com prévia Diff)*, e tarefas ou notas de caixa de entrada antigas.
- **Lumina Pro:** Desbloqueie **Mesclagem inteligente com IA** para duplicatas *(com migração automática de backlinks e arquivamento/lixeira)*, **Resgate em massa de notas órfãs** *(links contextuais com IA, agrupamento em MOC e limpeza em lote)*, **correção em massa de links quebrados via RAG**, **normalização em massa de tags**, **migração de caixa de entrada e Relatórios de limpeza IA**, além de **reversão em um clique** pelo histórico.
</details>

<details>
<summary><b>Pesquisa Profunda (Deep Research) — Grátis · Pro</b></summary>

- **Grátis (Básico):** Execute pesquisa **Quick** em rodada única nos escopos **Cofre, Web ou Híbrido** *(até 3 subperguntas editáveis, até 8 fontes do cofre + 5 trechos da web)* com 2 modelos integrados *(Resumo executivo, Relatório completo)*, filtro por pastas, verificação determinística de citações `[Ek]` *(removendo citações alucinadas)*, referências automáticas, histórico de sessões salvas e desfazer salvamento em um clique.
- **Lumina Pro:** Desbloqueie **Análise de lacunas (Gap Analysis)** em múltiplas rodadas **Standard** *(2 rodadas, até 5 subperguntas)* e **Deep** *(3 rodadas, até 8 subperguntas)*, até **40 fontes do cofre + 20 páginas web com extração de texto completo**, 3 modelos Pro especializados *(Matriz comparativa, Revisão de literatura, Memorando de decisão)* e **modelos `.md` personalizados do cofre**, callouts de **conflitos de fontes e lacunas de conhecimento** e **backlinks automáticos em MOCs**.
</details>

<details>
<summary><b>Nota Diária IA (Daily Note AI) — Grátis · Pro</b></summary>

- **Grátis (Básico):** Detecta automaticamente as configurações de **Daily Notes** ou **Periodic Notes** do Obsidian. Gere **Briefings matinais** *(a partir de notas diárias recentes, tarefas pendentes, notas modificadas recentemente e Memória IA opcional)* e **Fechamentos noturnos** *(destaques do dia, tarefas concluídas vs. abertas e notas modificadas)* inseridos com segurança como callouts recolhíveis com seleção de cabeçalho e desfazer em um clique — além de **Retrospectivas semanais IA (até 7 dias)** com citações `[[wikilink]]` verificadas, detecção de tarefas recorrentes e sincronização seletiva com **Memória IA**.
- **Lumina Pro:** Desbloqueie retrospectivas **mensais e de período personalizado (até 90 dias)** *(com **Map-Reduce** automático em blocos de 7 dias para períodos longos)*, **modelos `.md` personalizados do cofre** para briefings, fechamentos e retrospectivas *(com modelos iniciais em um clique)*, e consulta de notas diárias de até **90 dias** mais automação de briefings e retrospectivas via MCP.
</details>

---

## Lumina Pro

Todos os recursos principais do Lumina continuam gratuitos para sempre, e os sete fluxos abaixo também podem ser usados no modo básico gratuito. Atualize para o **Lumina Pro** (**compra única**, até 30 dias offline entre verificações online) quando quiser escala para o cofre inteiro e automação avançada — continuando com suas próprias chaves de API ou modelos locais.

| Recurso | Grátis (Básico) | Lumina Pro (Licença de compra única) |
| :--- | :--- | :--- |
| **Comparador de Modelos (Split Chat)** | Comparação lado a lado de 2 modelos | Até **4 modelos**, votação Blind Arena, continuar pela resposta escolhida e exportação em Markdown |
| **Estúdio em Lote** | Processamento em lote de até 5 notas por vez | **Processamento do cofre inteiro**, aplicação em um clique, prompts personalizados e monitoramento automático de pastas |
| **Voz para Nota IA** | Até 5 min de transcrição gratuita *(gravações >5 min salvam o áudio completo)*, 3 modelos básicos *(Literal, Organizada, Diário)* e revisão de rascunho | **Transcrição ilimitada e arquivos longos**, modelos Reunião / Aula e `.md` personalizados, `[[wikilinks]]` automáticos e vocabulário personalizado |
| **Fonte para Nota** | Até 2 fontes (YouTube ≤15 min, web, PDF ≤10 p.) e 4 modelos básicos | Até **10 fontes** (síntese ou lote), **Map-Reduce** ilimitado, **DOCX/EPUB/PPTX** e playlists do YouTube, modelos Pro e `.md` personalizados, RAG semântico e links MOC |
| **Saúde do cofre** | Pontuação de saúde e varredura completa em 5 categorias (duplicatas, órfãs, links quebrados, tags/meta, tarefas antigas) | **Mesclagem inteligente IA** (com migração de backlinks), correção em massa de links e tags, resgate de órfãs, Relatórios de limpeza IA e reversão em um clique |
| **Pesquisa Profunda** | Pesquisa Quick de 1 rodada (≤3 subperguntas, ≤8 notas + 5 trechos web), 2 modelos básicos e verificação de citações | Análise de lacunas multirrodada **Standard e Deep** (≤8 subperguntas), até **40 notas + 20 páginas web completas**, modelos Pro e `.md` personalizados, callouts de conflitos/lacunas e backlinks MOC |
| **Nota Diária IA** | Briefing matinal, fechamento noturno, retrospectiva semanal (≤7 dias), sync Memória IA e desfazer | Retrospectivas **mensais e personalizadas (≤90 dias)** com **Map-Reduce**, além de **modelos `.md` personalizados** para briefings e retrospectivas |
| **Automação por Agente e MCP externo** | Ferramentas MCP básicas de leitura/escrita, busca, RAG e notas diárias (incluindo intervalo ≤7 dias) | **Execute 24 ferramentas Pro em linguagem natural no chat ou em apps de IA externos (Claude Code, Claude Desktop, Cursor)** — pesquisa profunda, briefings diários e retrospectivas, captura de fontes, transcrição de áudio, diagnóstico e reparo do cofre, fila em lote e exportação de Canvas semântico *(com aprovação e reversão)* |

<p align="left">
  <a href="https://buy.polar.sh/polar_cl_sItwiVKWVsHP1zSy5TCMLFbrf6XN7tY7IpogO15xW2n"><img src="https://img.shields.io/badge/%E2%9C%A6%20Get%20Lumina%20Pro-One--Time%20License-7C3AED?style=for-the-badge" alt="Obter Lumina Pro" /></a>
</p>

Preço Early Bird: **$19 pagamento único** *(preço regular previsto: $29 · sem assinatura)*.

---

## Modo de depuração e relato de bugs

Ative as **Configurações Avançadas** e ligue o **Modo de Depuração** em **Configurações > Diversos e Extensões** para inspecionar os logs internos do plugin.

Ao relatar um problema, inclua por favor:
- **Seu sistema operacional** (Windows, macOS, Linux, iOS ou Android)
- **Provedor de IA e modelo** (ex.: OpenAI / gpt-4o, Ollama / llama3)
- **Log de erro copiado ou baixado** do Modo de Depuração *(remova qualquer conteúdo pessoal/sensível antes de enviar)*

👉 **[Relatar um bug (GitHub Issues)](https://github.com/lumina-apps/obsidian-lumina/issues)**

---

## Apoio e comunidade

Lumina é um projeto open source mantido ativamente. Se o Lumina melhorou seu fluxo de trabalho, deixar uma estrela ou patrocinar o desenvolvimento no GitHub ajuda o projeto a continuar crescendo!

<p align="left">
  <a href="https://github.com/sponsors/lumina-apps"><img src="https://img.shields.io/badge/GitHub%20Sponsors-Sponsor-EA4AAA?style=for-the-badge&logo=githubsponsors&logoColor=white" alt="GitHub Sponsors" /></a>
  <a href="https://github.com/lumina-apps/obsidian-lumina"><img src="https://img.shields.io/github/stars/lumina-apps/obsidian-lumina?style=for-the-badge&logo=github&color=yellow" alt="GitHub Stars" /></a>
</p>
