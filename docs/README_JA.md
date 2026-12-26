# Lumina: オールインワン AI アシスタント (RAG + MCP + CLI エージェント)

**`Lumina` は、マルチ LLM チャット（クラウド & ローカル）、ターミナル CLI エージェント、ゼロ設定 RAG、インラインエディター AI、自律型エージェント、双方向 MCP をひとつに統合し、Obsidian の保管庫を本格的な AI ワークスペースへ変えるオールインワンプラグインです。**

> **✨ コア AI 機能は 100% 無料** — チャット・RAG・スマート探索・インライン AI・エージェント・MCP・CLI 連携などの主要機能を、ご自身の API キーやローカル LLM で無料利用できます。
>
> **⚡ オプションの Lumina Pro** — モデル比較・バッチスタジオ・Voice-to-Note・Source-to-Note・ボールト健全性・ディープリサーチ・デイリーノート AI も基本モードは無料で使い続けられ、大規模処理・マルチラウンド調査・長期振り返りおよび高度な自動化（チャット・外部 MCP 連携を含む）のみ買い切りライセンスで拡張できます。

<p align="center">
  <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/README.md">English</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_KO.md">한국어</a> | <b>日本語</b> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_ZH.md">简体中文</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_ZH_TW.md">繁體中文</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_ES.md">Español</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_DE.md">Deutsch</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_FR.md">Français</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_PT.md">Português</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_RU.md">Русский</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_IT.md">Italiano</a>
</p>

<p align="center">
  <a href="obsidian://show-plugin?id=lumina"><img src="https://img.shields.io/badge/dynamic/json?logo=obsidian&logoColor=white&color=7C3AED&label=Obsidian%20Downloads&query=%24%5B%22lumina%22%5D.downloads&url=https%3A%2F%2Fraw.githubusercontent.com%2Fobsidianmd%2Fobsidian-releases%2Fmaster%2Fcommunity-plugin-stats.json&style=for-the-badge" alt="Obsidian Downloads" /></a>
  <a href="https://github.com/lumina-apps/obsidian-lumina/releases"><img src="https://img.shields.io/github/v/release/lumina-apps/obsidian-lumina?style=for-the-badge&logo=github&color=2563EB" alt="Latest Release" /></a>
  <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/LICENSE"><img src="https://img.shields.io/github/license/lumina-apps/obsidian-lumina?style=for-the-badge&color=059669" alt="License" /></a>
</p>

![Lumina デモ](readme.gif)

---

## 主な機能一覧

| 機能 | 説明 | プラン | 対応環境 |
| :--- | :--- | :---: | :---: |
| **マルチ LLM チャット** | ノートの文脈を理解するサイドバー AI チャット。クラウド・ローカル LLM、マルチモーダル添付、ノートステージングに対応します。 | 無料 | 💻 デスクトップ · 📱 モバイル* |
| **ターミナル CLI エージェント** | Claude Code、Antigravity、OpenCode、Codex を Obsidian 内で直接実行。読み取り/編集トグルや思考ストリームに対応します。 | 無料 | 💻 デスクトップ専用 |
| **ゼロ設定 RAG & スマート探索** | 自動インデックス作成、セマンティック検索、重複ノート警告、関連リンク・推奨タグのワンクリック挿入を提供します。 | 無料 | 💻 デスクトップ · 📱 モバイル* |
| **インラインエディター AI** | 選択テキストのクイックアクション（要約・翻訳・校正）、インラインプロンプトバー、ゴーストテキスト補完に対応します。 | 無料 | 💻 デスクトップ · 📱 モバイル* |
| **スマートエージェント & MCP** | 保管庫の自律検索・編集・デイリーノート・Web 検索・双方向 MCP を、インライン Diff と承認カードで安全に制御します。 | 無料 | 💻 デスクトップ · 📱 モバイル* |
| **AI メモリ · スキル · プロジェクト** | セッションをまたぐ長期メモリ、再利用可能な Markdown スキル、プロジェクト別の指示・文脈フォルダ管理に対応します。 | 無料 | 💻 デスクトップ · 📱 モバイル |
| **セマンティックグラフ & キャンバス** | 意味ベースで関連ノートをグラフ可視化し、ノートやクラスタを Obsidian Canvas へ直接エクスポートできます。 | 無料 | 💻 デスクトップ · 📱 モバイル |
| **モデル比較 (Split Chat)** | 複数 AI モデルの回答を並べて比較し、ブラインドアリーナ投票で評価できます。 | 無料 · Pro | 💻 デスクトップ · 📱 モバイル |
| **バッチスタジオ (Batch Studio)** | 複数ノートのタグ付け・要約・フロントマター整理とバックグラウンドフォルダ自動監視を一括処理します。 | 無料 · Pro | 💻 デスクトップ · 📱 モバイル |
| **AI Voice-to-Note** | 音声録音やオーディオファイルを、見やすいテキストノート・議事録・カスタムテンプレートに変換します。 | 無料 · Pro | 💻 デスクトップ · 📱 モバイル* |
| **Source-to-Note** | YouTube 動画・Web 記事・PDF・ドキュメントを構造化されリンクされた Obsidian ノートに変換します。 | 無料 · Pro | 💻 デスクトップ · 📱 モバイル |
| **ボールト健全性 (Vault Health)** | 重複ノート・孤立ノート・リンク切れ・タグの断片化・放置タスクを診断し、AI 統合とワンクリック修復で保管庫を整理します。 | 無料 · Pro | 💻 デスクトップ · 📱 モバイル* |
| **ディープリサーチ (Deep Research)** | 編集可能なリサーチ計画で保管庫と Web から根拠を収集し、検証済みのインライン引用付き Markdown レポートを生成します。 | 無料 · Pro | 💻 デスクトップ · 📱 モバイル* |
| **デイリーノート AI (Daily Note AI)** | 最近のデイリーノート・タスク・AI メモリをもとに、モーニングブリーフィング、イブニングラップアップ、`[[ウィキリンク]]` 引用付きの週間・月間 AI 振り返りを生成します。 | 無料 · Pro | 💻 デスクトップ · 📱 モバイル |

<sub>\* <b>プラットフォーム補足:</b> ローカル LLM（Ollama / LM Studio）、ターミナル CLI エージェント、外部 MCP サーバーおよびローカル HTTP MCP サーバー、シェル実行、オフラインローカル埋め込み、ローカル Whisper STT はデスクトップ環境が必要です。モバイルではクラウド LLM、クラウド埋め込み（RAG・スマート探索・ボールト健全性・ディープリサーチ）、クラウド STT（またはデスクトップ同期による遅延変換）で Voice-to-Note を利用できます。ゴーストテキスト補完はデスクトップおよびタブレットに対応しています。</sub>

**対応プロバイダー:**
- **クラウド (BYOK):** Google Gemini、OpenAI、Anthropic、Groq、OpenRouter、その他 OpenAI 互換 API
- **ローカル (デスクトップ):** Ollama、LM Studio などのローカルサーバー
- **CLI エージェント (デスクトップ):** Claude Code、Antigravity、OpenCode、Codex

---

## クイックスタート

### Track 1: 3 ステップで始める（初心者向け）
1. Lumina をインストールして有効化します — [**Obsidian で Lumina を開く**](obsidian://show-plugin?id=lumina)
2. Lumina の設定画面で **無料 API キー**を入力します（お好みのプロバイダーも接続可能）。
   - [Google Gemini API キーを取得 (無料)](https://aistudio.google.com/app/apikey)
   - [Groq API キーを取得 (無料)](https://console.groq.com/keys)
3. 任意のノートを開き、右サイドバーのパネルから質問するだけです。*（デスクトップではバックグラウンドでローカル RAG のインデックス作成が自動開始されます。）*

### Track 2: エージェントワークフロー（CLI & スマートエージェント）
1. **設定 > 接続とモデル**で、**ターミナル CLI エージェント**（`Claude Code`、`Antigravity`、`OpenCode`、`Codex`）、ローカル LLM、またはクラウドモデルを接続します。
2. チャットパネルで CLI エージェントを選択（**👁️ 読み取り専用** / **✏️ 編集モード** 切替可）するか、`/mcp` と入力して **スマートエージェントモード**を有効にします。
3. *「今週の会議ノートをすべて探し、アクションアイテムの要約ノートを作成して」* のように複合タスクを依頼できます。

> **Lumina Pro ライセンスキーをお持ちですか？** **設定 > その他 & 拡張機能 > Lumina Pro ライセンス**にキーを入力すると、すべての Pro 機能がすぐに有効化されます。

> [!IMPORTANT]
> **プライバシー & セキュリティ**
> - **暗号化されたキー保管:** 入力されたすべての API キーおよび Lumina Pro ライセンスキーは平文ファイルには保存されず、Obsidian 組み込みの `SecretStorage` に安全にローカル保管されます。
> - **オフライン & ローカルファースト:** 有効化済みの Pro ライセンスは最大30日間オフライン環境でもそのまま利用できます（定期的なオンライン再確認が必要）。内蔵ローカル埋め込みとローカル LLM を使えば、ノートの内容が外部に送信されることはありません。
> - **保管庫の安全設計 (HITL):** ファイル編集はエディター内の **インライン Diff 確認**と自動バックアップで保護され、作成・削除・移動・シェル実行などの重要操作は **インライン承認カード**で明示的な承認が必要です。
> - **外部ネットワーク通信とテレメトリなし:** Lumina は**利用状況の追跡やテレメトリを一切収集しません。** 外部通信は、ユーザー自身が設定したクラウド AI・Web 検索・外部 MCP サーバーへの接続、Source-to-Note で明示的に指定した URL（Web ページ・YouTube 字幕および再生リスト）またはディープリサーチ（Web 範囲を有効にした際の Web ページ本文抽出）の取得、デスクトップで任意利用するオンデバイスモデル（ローカル埋め込み・ローカル Whisper）の初回ダウンロード、および **Lumina Pro** ライセンスキーを登録した場合の認証・定期確認（`api.polar.sh`、Pro ユーザーのみ・無料ユーザーは Polar に一切接続せず、ノート内容が送信されることもありません）でのみ発生します。

---

## 機能詳細（クリックして展開）

<details>
<summary><b>マルチ LLM チャット · プロジェクト · メモリ · スキル</b></summary>

- **柔軟なモデル切り替え:** 専用サイドパネルでクラウドモデル（デスクトップ・モバイル）やローカル LLM（Ollama / LM Studio — *デスクトップ専用*）を自在に切り替えて会話できます。
- **プロジェクト:** ノートやフォルダ、専用システムプロンプトをプロジェクト単位でまとめ、目的に合った文脈を維持します。
- **AI メモリ:** 好みのスタイルや重要な前提情報を会話をまたいで記憶するため、毎回説明を繰り返す必要がありません。
- **再利用可能なスキル:** 執筆・調査・コーディング向けの Markdown ベーススキルを定義して呼び出せます。
- **クイック文脈共有:** エディターでテキストを選択して右クリックすると、そのままチャット文脈に送って質問できます。
</details>

<details>
<summary><b>ターミナル CLI エージェント連携 — デスクトップ専用</b></summary>

- **対応エージェント:** Anthropic **Claude Code**、Google **Antigravity**、**OpenCode**、OpenAI **Codex**。
- **読み取り専用 / 編集トグル:** チャットツールバーからワンクリックで **👁️ 読み取り専用**（ファイル変更を防いで安全に調査）と **✏️ 編集モード**を切り替えられます。
- **リアルタイム可視化:** 折り畳み可能な思考ブロック（Thinking）をストリーミング表示し、ツール実行状況や変更されたファイルへのクイックリンクバッジを表示します。
- **文脈連携 & 外部同期:** アクティブなノートや添付ファイルを自動でプロンプトに渡し、必要に応じて外部ターミナルの CLI でも Lumina の保管庫ツールを使えるよう MCP 設定を同期できます。
</details>

<details>
<summary><b>ゼロ設定 RAG · スマート探索 · セマンティックグラフ & キャンバス</b></summary>

- **オフラインローカル埋め込み (デスクトップ):** 内蔵の多言語ローカル埋め込みモデルが自動でバックグラウンドインデックスを作成し、リアルタイム（`watch` モード）で同期します。モバイルでは設定からクラウド埋め込みを選択して RAG を有効化できます。
- **スマート探索 (Smart Discovery):** 執筆中のノートと意味的に関連性の高いドキュメントを即座に表示し、重複ノートを警告。推奨タグや `[[ウィキリンク]]` をワンクリックで挿入できます。
- **セマンティックグラフ & キャンバス:** 意味の近さに基づいたグラフビューで知識のつながりを探索し、ノートやクラスタを Obsidian Canvas ボードとして出力できます。
</details>

<details>
<summary><b>インラインエディター AI（クイックアクション · プロンプトバー · 自動補完）</b></summary>

- **クイックアクション:** エディター内でテキストを選択し、執筆の流れを止めずに要約・翻訳・校正・解説やカスタムプロンプトを実行します。
- **インラインプロンプトバー:** カーソル位置からプロンプトバーを呼び出し、インライン Diff プレビュー付きで文章のリライト・拡張・生成を行えます。
- **ゴーストテキスト自動補完:** 文脈を読み取り、入力中に自然な続きを提案します*（デスクトップ・タブレット対応）*。
</details>

<details>
<summary><b>スマートエージェントモード & 双方向 MCP</b></summary>

- **自律的な保管庫ワークフロー:** チャットで `/mcp` を有効にすると、AI がノート検索・閲覧・作成・編集・デイリーノート連携（期間範囲の取得を含む）・Web 検索・デスクトップシェル実行を組み合わせて複数ステップの作業を完遂します。
- **ローカル LLM 対応:** テキストベースの専用ツールパーサーを備え、クラウドモデルだけでなくローカル LLM でもエージェントが円滑に動作します。
- **双方向 MCP *（外部クライアント & ローカル HTTP サーバーはデスクトップ専用）*:** Obsidian 内で GitHub や DB などの外部 MCP サーバーを活用でき、逆に Claude Desktop や Cursor などの外部 AI から保管庫へアクセスさせることも可能です。
- **多層ガードレール:** インライン Diff 確認、HITL 承認カード、上書き防止の自動バックアップ、呼び出し回数・文字数上限設定で保管庫を安全に守ります。
- **Lumina Pro エージェント・MCP ツール（24 種）:** Pro ライセンス有効化時は、専用スタジオを開かなくても内蔵チャットや外部 AI（Claude Code、Claude Desktop、Cursor）から *「先月 1 か月分の振り返りノートを作成して」*、*「このテーマで保管庫と Web をディープリサーチして」*、*「この YouTube 動画を要約してノートにして」*、*「重複ノートを統合してリンク切れを修復して」* のように自然言語で頼むだけで、すべての Pro ワークフローを直接実行できます。
</details>

<details>
<summary><b>モデル比較 (Split Chat) — 無料 · Pro</b></summary>

- **無料 (基本):** 同じプロンプトと保管庫文脈で **2 モデル**の回答を並べて比較できます。
- **Lumina Pro:** **最大 4 モデル同時比較**、モデル名を隠して公平に評価する **ブラインドアリーナ投票**、採用した回答からの **会話引き継ぎ**、比較結果の **Markdown レポート出力**に対応します。
</details>

<details>
<summary><b>バッチスタジオ (Batch Studio) — 無料 · Pro</b></summary>

- **無料 (基本):** タグ付け・要約・フロントマター整理などの一括 AI 処理を、Diff プレビュー付きで **1 回最大 5 ノート**単位で実行できます。
- **Lumina Pro:** **保管庫全体の一括処理**、**ワンクリック一括適用**、**カスタムバッチプロンプト**、新規ノートを自動処理する **バックグラウンドフォルダ自動監視**に対応します。
</details>

<details>
<summary><b>AI Voice-to-Note — 無料 · Pro</b></summary>

- **無料 (基本):** ローカル Whisper*（デスクトップ、WebGPU 加速対応）* またはクラウド STT*（デスクトップ・モバイル、モバイルではデスクトップ同期による遅延変換にも対応）* を使い、**最大 5 分**の音声録音やオーディオファイルを **そのまま文字起こし** または **すっきり整理（AI 整形）** テンプレートでノート化できます。
- **Lumina Pro:** **長時間の録音・文字起こし**、**会議録 / 講義** および **Vault カスタム `.md` テンプレート**、既存ノートへ自動接続する **自動 `[[ウィキリンク]]`**、専門用語や固有名詞を正確に認識する **カスタム単語辞書**を利用できます。
</details>

<details>
<summary><b>Source-to-Note — 無料 · Pro</b></summary>

- **無料 (基本):** **YouTube 動画** *（最大 15 分）*、**Web ページ**、**PDF** *（最大 10 ページ・ページ範囲指定対応）* を取り込み、1 回 **最大 2 ソース** を統合合成できます。基本テンプレート 4 種*（生クリッピング・AI 基本要約・講義ノート・実行チェックリスト）*、決定論的な自動 `[[ウィキリンク]]`、下書きのクイック再調整、ブラウザのブックマークレットおよび `obsidian://lumina-capture` URI キャプチャに対応しています。
- **Lumina Pro:** **最大 10 ソース** の統合合成または **個別ノート一括生成（バッチ）**、長さ・ページ数無制限の **Map-Reduce 大容量処理**、**DOCX / EPUB / PPTX** および **YouTube 再生リスト**の一括取り込み、Pro テンプレート*（論文レビュー・マルチソース比較・アトミックノート）* と **カスタム Vault `.md` テンプレート**、**セマンティック RAG 関連ノート提案 & 既存 MOC バックリンク自動追記**を利用できます。
</details>

<details>
<summary><b>ボールト健全性 (Vault Health) — 無料 · Pro</b></summary>

- **無料 (基本):** **ボールト健全性スコア**と 5 項目 — 意味ベースの重複ノート*（並べて比較）*、孤立ノート*（単一 `[[ウィキリンク]]` 挿入）*、リンク切れ・未作成リンク*（ローカル候補確認）*、断片化タグ・フロントマター不足*（Diff プレビュー）*、放置タスク・インボックスノート — の無料診断を提供します。
- **Lumina Pro:** バックリンク自動移行とアーカイブ／ゴミ箱整理を備えた **AI スマート統合**、**孤立ノート一括救出** *（AI 文脈リンク・MOC 作成・一括整理）*、**RAG ベースのリンク切れ一括修復**、**断片化タグ一括正規化**、**放置インボックス移動 & AI 整理レポート**、履歴からの **ワンクリックロールバック**に対応します。
</details>

<details>
<summary><b>ディープリサーチ (Deep Research) — 無料 · Pro</b></summary>

- **無料 (基本):** **保管庫・Web・ハイブリッド**範囲で **Quick** 単一ラウンドリサーチ*（編集可能なサブ質問最大 3 件、保管庫ソース最大 8 件 + Web スニペット最大 5 件）*を実行できます。基本テンプレート 2 種*（要約ブリーフィング・総合リサーチレポート）*、フォルダ絞り込み、ハルシネーション引用を自動除去する決定論的 `[Ek]` インライン引用検証、参考文献の自動生成、リサーチセッション履歴、保存のワンクリック取り消し（Undo）に対応しています。
- **Lumina Pro:** **Standard** *（2 ラウンド、サブ質問最大 5 件）* および **Deep** *（3 ラウンド、サブ質問最大 8 件）* のマルチラウンド **ギャップ分析 (Gap Analysis)**、**保管庫最大 40 件 + Web 本文全文抽出最大 20 件**、Pro 専門テンプレート 3 種*（比較分析マトリクス・文献・ノートレビュー・意思決定メモ）* と **カスタム Vault `.md` テンプレート**、**情報源の矛盾・知識ギャップのインサイトコールアウト**、既存 **MOC バックリンク自動追加**に対応します。
</details>

<details>
<summary><b>デイリーノート AI (Daily Note AI) — 無料 · Pro</b></summary>

- **無料 (基本):** Obsidian コアの **Daily Notes** およびコミュニティの **Periodic Notes** プラグイン設定を自動検出します。最近のデイリーノート・持ち越しタスク・最近編集したノート・任意の AI メモリから **モーニングブリーフィング** と **イブニングラップアップ** を生成し、折りたたみコールアウトとして安全に挿入*（見出し指定・ワンクリック取り消し対応）*。さらに検証済み `[[ウィキリンク]]` 引用・繰り返し未完了タスク検出・選択的な **AI メモリ同期** を備えた **週間 AI 振り返り（最大 7 日間）** を提供します。
- **Lumina Pro:** **月間および任意期間（最大 90 日間）** の AI 振り返り*（長期データ向けの自動 7 日チャンク **Map-Reduce** 要約対応）*、ブリーフィング・ラップアップ・振り返り用の **カスタム Vault `.md` テンプレート** *（ワンクリックサンプル作成付き）*、MCP 経由での **最大 90 日間デイリーノート期間取得** およびブリーフィング・振り返り自動実行に対応します。
</details>

---

## Lumina Pro

Lumina のコア機能は今後もずっと無料で利用でき、以下の 7 機能も基本モードで無料利用可能です。ご自身の API キーやローカルモデルをそのまま使いながら、保管庫全体の一括処理や高度な自動化を使いたい場合に、**買い切りライセンス（最大30日間のオフライン利用に対応）**の **Lumina Pro** へアップグレードできます。

| 機能 | 無料 (基本) | Lumina Pro (買い切りライセンス) |
| :--- | :--- | :--- |
| **モデル比較 (Split Chat)** | 2 モデルの同時比較 | 最大 **4 モデル**、ブラインドアリーナ投票、採用回答の引き継ぎ、Markdown レポート出力 |
| **バッチスタジオ** | 1 回最大 5 ノートの一括処理 | **保管庫全体の一括処理**、ワンクリック一括適用、カスタムプロンプト、バックグラウンドフォルダ自動監視 |
| **AI Voice-to-Note** | 最大 5 分の録音・変換（そのまま文字起こし・すっきり整理） | **長時間の録音・変換**、会議録 / 講義 & カスタム `.md` テンプレート、自動 `[[ウィキリンク]]`、カスタム単語辞書 |
| **Source-to-Note** | 最大 2 ソース（YouTube 15分・Web・PDF 10p 以下）& 基本テンプレート 4 種 | 最大 **10 ソース**（統合・一括生成）、無制限 **Map-Reduce**、**DOCX/EPUB/PPTX** & YouTube 再生リスト、Pro・カスタム `.md` テンプレート、セマンティック RAG & MOC 連携 |
| **ボールト健全性** | 健全性スコア & 5 項目無料スキャン（重複・孤立・リンク切れ・タグ/メタ・放置タスク） | **AI スマート統合**（バックリンク移行）、リンク切れ・タグ一括修復、孤立ノート一括救出、AI 整理レポート、ワンクリックロールバック |
| **ディープリサーチ** | Quick 単一ラウンド（サブ質問 ≤3、保管庫 ≤8 + Web スニペット ≤5）、基本テンプレート 2 種 & 引用検証 | **Standard・Deep** マルチラウンドギャップ分析（サブ質問 ≤8）、**保管庫 40 + Web 全文 20 件**、Pro・カスタム `.md` テンプレート、矛盾/ギャップコールアウト & MOC バックリンク |
| **デイリーノート AI** | モーニングブリーフィング、イブニングラップアップ、週間 AI 振り返り（最大 7 日）、AI メモリ同期 & 取り消し | **月間・任意期間（最大 90 日）** 振り返り（**Map-Reduce**）、ブリーフィング・ラップアップ・振り返り用 **カスタム `.md` テンプレート** |
| **エージェント & 外部 MCP 自動化** | 基本の保管庫読み書き・検索・RAG・デイリーノート MCP ツール（最大 7 日間の期間取得を含む） | **Pro ワークフロー 24 種をチャットや外部 AI（Claude Code・Claude Desktop・Cursor）から自然言語で直接実行** — ディープリサーチ・デイリーノートブリーフィング/振り返り・ソースノート化・音声文字起こし・ボールト健全性診断/修復・バッチ登録・セマンティック Canvas 出力 *（承認・ロールバック保護付き）* |

<p align="left">
  <a href="https://buy.polar.sh/polar_cl_sItwiVKWVsHP1zSy5TCMLFbrf6XN7tY7IpogO15xW2n"><img src="https://img.shields.io/badge/%E2%9C%A6%20Get%20Lumina%20Pro-One--Time%20License-7C3AED?style=for-the-badge" alt="Lumina Pro を購入" /></a>
</p>

アーリーバード価格：**$19 買い切り** *（通常価格 $29 予定 · サブスクリプションなし）*。

---

## デバッグモードとバグ報告

**設定 > その他 & 拡張機能**で詳細設定を有効にし、**デバッグモード**をオンにするとプラグインの内部ログを確認できます。

バグ報告の際は、以下の 3 点をご共有いただけるとスムーズに調査できます：
- **ご利用の OS**（Windows / macOS / Linux / iOS / Android）
- **AI プロバイダーとモデル名**（例：OpenAI / gpt-4o、Ollama / llama3）
- **デバッグモードからコピー（またはダウンロード）したエラーログ** *（個人情報や機密ノートの内容は削除して添付してください）*

👉 **[バグを報告する (GitHub Issues)](https://github.com/lumina-apps/obsidian-lumina/issues)**

---

## サポート & コミュニティ

Lumina は継続的に開発・メンテナンスされているオープンソースプロジェクトです。日々のノート管理や作業効率の向上に役立ったら、GitHub での Star や GitHub Sponsors で開発を応援していただけると嬉しいです！

<p align="left">
  <a href="https://github.com/sponsors/lumina-apps"><img src="https://img.shields.io/badge/GitHub%20Sponsors-Sponsor-EA4AAA?style=for-the-badge&logo=githubsponsors&logoColor=white" alt="GitHub Sponsors" /></a>
  <a href="https://github.com/lumina-apps/obsidian-lumina"><img src="https://img.shields.io/github/stars/lumina-apps/obsidian-lumina?style=for-the-badge&logo=github&color=yellow" alt="GitHub Stars" /></a>
</p>
