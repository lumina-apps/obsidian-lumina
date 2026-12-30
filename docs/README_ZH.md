# Lumina：全能型 AI 助手（RAG + MCP + CLI 代理）

**`Lumina` 是一款适用于 Obsidian 的全能型 AI 助手插件，将多 LLM 对话（云端 & 本地）、终端 CLI 代理、零配置 RAG、行内编辑器 AI、自主智能体以及双向 MCP 融为一体，把你的知识库打造成完整的 AI 工作空间。**

> **✨ 核心 AI 功能 100% 免费** — 对话、RAG、智能发现、行内 AI、智能体、MCP 与 CLI 集成等主要功能均可使用你自己的 API 密钥或本地 LLM 免费使用。
>
> **⚡ 可选 Lumina Pro** — 模型对比、批处理工作室、AI 语音笔记、多源笔记化、库健康检查、深度研究与日记 AI 同样可免费使用基础模式；一次性买断的 Pro 许可证仅用于解锁全库大规模处理、多轮深度研究与周期回顾、高级自动化工作流与 Pro 智能体/MCP 工具。

<p align="center">
  <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/README.md">English</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_KO.md">한국어</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_JA.md">日本語</a> | <b>简体中文</b> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_ZH_TW.md">繁體中文</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_ES.md">Español</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_DE.md">Deutsch</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_FR.md">Français</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_PT.md">Português</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_RU.md">Русский</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_IT.md">Italiano</a>
</p>

<p align="center">
  <a href="obsidian://show-plugin?id=lumina"><img src="https://img.shields.io/badge/dynamic/json?logo=obsidian&logoColor=white&color=7C3AED&label=Obsidian%20Downloads&query=%24%5B%22lumina%22%5D.downloads&url=https%3A%2F%2Fraw.githubusercontent.com%2Fobsidianmd%2Fobsidian-releases%2Fmaster%2Fcommunity-plugin-stats.json&style=for-the-badge" alt="Obsidian Downloads" /></a>
  <a href="https://github.com/lumina-apps/obsidian-lumina/releases"><img src="https://img.shields.io/github/v/release/lumina-apps/obsidian-lumina?style=for-the-badge&logo=github&color=2563EB" alt="Latest Release" /></a>
  <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/LICENSE"><img src="https://img.shields.io/github/license/lumina-apps/obsidian-lumina?style=for-the-badge&color=059669" alt="License" /></a>
</p>

![Lumina 演示](readme.gif)

---

## 核心功能一览

| 功能 | 说明 | 版本 | 支持平台 |
| :--- | :--- | :---: | :---: |
| **多 LLM 对话** | 理解笔记上下文的侧边栏 AI 对话，支持云端与本地模型、多模态附件及笔记上下文暂存。 | 免费 | 💻 桌面端 · 📱 移动端* |
| **终端 CLI 代理** | 在 Obsidian 侧边栏直接运行 Claude Code、Antigravity、OpenCode 或 Codex，支持只读/编辑切换与实时思考流。 | 免费 | 💻 仅限桌面端 |
| **零配置 RAG 与智能发现** | 自动后台索引、语义搜索、重复笔记提醒，以及一键插入推荐标签与关联链接。 | 免费 | 💻 桌面端 · 📱 移动端* |
| **行内编辑器 AI** | 选中文本即可触发快捷操作（总结、翻译、润色），支持光标处行内提示栏与幽灵文本自动补全。 | 免费 | 💻 桌面端 · 📱 移动端* |
| **智能体模式与 MCP** | 自主检索编辑笔记、日记联动、内置联网搜索及双向 MCP，全程受行内 Diff 审查与审批卡片保护。 | 免费 | 💻 桌面端 · 📱 移动端* |
| **AI 记忆 · 技能 · 项目** | 跨会话长期记忆、可复用的 Markdown 技能，以及按项目隔离的提示词与上下文文件夹。 | 免费 | 💻 桌面端 · 📱 移动端 |
| **语义图谱与白板 (Canvas)** | 以语义图谱探索知识关联，并将笔记或子图直接导出为 Obsidian 白板。 | 免费 | 💻 桌面端 · 📱 移动端 |
| **模型对比 (Split Chat)** | 并排对比多个 AI 模型的回答，并支持盲测竞技场投票评估。 | 免费 · Pro | 💻 桌面端 · 📱 移动端 |
| **批处理工作室 (Batch Studio)** | 批量对笔记执行 AI 标签、摘要、Frontmatter 清理与后台文件夹自动监控。 | 免费 · Pro | 💻 桌面端 · 📱 移动端 |
| **AI 语音笔记 (Voice-to-Note)** | 在专属语音工作室中录音、转录音频并审阅草稿，一键保存为精简笔记、日记、会议纪要或自定义模板。 | 免费 · Pro | 💻 桌面端 · 📱 移动端* |
| **多源笔记化 (Source-to-Note)** | 将 YouTube 视频、网页文章、PDF 与办公文档转化为结构化且互相关联的 Obsidian 笔记。 | 免费 · Pro | 💻 桌面端 · 📱 移动端 |
| **库健康检查 (Vault Health)** | 全面诊断重复笔记、孤立笔记、失效链接、碎片化标签与滞留任务，并通过 AI 智能合并与一键修复整理知识库。 | 免费 · Pro | 💻 桌面端 · 📱 移动端* |
| **深度研究 (Deep Research)** | 通过可编辑研究计划跨知识库与网页收集证据，生成附带已验证行内引用的结构化 Markdown 研究报告。 | 免费 · Pro | 💻 桌面端 · 📱 移动端* |
| **日记 AI (Daily Note AI)** | 基于近期日记、任务与 AI 记忆生成晨间简报、晚间总结，以及附带 `[[双向链接]]` 引用与 AI 记忆同步的周/月度回顾。 | 免费 · Pro | 💻 桌面端 · 📱 移动端 |

<sub>\* <b>平台说明：</b> 本地 LLM（Ollama、LM Studio）、终端 CLI 代理、外部 MCP 服务器及本地 HTTP MCP 服务器、Shell 命令执行、离线本地嵌入以及本地 Whisper STT 需要桌面端运行环境。移动端可使用云端 LLM、云端嵌入（用于 RAG、智能发现、库健康检查与深度研究）以及云端 STT（或移动端延迟采集并同步至桌面端转换）来使用语音笔记。幽灵文本自动补全支持桌面端和平板端。</sub>

**支持的提供商：**
- **云端 (BYOK)：** Google Gemini、OpenAI、Anthropic、Groq、OpenRouter 以及任意 OpenAI 兼容 API
- **本地 (桌面端)：** Ollama、LM Studio 等本地服务
- **CLI 代理 (桌面端)：** Claude Code、Antigravity、OpenCode、Codex

---

## 快速开始

### 路线 1：3 步上手（推荐新手）
1. 安装并启用 Lumina — [**在 Obsidian 中打开 Lumina**](obsidian://show-plugin?id=lumina)
2. 打开 Lumina 设置并输入**免费 API 密钥**（也可接入你偏好的其他提供商）：
   - [获取 Google Gemini API 密钥（免费）](https://aistudio.google.com/app/apikey)
   - [获取 Groq API 密钥（免费）](https://console.groq.com/keys)
3. 打开任意笔记，在右侧边栏面板向 Lumina 提问即可。*（桌面端会自动在后台开始本地 RAG 索引。）*

### 路线 2：进阶代理工作流（CLI 代理 & 智能体模式）
1. 在 **设置 > 连接与模型设置**中连接**终端 CLI 代理**（`Claude Code`、`Antigravity`、`OpenCode`、`Codex`）、本地 LLM 或云端模型。
2. 在对话面板选择 CLI 代理（支持 **👁️ 只读** / **✏️ 编辑** 切换），或输入 `/mcp` 开启**智能体模式**。
3. 尝试发出多步骤指令，例如：*“找出本周所有会议纪要，并整理成一份行动项汇总笔记。”*

> **已有 Lumina Pro 许可证密钥？** 前往 **设置 > 附加功能与其他 > Lumina Pro 许可证** 输入密钥即可立即启用全部 Pro 功能。

> [!IMPORTANT]
> **隐私与安全**
> - **密钥加密存储：** 你输入的所有 API 密钥与 Lumina Pro 许可证密钥绝不会以明文文件保存，而是通过 Obsidian 内置的 `SecretStorage` 加密存储在本地。
> - **离线可用与本地优先：** 激活后的 Lumina Pro 许可证每次联网验证后最长支持 30 天离线使用（需定期联网重新验证）；使用内置本地嵌入与本地 LLM 时，你的笔记内容不会离开本地设备。
> - **知识库安全机制 (HITL)：** 文件修改需经编辑器**行内 Diff 审查**并自动创建备份；创建、删除、移动文件或执行终端命令等敏感操作必须通过**行内审批卡片**手动确认。
> - **外部网络通信与零遥测：** Lumina **不收集任何统计分析或遥测数据**。外部网络请求仅在以下情况发生：连接您自行配置的云端 AI、网页搜索或外部 MCP 服务；在多源笔记化（Source-to-Note）中抓取您主动提供的 URL（网页与 YouTube 字幕/播放列表）或在深度研究中启用网页范围时抓取网页正文；在桌面端首次下载可选的本地模型（本地嵌入 / 本地 Whisper）；以及激活并定期验证 **Lumina Pro** 许可证密钥（`api.polar.sh`，仅限 Pro 用户——免费用户不会连接 Polar 服务器，且绝不会发送任何笔记内容）。

---

## 详细功能说明（点击展开）

<details>
<summary><b>多 LLM 对话 · 项目 · 记忆 · 技能</b></summary>

- **灵活切换模型：** 在专属侧边栏自由切换云端模型（桌面端 & 移动端）或本地 LLM（Ollama / LM Studio — *仅限桌面端*）。
- **项目管理：** 为不同项目绑定专属笔记、文件夹与系统提示词，让 AI 始终聚焦当前上下文。
- **AI 记忆：** 跨对话记住你的写作偏好与关键背景，无需反复说明。
- **可复用技能：** 创建并调用基于 Markdown 的专属工作流技能，统一写作、研究或编码输出质量。
- **快速上下文：** 在编辑器中选中文本并右键，即可直接送入对话作为上下文提问。
</details>

<details>
<summary><b>终端 CLI 代理集成 — 仅限桌面端</b></summary>

- **支持的代理：** Anthropic **Claude Code**、Google **Antigravity**、**OpenCode**、OpenAI **Codex**。
- **只读 / 编辑安全切换：** 在对话工具栏一键切换 **👁️ 只读模式**（安全查阅与分析，防止改动文件）与 **✏️ 编辑模式**。
- **实时透明展示：** 流式呈现可折叠的思考过程（Thinking）、实时工具执行状态，以及可直接跳转至已修改文件的徽章。
- **笔记上下文与外部同步：** 自动将当前笔记与附件传入 CLI 提示，并可按需同步 MCP 配置，让外部终端里的 CLI 同样能调用 Lumina 知识库工具。
</details>

<details>
<summary><b>零配置 RAG · 智能发现 · 语义图谱与白板</b></summary>

- **离线本地嵌入（桌面端）：** 内置多语言本地嵌入模型，启用后自动后台索引并实时监听同步（`watch` 模式）。移动端可在设置中切换为云端嵌入模型开启 RAG。
- **智能发现 (Smart Discovery)：** 写作时实时呈现语义相关笔记，预警潜在重复文档，并支持一键插入推荐标签与 `[[双向链接]]`。
- **语义图谱与白板：** 通过语义图谱直观查看笔记间的深层关联，并将笔记或图谱簇直接生成 Obsidian Canvas 白板。
</details>

<details>
<summary><b>行内编辑器 AI（快捷操作 · 提示栏 · 自动补全）</b></summary>

- **快捷操作：** 选中文字即可在不打断写作节奏的情况下完成总结、翻译、纠错、解释或运行自定义提示词。
- **行内提示栏：** 在光标处直接唤起提示栏改写、扩写或生成内容，并通过行内 Diff 预览确认。
- **幽灵文本自动补全：** 结合当前文档语境，在输入时实时提供自然续写建议*（支持桌面端与平板端）*。
</details>

<details>
<summary><b>智能体模式与双向 MCP</b></summary>

- **自主知识库工作流：** 通过 `/mcp` 启用智能体模式，让 AI 自主组合笔记搜索、读写、整理、日记联动（含按日期范围读取日记）、联网搜索与桌面端终端命令执行，完成复杂多步任务。
- **同样兼容本地 LLM：** 内置文本工具解析器，本地模型也能顺畅使用智能体能力。
- **双向 MCP *（外部客户端与本地 HTTP 服务器仅限桌面端）*：** 既可在 Obsidian 内接入 GitHub、数据库等外部 MCP 工具，也能向 Claude Desktop、Cursor 等外部 AI 开放你的知识库。
- **多重安全护栏：** 行内 Diff 审查、HITL 审批卡片、覆盖前自动备份，以及可自定义的调用次数与长度上限全面保护你的数据。
- **Lumina Pro 智能体与 MCP 工具（24 项）：** 激活 Pro 后，无需打开各个专用工作室页面，在内置聊天或外部 AI（Claude Code、Claude Desktop、Cursor）中直接用自然语言发指令即可执行所有 Pro 工作流——例如 *“根据上个月的日记写一份月度回顾笔记”*、*“结合知识库和网页对这个主题做一次深度研究”*、*“把这条 YouTube 视频总结成笔记”* 或 *“扫描库健康、合并重复笔记并修复失效链接”*。
</details>

<details>
<summary><b>模型对比 (Split Chat) — 免费 · Pro</b></summary>

- **免费（基础）：** 在同一提示词与笔记上下文下并排对比 **2 个模型**的回复。
- **Lumina Pro：** 扩展至**最多 4 个模型同时对比**、支持隐藏模型名的**盲测竞技场投票**、基于胜出回答**继续对话**，以及将完整对比结果导出为 **Markdown 报告**。
</details>

<details>
<summary><b>批处理工作室 (Batch Studio) — 免费 · Pro</b></summary>

- **免费（基础）：** 每次可对**最多 5 篇笔记**执行批量 AI 处理（标签、摘要、Frontmatter 整理等），并在应用前通过 Diff 预览确认。
- **Lumina Pro：** 支持**全库批量处理**、**一键批量应用**、**自定义批处理提示词**，以及自动处理新笔记的**后台文件夹监控**。
</details>

<details>
<summary><b>AI 语音笔记 (Voice-to-Note) — 免费 · Pro</b></summary>

- **免费（基础）：** 在专属**语音工作室**标签页中一站式完成录音、上传、选择库内音频与拖拽导入*（关闭标签页后自动切换为悬浮胶囊继续运行）*，提供**最长 5 分钟免费转录***（超 5 分钟录音仍完整保存原音频；超 5 分钟音频文件转换需 Pro）*与 3 种基础模板*（逐字听写、精简整理、日记）*。支持**实时字幕与笔记**、**草稿审阅编辑***（时间戳播放跳转、预览/编辑切换、模板即时重排）*、**3 种保存目标***（新建笔记、今日日记、追加至已有笔记）*，以及本地 Whisper*（桌面端）*与云端 STT*（移动端延迟同步队列）*。
- **Lumina Pro：** 解锁**不限时长转录与长音频文件转换**、**会议纪要 / 课堂笔记**与**自定义库 `.md` 模板**、**自动 `[[双向链接]]`**及**自定义词典**。
</details>

<details>
<summary><b>多源笔记化 (Source-to-Note) — 免费 · Pro</b></summary>

- **免费（基础）：** 支持抓取 **YouTube 视频** *（最长 15 分钟）*、**网页文章**与 **PDF** *（最多 10 页，支持自定义页码范围）*，单次可融合**最多 2 个来源**，内置 4 种基础模板*（原始剪藏、AI 基础摘要、课程笔记、执行清单）*、确定性自动 `[[双向链接]]`、草稿快速再优化，以及浏览器书签小工具与 `obsidian://lumina-capture` URI 快速捕获。
- **Lumina Pro：** 支持单次整合**最多 10 个来源**（合并为单篇笔记或批量生成多篇笔记）、不限时长/页数的 **Map-Reduce 大文档处理**、**DOCX / EPUB / PPTX** 文档与 **YouTube 播放列表**批量导入、Pro 专业模板*（论文精读、多源对比、原子笔记）*与**自定义库 `.md` 模板**，以及**语义 RAG 相关笔记推荐与现有 MOC 反向链接自动追加**。
</details>

<details>
<summary><b>库健康检查 (Vault Health) — 免费 · Pro</b></summary>

- **免费（基础）：** 提供**库健康评分**与 5 大维度免费诊断——语义重复笔记*（并排对比）*、孤立笔记*（单个 `[[双向链接]]` 插入）*、失效/未创建链接*（本地候选匹配）*、碎片化标签与缺失 Frontmatter*（Diff 预览）*、滞留任务与收件箱笔记。
- **Lumina Pro：** 解锁含反向链接自动迁移与归档/回收站清理的 **AI 智能合并**、**孤立笔记批量整理** *（AI 上下文链接、MOC 汇总与批量清理）*、**RAG 匹配失效链接批量修复**、**碎片化标签批量规范化**、**滞留收件箱迁移与 AI 整理报告**，以及变更历史**一键回滚**。
</details>

<details>
<summary><b>深度研究 (Deep Research) — 免费 · Pro</b></summary>

- **免费（基础）：** 支持在**知识库、网页或混合**范围内执行 **Quick** 单轮研究*（最多 3 个可编辑子问题、最多 8 篇知识库来源 + 5 条网页摘要）*，内置 2 种基础模板*（核心简报、综合研究报告）*、文件夹范围筛选、自动剔除幻觉引用的确定性 `[Ek]` 行内引用校验、参考文献自动生成、研究会话历史以及一键撤销保存。
- **Lumina Pro：** 解锁 **Standard** *（2 轮，最多 5 个子问题）* 与 **Deep** *（3 轮，最多 8 个子问题）* 多轮**缺口分析 (Gap Analysis)**、**最多 40 篇知识库来源 + 20 篇网页全文提取**、3 种 Pro 专业模板*（对比分析矩阵、文献与笔记综述、决策备忘录）*与**自定义库 `.md` 模板**、**来源冲突与知识空白洞察提示框**，以及现有 **MOC 反向链接自动追加**。
</details>

<details>
<summary><b>日记 AI (Daily Note AI) — 免费 · Pro</b></summary>

- **免费（基础）：** 自动识别 Obsidian 核心 **Daily Notes** 与社区 **Periodic Notes** 插件配置。结合近期日记、未完成延期任务、近期修改笔记与可选 AI 记忆生成**晨间简报**与**晚间总结**，以可折叠提示框安全插入日记*（支持指定标题与一键撤销）*；并提供**周度 AI 回顾（最多 7 天）**，包含已验证 `[[双向链接]]` 引用、重复未完成任务识别与可选 **AI 记忆同步**。
- **Lumina Pro：** 解锁**月度及自定义周期（最多 90 天）** AI 回顾*（长周期自动按 7 天分块执行 **Map-Reduce** 摘要）*、简报/总结/回顾专属**自定义库 `.md` 模板** *（支持一键生成示例模板）*，以及通过 MCP 进行**最多 90 天日记范围读取**与简报/回顾自动化执行。
</details>

---

## Lumina Pro

Lumina 的所有核心功能永久免费，以下 7 项功能也可在基础模式下免费使用。当你希望继续使用自己的 API 密钥或本地模型，同时解锁全库级批量处理与高级自动化时，可通过**一次性买断（终身许可证 · 最长支持 30 天离线使用）**升级至 **Lumina Pro**。

| 功能 | 免费（基础） | Lumina Pro（一次性许可证） |
| :--- | :--- | :--- |
| **模型对比 (Split Chat)** | 2 个模型并排对比 | 最多 **4 个模型**、盲测竞技场投票、采纳回答续聊、Markdown 报告导出 |
| **批处理工作室** | 单次最多 5 篇笔记批量处理 | **全库批量处理**、一键批量应用、自定义提示词、后台文件夹自动监控 |
| **AI 语音笔记** | 最长 5 分钟免费转录*（超 5 分钟录音仍完整保存原音频）*、3 种基础模板*（逐字听写·精简整理·日记）*与草稿审阅 | **不限时长转录与长音频文件**、会议纪要 / 课堂笔记与自定义 `.md` 模板、自动 `[[双向链接]]`、自定义词典 |
| **多源笔记化** | 最多 2 个来源（YouTube ≤15分、网页、PDF ≤10页）与 4 种基础模板 | 最多 **10 个来源**（融合或批量生成）、无限制 **Map-Reduce**、**DOCX/EPUB/PPTX** 与 YouTube 播放列表、Pro 与自定义 `.md` 模板、语义 RAG 与 MOC 反链 |
| **库健康检查** | 健康评分与 5 大维度免费扫描（重复、孤立、失效链接、标签/元数据、滞留任务） | **AI 智能合并**（自动迁移反链）、失效链接与标签批量修复、孤立笔记整理、AI 整理报告、一键回滚 |
| **深度研究** | Quick 单轮研究（≤3 子问题，≤8 篇库笔记 + 5 条网页摘要）、2 种基础模板与引用校验 | **Standard / Deep** 多轮缺口分析（≤8 子问题）、**40 篇库笔记 + 20 篇网页全文**、Pro 与自定义 `.md` 模板、冲突/空白提示框与 MOC 反链 |
| **日记 AI** | 晨间简报、晚间总结、周度回顾（≤7 天）、AI 记忆同步与撤销 | **月度及自定义周期（≤90 天）** 回顾（**Map-Reduce**）、简报/总结/回顾专属**自定义 `.md` 模板** |
| **智能体与外部 MCP 自动化** | 基础库读写、搜索、RAG 与日记 MCP 工具（含 ≤7 天日记范围查询） | **在聊天或外部 AI 应用（Claude Code、Claude Desktop、Cursor）中通过自然语言直接调用 24 项 Pro 工具** — 深度研究、日记简报与周期回顾、多源采集、语音转写、库健康诊断与修复、批处理入队、语义 Canvas 导出 *（含审批与回滚保护）* |

<p align="left">
  <a href="https://buy.polar.sh/polar_cl_sItwiVKWVsHP1zSy5TCMLFbrf6XN7tY7IpogO15xW2n"><img src="https://img.shields.io/badge/%E2%9C%A6%20Get%20Lumina%20Pro-One--Time%20License-7C3AED?style=for-the-badge" alt="购买 Lumina Pro" /></a>
</p>

早鸟价：**$19 一次性买断** *（后续预计恢复原价 $29 · 无订阅制）*。

---

## 调试模式与问题反馈

前往 **设置 > 附加功能与其他** 开启高级设置并打开 **调试模式**，即可查看插件内部运行日志。

提交 Bug 反馈时，请附上以下 3 项信息以便快速排查：
- **操作系统**（Windows、macOS、Linux、iOS 或 Android）
- **AI 提供商与模型名称**（例如 OpenAI / gpt-4o、Ollama / llama3）
- **在调试模式中复制（或下载）的错误日志** *（提交前请先移除个人或敏感笔记内容）*

👉 **[提交 Bug 反馈 (GitHub Issues)](https://github.com/lumina-apps/obsidian-lumina/issues)**

---

## 支持与社区

Lumina 是一个持续更新维护的开源项目。如果 Lumina 提升了你的知识管理与工作效率，欢迎在 GitHub 上点亮 Star 或通过 GitHub Sponsors 支持开发！

<p align="left">
  <a href="https://github.com/sponsors/lumina-apps"><img src="https://img.shields.io/badge/GitHub%20Sponsors-Sponsor-EA4AAA?style=for-the-badge&logo=githubsponsors&logoColor=white" alt="GitHub Sponsors" /></a>
  <a href="https://github.com/lumina-apps/obsidian-lumina"><img src="https://img.shields.io/github/stars/lumina-apps/obsidian-lumina?style=for-the-badge&logo=github&color=yellow" alt="GitHub Stars" /></a>
</p>
