# Lumina: Asistente de IA Todo en Uno (RAG + MCP + Agentes CLI)

**`Lumina` es un plugin de asistente de IA todo en uno para Obsidian que transforma tu bóveda en un espacio de trabajo completo con IA, combinando chat multi-LLM (nube y local), agentes CLI de terminal, RAG sin configuración, IA en línea en el editor, agentes autónomos y MCP bidireccional.**

> **✨ Funciones principales de IA — 100% gratis** — Chat, RAG, Smart Discovery, IA en línea, Modo Agente, MCP y agentes CLI son completamente gratuitos usando tus propias claves API o modelos locales.
>
> **⚡ Lumina Pro opcional** — Comparador de Modelos, Estudio por Lotes, Voz a Nota IA, Fuente a Nota, Salud de la bóveda, Investigación Profunda y Nota Diaria IA también se pueden usar gratis en su modo básico; una licencia Pro de pago único desbloquea escala de bóveda completa, investigación multirronda, resúmenes periódicos, automatización avanzada y herramientas Pro de Agente/MCP.

<p align="center">
  <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/README.md">English</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_KO.md">한국어</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_JA.md">日本語</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_ZH.md">简体中文</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_ZH_TW.md">繁體中文</a> | <b>Español</b> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_DE.md">Deutsch</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_FR.md">Français</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_PT.md">Português</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_RU.md">Русский</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_IT.md">Italiano</a>
</p>

<p align="center">
  <a href="obsidian://show-plugin?id=lumina"><img src="https://img.shields.io/badge/dynamic/json?logo=obsidian&logoColor=white&color=7C3AED&label=Obsidian%20Downloads&query=%24%5B%22lumina%22%5D.downloads&url=https%3A%2F%2Fraw.githubusercontent.com%2Fobsidianmd%2Fobsidian-releases%2Fmaster%2Fcommunity-plugin-stats.json&style=for-the-badge" alt="Obsidian Downloads" /></a>
  <a href="https://github.com/lumina-apps/obsidian-lumina/releases"><img src="https://img.shields.io/github/v/release/lumina-apps/obsidian-lumina?style=for-the-badge&logo=github&color=2563EB" alt="Latest Release" /></a>
  <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/LICENSE"><img src="https://img.shields.io/github/license/lumina-apps/obsidian-lumina?style=for-the-badge&color=059669" alt="License" /></a>
</p>

![Demo de Lumina](readme.gif)

---

## Funciones de un vistazo

| Función | Descripción | Plan | Plataforma |
| :--- | :--- | :---: | :---: |
| **Chat Multi-LLM** | Panel lateral sensible al contexto con modelos en la nube, LLM locales, adjuntos multimodales y selección de notas. | Gratis | 💻 Escritorio · 📱 Móvil* |
| **Agentes CLI de terminal** | Ejecuta Claude Code, Antigravity, OpenCode o Codex dentro de Obsidian con interruptor Solo lectura/Edición y razonamiento en vivo. | Gratis | 💻 Solo escritorio |
| **RAG sin configuración y Smart Discovery** | Indexación automática, búsqueda semántica, alertas de duplicados e inserción en un clic de etiquetas y enlaces relacionados. | Gratis | 💻 Escritorio · 📱 Móvil* |
| **IA en línea en el editor** | Selecciona texto para Acciones Rápidas (resumir, traducir, corregir), usa la barra de prompts en línea o autocompletado fantasma. | Gratis | 💻 Escritorio · 📱 Móvil* |
| **Modo Agente y MCP** | Lectura/edición autónoma de notas, notas diarias, búsqueda web y MCP bidireccional con revisión Diff en línea y tarjetas de aprobación. | Gratis | 💻 Escritorio · 📱 Móvil* |
| **Memoria IA, Skills y Proyectos** | Memoria persistente entre sesiones, skills reutilizables en Markdown e instrucciones y carpetas de contexto por proyecto. | Gratis | 💻 Escritorio · 📱 Móvil |
| **Grafo Semántico y Canvas** | Explora grupos temáticos en un grafo semántico y exporta notas o subgrafos directamente a Obsidian Canvas. | Gratis | 💻 Escritorio · 📱 Móvil |
| **Comparador de Modelos (Split Chat)** | Compara respuestas de varios modelos de IA lado a lado y evalúalos con votación Blind Arena. | Gratis · Pro | 💻 Escritorio · 📱 Móvil |
| **Estudio por Lotes (Batch Studio)** | Aplica tareas de IA en masa — etiquetado, resúmenes, limpieza de frontmatter y vigilancia automática de carpetas. | Gratis · Pro | 💻 Escritorio · 📱 Móvil |
| **Voz a Nota IA (Voice-to-Note)** | Graba voz o transcribe audio en el Estudio de Voz con subtítulos en vivo, revisión de borrador y plantillas. | Gratis · Pro | 💻 Escritorio · 📱 Móvil* |
| **Fuente a Nota (Source-to-Note)** | Convierte videos de YouTube, artículos web, PDF y documentos en notas estructuradas y enlazadas en Obsidian. | Gratis · Pro | 💻 Escritorio · 📱 Móvil |
| **Salud de la bóveda (Vault Health)** | Audita tu bóveda en busca de duplicados semánticos, notas huérfanas, enlaces rotos, etiquetas fragmentadas y tareas pendientes antiguas — y repáralos con fusión IA en un clic. | Gratis · Pro | 💻 Escritorio · 📱 Móvil* |
| **Investigación Profunda (Deep Research)** | Ejecuta investigaciones estructuradas en varios pasos en tu bóveda y en la web con planes editables, citas en línea verificadas y generación de informes Markdown. | Gratis · Pro | 💻 Escritorio · 📱 Móvil* |
| **Nota Diaria IA (Daily Note AI)** | Genera resúmenes matutinos, cierres nocturnos y retrospectivas periódicas con citas `[[wikilink]]`, seguimiento de tareas y sincronización con Memoria IA. | Gratis · Pro | 💻 Escritorio · 📱 Móvil |

<sub>\* <b>Notas de plataforma:</b> Los LLM locales (Ollama, LM Studio), agentes CLI de terminal, servidores MCP externos y servidor HTTP MCP local, ejecución de comandos de shell, embeddings locales sin conexión y Whisper STT local requieren escritorio. En móvil se utilizan LLM en la nube, embeddings en la nube (para RAG, Smart Discovery, Salud de la bóveda e Investigación Profunda) y STT en la nube — o captura diferida sincronizada con escritorio — para Voz a Nota IA. El autocompletado fantasma funciona en escritorio y tablet.</sub>

**Proveedores compatibles:**
- **Nube (BYOK):** Google Gemini, OpenAI, Anthropic, Groq, OpenRouter y cualquier API compatible con OpenAI
- **Local (Escritorio):** Ollama, LM Studio y servidores locales compatibles con OpenAI
- **Agentes CLI (Escritorio):** Claude Code, Antigravity, OpenCode, Codex

---

## Inicio rápido

### Ruta 1: Empieza en 3 pasos (recomendado para principiantes)
1. Instala y activa Lumina — [**Abrir Lumina en Obsidian**](obsidian://show-plugin?id=lumina)
2. Abre los ajustes de Lumina e introduce una **clave API gratuita** (o conecta tu proveedor preferido):
   - [Obtener clave API de Google Gemini (Gratis)](https://aistudio.google.com/app/apikey)
   - [Obtener clave API de Groq (Gratis)](https://console.groq.com/keys)
3. Abre cualquier nota y haz una pregunta en el panel lateral derecho. *(En escritorio, la indexación RAG local comienza automáticamente en segundo plano.)*

### Ruta 2: Flujos avanzados (Agentes CLI y Modo Agente)
1. En **Ajustes > Conexiones y modelos**, conecta un **Agente CLI** (`Claude Code`, `Antigravity`, `OpenCode`, `Codex`), un LLM local o un modelo en la nube.
2. Selecciona un agente CLI en el panel de chat (con interruptor **👁️ Solo lectura** / **✏️ Edición**) o escribe `/mcp` para activar el **Modo Agente**.
3. Da instrucciones multipaso como: *"Busca todas las notas de reuniones de esta semana y genera una nota resumen con tareas pendientes."*

> **¿Tienes una clave de Lumina Pro?** Introdúcela en **Ajustes > Varios y extensiones > Licencia de Lumina Pro** para activar al instante todas las funciones Pro.

> [!IMPORTANT]
> **Privacidad y seguridad**
> - **Almacenamiento cifrado de claves:** Todas las claves API y licencias de Lumina Pro nunca se guardan en texto plano; se almacenan de forma segura y local mediante `SecretStorage` integrado en Obsidian.
> - **Sin conexión y prioridad local:** Una vez activada, tu licencia de Lumina Pro funciona sin conexión hasta 30 días (con reverificación periódica en línea). Al usar embeddings locales y LLM locales, tus notas nunca salen de tu dispositivo.
> - **Protección de la bóveda (HITL):** Las ediciones de archivos requieren **revisión Diff en línea** con copias de seguridad automáticas, y las acciones sensibles (crear, eliminar, mover, comandos de shell) exigen confirmación en **tarjetas de aprobación en línea**.
> - **Uso de red externa y sin telemetría:** Lumina **no recopila análisis ni telemetría**. Las solicitudes externas solo se realizan cuando configuras proveedores de IA en la nube, búsqueda web o MCP externos, al obtener URLs que introduces explícitamente en Fuente a Nota (páginas web / subtítulos y listas de reproducción de YouTube) o páginas web durante Investigación Profunda (cuando el alcance Web está activado), al descargar por primera vez modelos locales opcionales (embeddings locales / Whisper local) en escritorio, o al activar y verificar periódicamente una licencia de **Lumina Pro** a través de Polar (`api.polar.sh`, solo para usuarios Pro — los usuarios gratuitos nunca contactan con Polar y el contenido de tus notas nunca se envía).

---

## Funciones detalladas (haz clic para expandir)

<details>
<summary><b>Chat Multi-LLM, Proyectos, Memoria y Skills</b></summary>

- **Cambio flexible de modelos:** Conversa con modelos en la nube (escritorio y móvil) o LLM locales mediante Ollama / LM Studio (escritorio) desde un panel lateral dedicado.
- **Proyectos:** Agrupa notas, carpetas e instrucciones personalizadas por proyecto para mantener siempre el contexto adecuado.
- **Memoria IA:** Guarda preferencias y datos clave entre conversaciones para no repetirte.
- **Skills reutilizables:** Define e invoca flujos de trabajo en Markdown adaptados a tu escritura, investigación o programación.
- **Contexto rápido:** Selecciona texto en el editor y haz clic derecho para enviarlo directamente al chat.
</details>

<details>
<summary><b>Integración de Agentes CLI de terminal — Solo escritorio</b></summary>

- **Agentes compatibles:** Anthropic **Claude Code**, Google **Antigravity**, **OpenCode** y OpenAI **Codex**.
- **Interruptor Solo lectura / Edición:** Alterna entre **👁️ Solo lectura** (exploración segura sin modificar archivos) y **✏️ Modo edición** desde la barra del chat.
- **Visibilidad en tiempo real:** Muestra bloques de razonamiento plegables en streaming, progreso de herramientas y accesos directos a los archivos modificados.
- **Contexto y sincronización externa:** Pasa automáticamente la nota activa y los adjuntos al CLI, y sincroniza opcionalmente la configuración MCP para sesiones en tu terminal externa.
</details>

<details>
<summary><b>RAG sin configuración, Smart Discovery, Grafo Semántico y Canvas</b></summary>

- **Embeddings locales sin conexión (Escritorio):** Un modelo multilingüe local integrado indexa tu bóveda automáticamente y la mantiene sincronizada en tiempo real (`watch`). En móvil, selecciona un modelo de embeddings en la nube para activar RAG.
- **Smart Discovery:** Muestra notas semánticamente relacionadas mientras escribes, advierte sobre posibles duplicados y permite insertar etiquetas o `[[enlaces]]` en un clic.
- **Grafo Semántico y Canvas:** Explora relaciones por significado en la vista de Grafo Semántico o genera tableros de Obsidian Canvas directamente desde tus notas y clústeres.
</details>

<details>
<summary><b>IA en línea en el editor (Acciones Rápidas, Barra de Prompts y Autocompletado)</b></summary>

- **Acciones Rápidas:** Selecciona texto para resumir, traducir, corregir, explicar o ejecutar prompts personalizados sin salir del editor.
- **Barra de Prompts en línea:** Invoca una barra en el cursor para reescribir, ampliar o generar contenido con vista previa Diff en línea.
- **Autocompletado fantasma:** Sugerencias contextuales mientras escribes *(escritorio y tablet)*.
</details>

<details>
<summary><b>Modo Agente y MCP bidireccional</b></summary>

- **Flujos autónomos en la bóveda:** Activa el Modo Agente (`/mcp`) para que la IA busque, lea, organice, edite notas, gestione notas diarias (incluida la consulta de notas diarias por rango de fechas), busque en la web y ejecute comandos de shell en escritorio.
- **Compatible con LLM locales:** Incluye un analizador de herramientas basado en texto para que el agente funcione con fluidez también en modelos locales.
- **MCP bidireccional *(Cliente externo y servidor HTTP local: solo escritorio)*:** Conecta servidores MCP externos (GitHub, bases de datos, herramientas web) dentro de Obsidian o expón tu bóveda a Claude Desktop y Cursor.
- **Protecciones integradas:** Revisión Diff en línea, tarjetas de aprobación HITL, copias automáticas antes de sobrescribir y límites configurables de ejecución.
- **Herramientas Pro de Agente y MCP (24 herramientas):** Con Lumina Pro ni siquiera necesitas abrir cada estudio — basta con pedirlo en lenguaje natural desde el chat de Lumina o apps de IA externas (Claude Code, Claude Desktop, Cursor), p. ej., *«Redacta una retrospectiva mensual con las notas diarias del mes pasado»*, *«Haz una investigación profunda sobre este tema en mi bóveda y en la web»*, *«Resume este vídeo de YouTube en una nota»* o *«Analiza la salud de la bóveda, fusiona duplicados y corrige enlaces rotos.»*
</details>

<details>
<summary><b>Comparador de Modelos (Split Chat) — Gratis · Pro</b></summary>

- **Gratis (Básico):** Compara respuestas de **2 modelos** lado a lado con el mismo prompt y contexto de la bóveda.
- **Lumina Pro:** Amplía hasta **4 modelos simultáneos**, votación **Blind Arena** anónima, continuación de la conversación desde la respuesta ganadora y exportación de informes en Markdown.
</details>

<details>
<summary><b>Estudio por Lotes (Batch Studio) — Gratis · Pro</b></summary>

- **Gratis (Básico):** Ejecuta transformaciones de IA en lote (etiquetas, resúmenes, frontmatter, etc.) de **hasta 5 notas por ejecución** con vista previa Diff.
- **Lumina Pro:** Procesamiento de **toda la bóveda**, **aplicación masiva en un clic**, **prompts personalizados** y **vigilancia automática de carpetas en segundo plano** para procesar notas nuevas automáticamente.
</details>

<details>
<summary><b>Voz a Nota IA (Voice-to-Note) — Gratis · Pro</b></summary>

- **Gratis (Básico):** Graba, sube o arrastra audio en la pestaña **Estudio de Voz** *(continúa en una píldora flotante al cerrarla)* con **hasta 5 min de transcripción gratuita** *(las grabaciones más largas guardan el audio completo de forma segura; los archivos >5 min requieren Pro)* y 3 plantillas básicas *(Dictado literal, Nota limpia, Diario)*. Incluye **subtítulos y notas en vivo**, **revisión de borrador** *(reproductor con marcas de tiempo, vista previa/edición, reformateo instantáneo)*, **3 destinos de guardado** *(nota nueva, Nota Diaria o nota existente)* y Whisper local *(escritorio)* o STT en la nube *(cola diferida en móvil)*.
- **Lumina Pro:** Desbloquea **transcripción ilimitada y archivos de audio largos**, plantillas **Reunión / Clase** y **`.md` personalizadas de la bóveda**, **`[[wikilinks]]` automáticos** y **vocabulario personalizado**.
</details>

<details>
<summary><b>Fuente a Nota (Source-to-Note) — Gratis · Pro</b></summary>

- **Gratis (Básico):** Captura **videos de YouTube** *(hasta 15 min)*, **páginas web** y **PDF** *(hasta 10 páginas, con selección de rango)* — sintetiza **hasta 2 fuentes** por ejecución con 4 plantillas integradas *(Recorte sin procesar, Resumen con IA, Apuntes de clase, Plan de acción)*, `[[wikilinks]]` deterministas, refinamiento rápido del borrador y captura con bookmarklet de navegador o URI `obsidian://lumina-capture`.
- **Lumina Pro:** Combina **hasta 10 fuentes** *(nota sintetizada o creación por lotes)*, procesa videos y PDF sin límite mediante **Map-Reduce**, importa **DOCX / EPUB / PPTX** y **listas de reproducción de YouTube**, desbloquea plantillas Pro *(Revisión de artículo, Comparación multifuente, Nota atómica)* y **plantillas `.md` personalizadas de la bóveda**, y conecta notas con **sugerencias RAG semánticas y backlinks a MOC**.
</details>

<details>
<summary><b>Salud de la bóveda (Vault Health) — Gratis · Pro</b></summary>

- **Gratis (Básico):** Escanea tu bóveda para obtener una **puntuación de salud** en 5 categorías: duplicados semánticos *(comparación lado a lado)*, notas huérfanas *(con inserción individual de `[[wikilink]]`)*, enlaces rotos *(candidatos locales)*, etiquetas fragmentadas y frontmatter faltante *(con vista previa Diff)*, y tareas pendientes o notas de bandeja de entrada antiguas.
- **Lumina Pro:** Desbloquea **Fusión inteligente con IA** para duplicados *(con migración automática de backlinks y archivo/papelera)*, **Rescate masivo de notas huérfanas** *(enlaces contextuales IA, agrupación en MOC y limpieza en lote)*, **reparación masiva de enlaces rotos con RAG**, **normalización masiva de etiquetas**, **migración de bandeja de entrada e Informes de limpieza IA**, y **reversión en un clic** desde el historial.
</details>

<details>
<summary><b>Investigación Profunda (Deep Research) — Gratis · Pro</b></summary>

- **Gratis (Básico):** Ejecuta investigación **Quick** de una ronda en alcance **Bóveda, Web o Híbrido** *(hasta 3 subpreguntas editables, hasta 8 fuentes de la bóveda + 5 fragmentos web)* con 2 plantillas integradas *(Resumen ejecutivo, Informe completo)*, filtro por carpetas, verificación determinista de citas en línea `[Ek]` *(eliminando citas inventadas)*, referencias automáticas, historial de sesiones guardadas y deshacer guardado en un clic.
- **Lumina Pro:** Desbloquea **Análisis de brechas (Gap Analysis)** multirronda **Standard** *(2 rondas, hasta 5 subpreguntas)* y **Deep** *(3 rondas, hasta 8 subpreguntas)*, hasta **40 fuentes de la bóveda + 20 páginas web con extracción de texto completo**, 3 plantillas Pro especializadas *(Matriz comparativa, Revisión bibliográfica, Memo de decisión)* y **plantillas `.md` personalizadas de la bóveda**, callouts de **conflictos entre fuentes y brechas de conocimiento**, y **backlinks automáticos a MOC**.
</details>

<details>
<summary><b>Nota Diaria IA (Daily Note AI) — Gratis · Pro</b></summary>

- **Gratis (Básico):** Detecta automáticamente la configuración de **Daily Notes** o **Periodic Notes** de Obsidian. Genera **Resúmenes matutinos** *(a partir de notas diarias recientes, tareas arrastradas, notas modificadas recientemente y Memoria IA opcional)* y **Cierres nocturnos** *(logros del día, tareas completadas vs. pendientes y notas modificadas)* insertados de forma segura como callouts plegables con selección de encabezado y deshacer en un clic — además de **Retrospectivas semanales IA (hasta 7 días)** con citas `[[wikilink]]` verificadas, detección de tareas recurrentes y sincronización selectiva con **Memoria IA**.
- **Lumina Pro:** Desbloquea retrospectivas **mensuales y de rango personalizado (hasta 90 días)** *(con **Map-Reduce** automático en bloques de 7 días para periodos largos)*, **plantillas `.md` personalizadas de la bóveda** para resúmenes, cierres y retrospectivas *(con plantillas iniciales en un clic)*, y consulta de notas diarias de hasta **90 días** más automatización de resúmenes y retrospectivas por MCP.
</details>

---

## Lumina Pro

Todas las funciones principales de Lumina son gratuitas para siempre, y las siete herramientas siguientes también pueden usarse en su modo básico gratuito. Actualiza a **Lumina Pro** (**pago único**, hasta 30 días sin conexión entre comprobaciones en línea) cuando necesites escala de bóveda completa y automatización avanzada, manteniendo tus propias claves API o modelos locales.

| Función | Gratis (Básico) | Lumina Pro (Licencia de pago único) |
| :--- | :--- | :--- |
| **Comparador de Modelos (Split Chat)** | Comparación lado a lado de 2 modelos | Hasta **4 modelos**, votación Blind Arena, continuar desde la respuesta ganadora y exportación a Markdown |
| **Estudio por Lotes** | Procesamiento en lote de hasta 5 notas por vez | **Procesamiento de toda la bóveda**, aplicación en un clic, prompts personalizados y vigilancia automática de carpetas |
| **Voz a Nota IA** | Hasta 5 min de transcripción gratuita *(las grabaciones >5 min guardan el audio completo)*, 3 plantillas básicas *(Literal, Nota limpia, Diario)* y revisión de borrador | **Transcripción ilimitada y archivos largos**, plantillas Reunión / Clase y `.md` personalizadas, `[[wikilinks]]` automáticos y vocabulario personalizado |
| **Fuente a Nota** | Hasta 2 fuentes (YouTube ≤15 min, web, PDF ≤10 p.) y 4 plantillas básicas | Hasta **10 fuentes** (síntesis o lote), **Map-Reduce** ilimitado, **DOCX/EPUB/PPTX** y listas de YouTube, plantillas Pro y `.md` personalizadas, RAG semántico y enlaces MOC |
| **Salud de la bóveda** | Puntuación de salud y escaneo completo en 5 categorías (duplicados, huérfanas, enlaces rotos, etiquetas/meta, tareas antiguas) | **Fusión inteligente IA** (con migración de backlinks), reparación masiva de enlaces y etiquetas, rescate de huérfanas, Informes de limpieza IA y reversión en un clic |
| **Investigación Profunda** | Investigación Quick de 1 ronda (≤3 subpreguntas, ≤8 notas + 5 fragmentos web), 2 plantillas básicas y verificación de citas | Análisis de brechas multirronda **Standard y Deep** (≤8 subpreguntas), hasta **40 notas + 20 webs completas**, plantillas Pro y `.md` personalizadas, callouts de conflictos/brechas y backlinks MOC |
| **Nota Diaria IA** | Resumen matutino, cierre nocturno, retrospectiva semanal (≤7 días), sincronización Memoria IA y deshacer | Retrospectivas **mensuales y personalizadas (≤90 días)** con **Map-Reduce**, más **plantillas `.md` personalizadas** para resúmenes, cierres y retrospectivas |
| **Automatización con Agente y MCP externo** | Herramientas MCP básicas de lectura/escritura, búsqueda, RAG y notas diarias (incluido rango de ≤7 días) | **Ejecuta 24 herramientas Pro en lenguaje natural desde el chat o apps de IA externas (Claude Code, Claude Desktop, Cursor)** — investigación profunda, resúmenes diarios y retrospectivas, captura de fuentes, transcripción de audio, diagnóstico y reparación de la bóveda, cola por lotes y exportación de Canvas semántico *(con aprobación y reversión)* |

<p align="left">
  <a href="https://buy.polar.sh/polar_cl_sItwiVKWVsHP1zSy5TCMLFbrf6XN7tY7IpogO15xW2n"><img src="https://img.shields.io/badge/%E2%9C%A6%20Get%20Lumina%20Pro-One--Time%20License-7C3AED?style=for-the-badge" alt="Obtener Lumina Pro" /></a>
</p>

Precio de lanzamiento (Early Bird): **$19 pago único** *(precio regular previsto: $29 · sin suscripción)*.

---

## Modo de depuración y reporte de errores

Activa **Ajustes avanzados** y luego **Modo de depuración** en **Ajustes > Varios y extensiones** para inspeccionar los registros internos del plugin.

Al reportar un problema, incluye por favor:
- **Tu sistema operativo** (Windows, macOS, Linux, iOS o Android)
- **Proveedor de IA y modelo** (p. ej., OpenAI / gpt-4o, Ollama / llama3)
- **Registro de error copiado o descargado** desde el Modo de depuración *(elimina cualquier contenido personal o sensible antes de enviarlo)*

👉 **[Reportar un error (GitHub Issues)](https://github.com/lumina-apps/obsidian-lumina/issues)**

---

## Apoyo y comunidad

Lumina es un proyecto de código abierto mantenido de forma activa. Si Lumina mejora tu flujo de trabajo, dejar una estrella o patrocinar el desarrollo en GitHub ayuda a seguir haciendo crecer el proyecto.

<p align="left">
  <a href="https://github.com/sponsors/lumina-apps"><img src="https://img.shields.io/badge/GitHub%20Sponsors-Sponsor-EA4AAA?style=for-the-badge&logo=githubsponsors&logoColor=white" alt="GitHub Sponsors" /></a>
  <a href="https://github.com/lumina-apps/obsidian-lumina"><img src="https://img.shields.io/github/stars/lumina-apps/obsidian-lumina?style=for-the-badge&logo=github&color=yellow" alt="GitHub Stars" /></a>
</p>
