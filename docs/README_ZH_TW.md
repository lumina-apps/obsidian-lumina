# Lumina：全能型 AI 助手（RAG + MCP + CLI 代理）

**`Lumina` 是一款專為 Obsidian 打造的全能型 AI 助手外掛，整合多 LLM 對話（雲端 & 本地）、終端 CLI 代理、零設定 RAG、行內編輯器 AI、自主智能體與雙向 MCP，將你的知識庫升級為完整的 AI 工作空間。**

> **✨ 核心 AI 功能 100% 免費** — 對話、RAG、智慧探索、行內 AI、智能體、MCP 與 CLI 整合等主要功能皆可使用你自己的 API 金鑰或本地 LLM 免費使用。
>
> **⚡ 選配 Lumina Pro** — 模型比較、批次工作室、AI 語音筆記、多來源筆記化、庫健康檢查、深度研究與日記 AI 同樣可免費使用基礎模式；一次性買斷的 Pro 授權僅用於解鎖全庫大規模處理、多輪深度研究與週期回顧、進階自動化工作流與 Pro 代理/MCP 工具。

<p align="center">
  <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/README.md">English</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_KO.md">한국어</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_JA.md">日本語</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_ZH.md">简体中文</a> | <b>繁體中文</b> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_ES.md">Español</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_DE.md">Deutsch</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_FR.md">Français</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_PT.md">Português</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_RU.md">Русский</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_IT.md">Italiano</a>
</p>

<p align="center">
  <a href="obsidian://show-plugin?id=lumina"><img src="https://img.shields.io/badge/dynamic/json?logo=obsidian&logoColor=white&color=7C3AED&label=Obsidian%20Downloads&query=%24%5B%22lumina%22%5D.downloads&url=https%3A%2F%2Fraw.githubusercontent.com%2Fobsidianmd%2Fobsidian-releases%2Fmaster%2Fcommunity-plugin-stats.json&style=for-the-badge" alt="Obsidian Downloads" /></a>
  <a href="https://github.com/lumina-apps/obsidian-lumina/releases"><img src="https://img.shields.io/github/v/release/lumina-apps/obsidian-lumina?style=for-the-badge&logo=github&color=2563EB" alt="Latest Release" /></a>
  <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/LICENSE"><img src="https://img.shields.io/github/license/lumina-apps/obsidian-lumina?style=for-the-badge&color=059669" alt="License" /></a>
</p>

![Lumina 示範](readme.gif)

---

## 核心功能一覽

| 功能 | 說明 | 方案 | 支援平台 |
| :--- | :--- | :---: | :---: |
| **多 LLM 對話** | 理解筆記脈絡的側邊欄 AI 對話，支援雲端與本地模型、多模態附件及筆記上下文暫存。 | 免費 | 💻 桌面版 · 📱 行動版* |
| **終端 CLI 代理** | 在 Obsidian 側邊欄直接執行 Claude Code、Antigravity、OpenCode 或 Codex，支援唯讀/編輯切換與即時思考串流。 | 免費 | 💻 僅限桌面版 |
| **零設定 RAG 與智慧探索** | 背景自動索引、語意搜尋、重複筆記提醒，以及一鍵插入推薦標籤與關聯連結。 | 免費 | 💻 桌面版 · 📱 行動版* |
| **行內編輯器 AI** | 選取文字即觸發快捷操作（摘要、翻譯、校對），並支援游標處行內提示列與幽靈文字自動補全。 | 免費 | 💻 桌面版 · 📱 行動版* |
| **智能體模式與 MCP** | 自主檢索編輯筆記、每日筆記聯動、內建網頁搜尋與雙向 MCP，全程由行內 Diff 審查與核准卡片保護。 | 免費 | 💻 桌面版 · 📱 行動版* |
| **AI 記憶 · 技能 · 專案** | 跨對話長期記憶、可重複使用的 Markdown 技能，以及依專案隔離的提示詞與上下文資料夾。 | 免費 | 💻 桌面版 · 📱 行動版 |
| **語意圖譜與畫布 (Canvas)** | 以語意圖譜探索知識關聯，並將筆記或子圖直接匯出為 Obsidian 畫布。 | 免費 | 💻 桌面版 · 📱 行動版 |
| **模型比較 (Split Chat)** | 並排比較多個 AI 模型的回答，並支援盲測競技場投票評估。 | 免費 · Pro | 💻 桌面版 · 📱 行動版 |
| **批次工作室 (Batch Studio)** | 批次對筆記執行 AI 標籤、摘要、Frontmatter 清理與背景資料夾自動監控。 | 免費 · Pro | 💻 桌面版 · 📱 行動版 |
| **AI 語音筆記 (Voice-to-Note)** | 在專屬語音工作室中錄音、轉錄音訊並檢視草稿，一鍵儲存為精簡筆記、日記、會議紀錄或自訂範本。 | 免費 · Pro | 💻 桌面版 · 📱 行動版* |
| **多來源筆記化 (Source-to-Note)** | 將 YouTube 影片、網頁文章、PDF 與文件轉換為結構化且互相關聯的 Obsidian 筆記。 | 免費 · Pro | 💻 桌面版 · 📱 行動版 |
| **庫健康檢查 (Vault Health)** | 全面診斷重複筆記、孤立筆記、失效連結、碎片化標籤與滯留任務，並透過 AI 智慧合併與一鍵修復整理知識庫。 | 免費 · Pro | 💻 桌面版 · 📱 行動版* |
| **深度研究 (Deep Research)** | 透過可編輯研究計畫跨知識庫與網頁蒐集證據，產出附帶已驗證行內引用的結構化 Markdown 研究報告。 | 免費 · Pro | 💻 桌面版 · 📱 行動版* |
| **日記 AI (Daily Note AI)** | 依據近期日記、任務與 AI 記憶產出晨間簡報、晚間總結，以及附帶 `[[雙向連結]]` 引用與 AI 記憶同步的週/月度回顧。 | 免費 · Pro | 💻 桌面版 · 📱 行動版 |

<sub>\* <b>平台說明：</b> 本地 LLM（Ollama、LM Studio）、終端 CLI 代理、外部 MCP 伺服器與本地 HTTP MCP 伺服器、Shell 指令執行、離線本地嵌入及本地 Whisper STT 需要桌面環境。行動版可使用雲端 LLM、雲端嵌入（用於 RAG、智慧探索、庫健康檢查與深度研究）以及雲端 STT（或行動端延遲擷取並同步至桌面端轉換）來使用語音筆記。幽靈文字自動補全支援桌面版與平板。</sub>

**支援的服務商：**
- **雲端 (BYOK)：** Google Gemini、OpenAI、Anthropic、Groq、OpenRouter 與任意 OpenAI 相容 API
- **本地 (桌面版)：** Ollama、LM Studio 等本地伺服器
- **CLI 代理 (桌面版)：** Claude Code、Antigravity、OpenCode、Codex

---

## 快速開始

### 路線 1：3 步驟立即上手（推薦新手）
1. 安裝並啟用 Lumina — [**在 Obsidian 中開啟 Lumina**](obsidian://show-plugin?id=lumina)
2. 開啟 Lumina 設定並輸入**免費 API 金鑰**（也可連接你偏好的其他服務商）：
   - [取得 Google Gemini API 金鑰（免費）](https://aistudio.google.com/app/apikey)
   - [取得 Groq API 金鑰（免費）](https://console.groq.com/keys)
3. 開啟任意筆記，在右側邊欄面板向 Lumina 提問即可！*（桌面版會自動在背景開始本地 RAG 索引。）*

### 路線 2：進階代理工作流（CLI 代理 & 智能體模式）
1. 在 **設定 > 連線與模型設定**中連接**終端 CLI 代理**（`Claude Code`、`Antigravity`、`OpenCode`、`Codex`）、本地 LLM 或雲端模型。
2. 在對話面板選擇 CLI 代理（支援 **👁️ 唯讀** / **✏️ 編輯** 切換），或輸入 `/mcp` 啟用**智能體模式**。
3. 試著下達多步驟指令，例如：*「找出本週所有會議紀錄，並整理成一份待辦摘要筆記。」*

> **已經擁有 Lumina Pro 授權金鑰？** 前往 **設定 > 附加功能與其他 > Lumina Pro 授權** 輸入金鑰即可立即啟用所有 Pro 功能。

> [!IMPORTANT]
> **隱私與安全性**
> - **加密金鑰保存：** 所有 API 金鑰與 Lumina Pro 授權金鑰絕不以純文字檔案保存，而是透過 Obsidian 內建的 `SecretStorage` 加密儲存在本機。
> - **離線可用與本地優先：** 啟用後的 Lumina Pro 授權每次連線驗證後最長支援 30 天離線使用（需定期連線重新驗證）；搭配內建本地嵌入與本地 LLM 時，筆記內容不會離開你的裝置。
> - **知識庫安全護欄 (HITL)：** 檔案修改需經編輯器**行內 Diff 審查**並自動備份；建立、刪除、移動檔案或執行終端指令等敏感動作，都必須透過**行內核准卡片**手動確認。
> - **外部網路連線與零遙測：** Lumina **不收集任何統計分析或遙測資料**。外部網路請求僅在以下情況發生：連線至您自行設定的雲端 AI、網頁搜尋或外部 MCP 服務；在多來源筆記化（Source-to-Note）中擷取您主動提供的 URL（網頁與 YouTube 字幕/播放清單）或在深度研究中啟用網頁範圍時擷取網頁全文；在桌面端首次下載選用的本機模型（本地嵌入 / 本地 Whisper）；以及啟用並定期驗證 **Lumina Pro** 授權金鑰（`api.polar.sh`，僅限 Pro 使用者——免費使用者不會連線至 Polar 伺服器，且絕不會傳送任何筆記內容）。

---

## 詳細功能說明（點擊展開）

<details>
<summary><b>多 LLM 對話 · 專案 · 記憶 · 技能</b></summary>

- **自由切換模型：** 在專屬側邊欄靈活切換雲端模型（桌面版 & 行動版）或本地 LLM（Ollama / LM Studio — *僅限桌面版*）。
- **專案管理：** 依專案綁定對應筆記、資料夾與系統提示詞，讓 AI 始終聚焦正確脈絡。
- **AI 記憶：** 跨對話記住你的偏好評價與重要背景資訊，不需重複說明。
- **可重複使用技能：** 定義並呼叫 Markdown 工作流技能，讓寫作、研究與開發維持一致水準。
- **快速傳遞上下文：** 在編輯器選取文字後按右鍵，即可直接送入對話框作為上下文提問。
</details>

<details>
<summary><b>終端 CLI 代理整合 — 僅限桌面版</b></summary>

- **支援代理：** Anthropic **Claude Code**、Google **Antigravity**、**OpenCode**、OpenAI **Codex**。
- **唯讀 / 編輯安全切換：** 在對話工具列一鍵切換 **👁️ 唯讀模式**（安全探索分析、不更動檔案）與 **✏️ 編輯模式**。
- **即時透明視圖：** 串流顯示可摺疊的思考區塊（Thinking）、即時工具進度，並提供一鍵開啟已修改檔案的徽章。
- **筆記上下文與外部同步：** 自動將目前開啟的筆記與附件傳給 CLI，並可選擇同步 MCP 設定，讓外部終端也能使用 Lumina 的知識庫工具。
</details>

<details>
<summary><b>零設定 RAG · 智慧探索 · 語意圖譜與畫布</b></summary>

- **離線本地嵌入（桌面版）：** 內建多語言本地嵌入模型，自動背景索引並即時同步（`watch` 模式）。行動版可在設定中選擇雲端嵌入模型開啟 RAG。
- **智慧探索 (Smart Discovery)：** 撰寫時即時顯示語意相關筆記、提醒潛在重複文件，並一鍵插入推薦標籤與 `[[雙向連結]]`。
- **語意圖譜與畫布：** 透過語意圖譜探索概念連結，並將筆記或圖譜群組直接匯出為 Obsidian Canvas 畫布。
</details>

<details>
<summary><b>行內編輯器 AI（快捷操作 · 提示列 · 自動補全）</b></summary>

- **快捷操作：** 選取文字即可在不中斷寫作流程下執行摘要、翻譯、校對、解說或自訂提示詞。
- **行內提示列：** 在游標處直接呼叫提示列改寫、擴充或生成內容，並透過行內 Diff 預覽確認。
- **幽靈文字自動補全：** 依據文章語境在輸入過程中即時建議自然續寫*（支援桌面版與平板）*。
</details>

<details>
<summary><b>智能體模式與雙向 MCP</b></summary>

- **自主知識庫工作流：** 透過 `/mcp` 開啟智能體模式，讓 AI 自主結合筆記搜尋、讀寫、整理、每日筆記聯動（含日期範圍查詢）、網頁搜尋與桌面端終端指令，完成多步驟任務。
- **同樣支援本地 LLM：** 內建純文字工具解析器，本地模型也能流暢運行智能體功能。
- **雙向 MCP *（外部用戶端與本地 HTTP 伺服器僅限桌面版）*：** 可在 Obsidian 內連接 GitHub、資料庫等外部 MCP 伺服器，也能讓 Claude Desktop、Cursor 等外部 AI 存取你的知識庫。
- **多重安全防護：** 行內 Diff 審查、HITL 核准卡片、覆寫前自動備份與可自訂的呼叫次數／長度上限全面守護你的筆記。
- **Lumina Pro 代理與 MCP 工具（24 項）：** 啟用 Pro 後，不必開啟各個專屬工作室頁面，在內建聊天或外部 AI（Claude Code、Claude Desktop、Cursor）中直接用自然語言下指令就能執行所有 Pro 工作流——例如 *「幫我根據上個月的日記寫一份月度回顧筆記」*、*「結合知識庫與網頁針對這個主題進行深度研究」*、*「把這支 YouTube 影片整理成筆記」* 或 *「檢查庫健康、合併重複筆記並修復失效連結」*。
</details>

<details>
<summary><b>模型比較 (Split Chat) — 免費 · Pro</b></summary>

- **免費（基礎）：** 在相同提示詞與知識庫脈絡下並排比較 **2 個模型**的回答。
- **Lumina Pro：** 擴展至**最多 4 個模型同時比較**、隱藏模型名稱公平評選的**盲測競技場投票**、以採納回答**接續對話**，以及將完整比較結果匯出為 **Markdown 報告**。
</details>

<details>
<summary><b>批次工作室 (Batch Studio) — 免費 · Pro</b></summary>

- **免費（基礎）：** 單次可對**最多 5 篇筆記**執行批次 AI 處理（標籤、摘要、Frontmatter 清理等），套用前皆有 Diff 預覽確認。
- **Lumina Pro：** 支援**整個知識庫批次處理**、**一鍵批次套用**、**自訂批次提示詞**，以及自動處理新筆記的**背景資料夾監控**。
</details>

<details>
<summary><b>AI 語音筆記 (Voice-to-Note) — 免費 · Pro</b></summary>

- **免費（基礎）：** 在專屬**語音工作室**分頁中一站式完成錄音、上傳、選擇庫內音訊與拖曳匯入*（關閉分頁後自動轉為懸浮膠囊繼續執行）*，提供**最長 5 分鐘免費轉錄***（超過 5 分鐘錄音仍完整安全保存原音訊；超過 5 分鐘音訊檔轉換需 Pro）*與 3 種基礎範本*（逐字聽寫、精簡整理、日記）*。支援**即時字幕與筆記**、**草稿檢視編輯***（時間戳播放跳轉、預覽/編輯切換、範本即時重排）*、**3 種儲存目標***（新增筆記、今日日記、附加至既有筆記）*，以及本地 Whisper*（桌面版）*與雲端 STT*（行動版延遲同步佇列）*。
- **Lumina Pro：** 解鎖**不限時長轉錄與長音訊檔轉換**、**會議紀錄 / 課堂筆記**與**自訂保管庫 `.md` 範本**、**自動 `[[雙向連結]]`**與**自訂詞典**。
</details>

<details>
<summary><b>多來源筆記化 (Source-to-Note) — 免費 · Pro</b></summary>

- **免費（基礎）：** 支援擷取 **YouTube 影片** *（最長 15 分鐘）*、**網頁文章**與 **PDF** *（最多 10 頁，支援指定頁碼範圍）*，單次可整合**最多 2 個來源**，內建 4 種基礎範本*（原始剪輯、AI 基礎摘要、課程筆記、執行清單）*、決定性自動 `[[雙向連結]]`、草稿快速再最佳化，以及瀏覽器書籤小工具與 `obsidian://lumina-capture` URI 快速擷取。
- **Lumina Pro：** 支援單次整合**最多 10 個來源**（合併為單篇筆記或批次建立多篇筆記）、不限長度/頁數的 **Map-Reduce 大型文件處理**、**DOCX / EPUB / PPTX** 文件與 **YouTube 播放清單**批次匯入、Pro 專業範本*（論文評論、多源比較、原子筆記）*與**自訂保管庫 `.md` 範本**，以及**語意 RAG 關聯筆記推薦與現有 MOC 反向連結自動附加**。
</details>

<details>
<summary><b>庫健康檢查 (Vault Health) — 免費 · Pro</b></summary>

- **免費（基礎）：** 提供**庫健康評分**與 5 大項目免費診斷——語意重複筆記*（並排對照）*、孤立筆記*（單一 `[[雙向連結]]` 插入）*、失效/未建立連結*（本地候選配對）*、碎片化標籤與缺失 Frontmatter*（Diff 預覽）*、滯留任務與收件匣筆記。
- **Lumina Pro：** 解鎖含反向連結自動遷移與封存/垃圾桶清理的 **AI 智慧合併**、**孤立筆記批次整理** *（AI 脈絡連結、MOC 彙整與批次清理）*、**RAG 配對失效連結批次修復**、**碎片化標籤批次標準化**、**滯留收件匣移轉與 AI 整理報告**，以及變更歷史**一鍵回滾**。
</details>

<details>
<summary><b>深度研究 (Deep Research) — 免費 · Pro</b></summary>

- **免費（基礎）：** 支援在**知識庫、網頁或混合**範圍執行 **Quick** 單輪研究*（最多 3 個可編輯子問題、最多 8 篇庫來源 + 5 筆網頁摘要）*，內建 2 種基礎範本*（核心簡報、綜合研究報告）*、資料夾篩選、自動移除幻覺引用的決定性 `[Ek]` 行內引用驗證、參考文獻自動生成、研究工作階段紀錄與一鍵復原儲存。
- **Lumina Pro：** 解鎖 **Standard** *（2 輪，最多 5 個子問題）* 與 **Deep** *（3 輪，最多 8 個子問題）* 多輪**缺口分析 (Gap Analysis)**、**最多 40 篇庫來源 + 20 篇網頁全文擷取**、3 種 Pro 專業範本*（比較分析矩陣、文獻與筆記回顧、決策備忘錄）*與**自訂保管庫 `.md` 範本**、**來源衝突與知識空白洞察提示框**，以及現有 **MOC 反向連結自動附加**。
</details>

<details>
<summary><b>日記 AI (Daily Note AI) — 免費 · Pro</b></summary>

- **免費（基礎）：** 自動偵測 Obsidian 核心 **Daily Notes** 與社群 **Periodic Notes** 外掛設定。結合近期日記、未完成順延任務、近期修改筆記與選用 AI 記憶產出**晨間簡報**與**晚間總結**，以可摺疊提示框安全插入日記*（支援指定標題與一鍵復原）*；並提供**週度 AI 回顧（最多 7 天）**，含已驗證 `[[雙向連結]]` 引用、重複未完成任務偵測與選用 **AI 記憶同步**。
- **Lumina Pro：** 解鎖**月度及自訂區間（最多 90 天）** AI 回顧*（長區間自動以 7 天區塊執行 **Map-Reduce** 摘要）*、簡報/總結/回顧專屬**自訂保管庫 `.md` 範本** *（支援一鍵建立範例範本）*，以及透過 MCP 進行**最多 90 天日記範圍查詢**與簡報/回顧自動化執行。
</details>

---

## Lumina Pro

Lumina 的所有核心功能永久免費，以下 7 項功能也可在基礎模式下免費使用。當你想保留自己的 API 金鑰或本地模型，同時解鎖整個知識庫規模的批次處理與進階自動化時，可透過**一次性買斷（終身授權 · 最長支援 30 天離線使用）**升級至 **Lumina Pro**。

| 功能 | 免費（基礎） | Lumina Pro（一次性授權） |
| :--- | :--- | :--- |
| **模型比較 (Split Chat)** | 2 個模型並排比較 | 最多 **4 個模型**、盲測競技場投票、採納回答接續對話、Markdown 報告匯出 |
| **批次工作室** | 單次最多 5 篇筆記批次處理 | **全知識庫批次處理**、一鍵批次套用、自訂提示詞、背景資料夾自動監控 |
| **AI 語音筆記** | 最長 5 分鐘免費轉錄*（超 5 分鐘錄音仍完整保存原音訊）*、3 種基礎範本*（逐字聽寫·精簡整理·日記）*與草稿檢視 | **不限時長轉錄與長音訊檔**、會議紀錄 / 課堂筆記與自訂 `.md` 範本、自動 `[[雙向連結]]`、自訂詞典 |
| **多來源筆記化** | 最多 2 個來源（YouTube ≤15分、網頁、PDF ≤10頁）與 4 種基礎範本 | 最多 **10 個來源**（整合或批次建立）、無限制 **Map-Reduce**、**DOCX/EPUB/PPTX** 與 YouTube 播放清單、Pro 與自訂 `.md` 範本、語意 RAG 與 MOC 反連 |
| **庫健康檢查** | 健康評分與 5 大項目免費掃描（重複、孤立、失效連結、標籤/中繼資料、滯留任務） | **AI 智慧合併**（自動遷移反連）、失效連結與標籤批次修復、孤立筆記整理、AI 整理報告、一鍵回滾 |
| **深度研究** | Quick 單輪研究（≤3 子問題，≤8 篇庫筆記 + 5 筆網頁摘要）、2 種基礎範本與引用驗證 | **Standard / Deep** 多輪缺口分析（≤8 子問題）、**40 篇庫筆記 + 20 篇網頁全文**、Pro 與自訂 `.md` 範本、衝突/空白提示框與 MOC 反連 |
| **日記 AI** | 晨間簡報、晚間總結、週度回顧（≤7 天）、AI 記憶同步與復原 | **月度及自訂區間（≤90 天）** 回顧（**Map-Reduce**）、簡報/總結/回顧專屬**自訂 `.md` 範本** |
| **代理與外部 MCP 自動化** | 基礎庫讀寫、搜尋、RAG 與日記 MCP 工具（含 ≤7 天日記範圍查詢） | **在聊天或外部 AI 應用（Claude Code、Claude Desktop、Cursor）中以自然語言直接呼叫 24 項 Pro 工具** — 深度研究、日記簡報與週期回顧、多來源擷取、語音轉錄、庫健康診斷與修復、批次佇列登錄、語意 Canvas 匯出 *（含核准與回滾保護）* |

<p align="left">
  <a href="https://buy.polar.sh/polar_cl_sItwiVKWVsHP1zSy5TCMLFbrf6XN7tY7IpogO15xW2n"><img src="https://img.shields.io/badge/%E2%9C%A6%20Get%20Lumina%20Pro-One--Time%20License-7C3AED?style=for-the-badge" alt="購買 Lumina Pro" /></a>
</p>

早鳥價：**$19 一次性買斷** *（後續預計恢復原價 $29 · 無訂閱制）*。

---

## 除錯模式與錯誤回報

前往 **設定 > 附加功能與其他** 開啟進階設定並啟用 **除錯模式**，即可檢視外掛內部紀錄。

回報問題時，請提供以下 3 項資訊以利快速排查：
- **作業系統**（Windows、macOS、Linux、iOS 或 Android）
- **AI 服務商與模型名稱**（例如 OpenAI / gpt-4o、Ollama / llama3）
- **從除錯模式複製（或下載）的錯誤日誌** *（送出前請先移除個人或敏感筆記內容）*

👉 **[回報錯誤 (GitHub Issues)](https://github.com/lumina-apps/obsidian-lumina/issues)**

---

## 贊助與社群

Lumina 是一個持續開發維護的開源專案。如果 Lumina 幫助你提升了知識管理與工作效率，歡迎在 GitHub 上給予 Star，或透過 GitHub Sponsors 支持後續開發！

<p align="left">
  <a href="https://github.com/sponsors/lumina-apps"><img src="https://img.shields.io/badge/GitHub%20Sponsors-Sponsor-EA4AAA?style=for-the-badge&logo=githubsponsors&logoColor=white" alt="GitHub Sponsors" /></a>
  <a href="https://github.com/lumina-apps/obsidian-lumina"><img src="https://img.shields.io/github/stars/lumina-apps/obsidian-lumina?style=for-the-badge&logo=github&color=yellow" alt="GitHub Stars" /></a>
</p>
