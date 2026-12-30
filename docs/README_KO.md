# Lumina: 올인원 AI 어시스턴트 (RAG + MCP + CLI 에이전트)

**`Lumina`는 멀티 LLM 채팅(클라우드 & 로컬), 터미널 CLI 에이전트, 무설정 RAG, 인라인 에디터 AI, 자율형 에이전트, 양방향 MCP를 하나로 결합해 내 보관소를 완성형 AI 작업 공간으로 만들어 주는 옵시디언 올인원 플러그인입니다.**

> **✨ 핵심 AI 기능 100% 무료** — 채팅·RAG·스마트 탐색·인라인 AI·에이전트·MCP·CLI 연동 등 주요 기능을 무료로 사용할 수 있습니다. *(BYOK · 로컬 LLM)*
>
> **⚡ 선택적 Lumina Pro** — 모델 비교·배치 스튜디오·AI 음성 노트·소스 노트화·볼트 건강검진·딥리서치·데일리노트 AI 역시 기본 기능은 무료로 계속 쓸 수 있으며, 대량 처리·멀티라운드 리서치·장기 회고 및 고급 자동화(채팅·외부 MCP 연동 포함)만 일회성 라이선스로 확장됩니다.

<p align="center">
  <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/README.md">English</a> | <b>한국어</b> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_JA.md">日本語</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_ZH.md">简体中文</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_ZH_TW.md">繁體中文</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_ES.md">Español</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_DE.md">Deutsch</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_FR.md">Français</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_PT.md">Português</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_RU.md">Русский</a> | <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_IT.md">Italiano</a>
</p>

<p align="center">
  <a href="obsidian://show-plugin?id=lumina"><img src="https://img.shields.io/badge/dynamic/json?logo=obsidian&logoColor=white&color=7C3AED&label=Obsidian%20Downloads&query=%24%5B%22lumina%22%5D.downloads&url=https%3A%2F%2Fraw.githubusercontent.com%2Fobsidianmd%2Fobsidian-releases%2Fmaster%2Fcommunity-plugin-stats.json&style=for-the-badge" alt="Obsidian Downloads" /></a>
  <a href="https://github.com/lumina-apps/obsidian-lumina/releases"><img src="https://img.shields.io/github/v/release/lumina-apps/obsidian-lumina?style=for-the-badge&logo=github&color=2563EB" alt="Latest Release" /></a>
  <a href="https://github.com/lumina-apps/obsidian-lumina/blob/main/LICENSE"><img src="https://img.shields.io/github/license/lumina-apps/obsidian-lumina?style=for-the-badge&color=059669" alt="License" /></a>
</p>

![Lumina 데모](readme.gif)

---

## 주요 기능 한눈에 보기

| 기능 | 설명 | 플랜 | 지원 플랫폼 |
| :--- | :--- | :---: | :---: |
| **멀티 LLM 채팅** | 노트 문맥을 이해하는 사이드바 AI 채팅. 클라우드·로컬 LLM, 멀티모달 첨부, 노트 컨텍스트 바구니를 지원합니다. | 무료 | 💻 데스크탑 · 📱 모바일* |
| **터미널 CLI 에이전트** | Claude Code, Antigravity, OpenCode, Codex를 옵시디언 사이드 패널에서 읽기/편집 토글과 실시간 사고 스트림으로 실행합니다. | 무료 | 💻 데스크탑 전용 |
| **제로 컨피그 RAG & 스마트 탐색** | 백그라운드 자동 인덱싱, 시맨틱 검색, 중복 문서 경고, 추천 태그·연관 링크 원클릭 삽입을 제공합니다. | 무료 | 💻 데스크탑 · 📱 모바일* |
| **인라인 에디터 AI** | 드래그 퀵 액션(요약·번역·교정), 커서 위치 인라인 프롬프트 바, 고스트 텍스트 자동완성을 지원합니다. | 무료 | 💻 데스크탑 · 📱 모바일* |
| **스마트 에이전트 모드 & MCP** | 자율형 볼트 검색·작성·수정, 데일리 노트, 내장 웹 검색, 양방향 MCP를 인라인 Diff와 승인 카드로 안전하게 제어합니다. | 무료 | 💻 데스크탑 · 📱 모바일* |
| **AI 메모리 · 스킬 · 프로젝트** | 대화 간 장기 기억 유지, 재사용 가능한 마크다운 스킬, 프로젝트별 프롬프트·문맥 폴더 관리를 지원합니다. | 무료 | 💻 데스크탑 · 📱 모바일 |
| **시맨틱 그래프 & 캔버스** | 의미 기반 노트 클러스터를 그래프로 탐색하고, 노트나 그래프를 옵시디언 캔버스로 바로 시각화합니다. | 무료 | 💻 데스크탑 · 📱 모바일 |
| **모델 비교 (Split Chat)** | 여러 AI 모델의 답변을 나란히 비교하고 블라인드 투표로 평가합니다. | 무료 · Pro | 💻 데스크탑 · 📱 모바일 |
| **배치 스튜디오 (Batch Studio)** | 여러 노트의 태그·요약·프론트매터 정리와 백그라운드 폴더 자동감시를 일괄 처리합니다. | 무료 · Pro | 💻 데스크탑 · 📱 모바일 |
| **AI 음성 노트 (Voice-to-Note)** | 전용 보이스 스튜디오에서 음성 녹음·오디오 변환·초안 검토 후 깔끔한 노트·데일리 저널·회의록·커스텀 템플릿으로 저장합니다. | 무료 · Pro | 💻 데스크탑 · 📱 모바일* |
| **소스 노트화 (Source-to-Note)** | YouTube 영상·웹 문서·PDF·오피스 문서를 구조화되고 연결된 옵시디언 노트로 변환합니다. | 무료 · Pro | 💻 데스크탑 · 📱 모바일 |
| **볼트 건강검진 (Vault Health)** | 중복 노트·고아 노트·깨진 링크·파편화 태그·방치된 할 일을 진단하고 AI 병합과 원클릭 치유로 볼트를 정리합니다. | 무료 · Pro | 💻 데스크탑 · 📱 모바일* |
| **딥리서치 (Deep Research)** | 편집 가능한 리서치 플랜으로 볼트와 웹 근거를 수집하고, 검증된 인라인 출처 인용을 갖춘 마크다운 리서치 보고서를 생성합니다. | 무료 · Pro | 💻 데스크탑 · 📱 모바일* |
| **데일리노트 AI (Daily Note AI)** | 최근 데일리노트·할 일·AI 메모리를 바탕으로 모닝 브리핑, 이브닝 랩업, `[[위키링크]]` 출처 기반 주간·월간 AI 회고를 생성합니다. | 무료 · Pro | 💻 데스크탑 · 📱 모바일 |

<sub>\* <b>플랫폼 참고:</b> 로컬 LLM(Ollama, LM Studio), 터미널 CLI 에이전트, 외부 MCP 서버 및 로컬 HTTP MCP 서버, 쉘 명령 실행, 오프라인 로컬 임베딩, 로컬 Whisper STT는 데스크탑 환경이 필요합니다. 모바일에서는 클라우드 LLM, 클라우드 임베딩(RAG·스마트 탐색·볼트 건강검진·딥리서치), 클라우드 STT(또는 데스크탑 동기화 지연 변환)로 AI 음성 노트를 정상 사용할 수 있습니다. 고스트 자동완성은 데스크탑 및 태블릿을 지원합니다.</sub>

**지원 프로바이더:**
- **클라우드 (BYOK):** Google Gemini, OpenAI, Anthropic, Groq, OpenRouter 및 모든 OpenAI 호환 API
- **로컬 (데스크탑):** Ollama, LM Studio 등 로컬 서버
- **CLI 에이전트 (데스크탑):** Claude Code, Antigravity, OpenCode, Codex

---

## 빠른 시작 (Quick Start)

### Track 1: 3단계로 바로 시작하기 (초보자 추천)
1. Lumina를 설치하고 활성화합니다 — [**Obsidian에서 Lumina 열기**](obsidian://show-plugin?id=lumina)
2. Lumina 설정에서 **무료 API 키**를 입력합니다. (원하는 다른 프로바이더도 연결 가능)
   - [Google Gemini API 키 발급받기 (무료)](https://aistudio.google.com/app/apikey)
   - [Groq API 키 발급받기 (무료)](https://console.groq.com/keys)
3. 아무 노트나 열고 우측 사이드바 패널에서 질문해 보세요. *(데스크탑에서는 로컬 RAG 인덱싱이 백그라운드에서 자동 시작됩니다.)*

### Track 2: 에이전트 워크플로우 (CLI 에이전트 & 스마트 에이전트)
1. **설정 > 연결(Connections)**에서 **터미널 CLI 에이전트**(`Claude Code`, `Antigravity`, `OpenCode`, `Codex`), 로컬 LLM 또는 클라우드 AI를 연결합니다.
2. 채팅 패널에서 CLI 에이전트를 선택(**👁️ 읽기 전용** / **✏️ 편집 모드** 전환)하거나, `/mcp`를 입력해 **스마트 에이전트 모드**를 활성화합니다.
3. *"이번 주 회의록을 전부 찾아서 핵심 액션 아이템 요약 노트 하나로 정리해 줘"* 같은 복합 업무를 맡겨 보세요.

> **Lumina Pro 라이선스 키가 있으신가요?** **설정 > 부가 기능 및 기타 > Lumina Pro 라이선스**에 키를 입력하면 모든 Pro 기능이 즉시 활성화됩니다.

> [!IMPORTANT]
> **보안 및 프라이버시 안내**
> - **안전한 키 보관:** 입력한 모든 API 키와 Lumina Pro 라이선스 키는 절대 평문 파일로 저장되지 않으며, 옵시디언 내장 보안 저장소(`SecretStorage`)에 암호화되어 로컬에만 보관됩니다.
> - **오프라인 & 로컬 프라이버시:** 한 번 활성화한 Pro 라이선스는 최대 30일간 오프라인 환경에서도 그대로 사용할 수 있으며(주기적 온라인 재검증 필요), 내장 로컬 임베딩과 로컬 LLM을 사용하면 노트 내용이 외부로 전송되지 않습니다.
> - **볼트 안전장치 (HITL):** AI의 파일 수정은 에디터 **인라인 Diff 검토**와 자동 백업으로 보호되며, 생성·삭제·이동·쉘 실행 같은 민감한 작업은 **인라인 승인 카드**에서 직접 승인해야만 실행됩니다.
> - **외부 네트워크 통신 및 텔레메트리 없음:** Lumina는 **사용자 추적이나 애널리틱스 텔레메트리를 수집하지 않습니다.** 외부 통신은 사용자가 직접 연결한 클라우드 AI · 웹 검색 · 외부 MCP 서버, 소스 노트화에서 직접 입력한 URL(웹 페이지 · YouTube 자막 및 재생목록) 또는 딥리서치(웹 검색 범위 활성화 시 웹 페이지 본문 추출)의 URL 가져오기, 데스크톱에서 선택적으로 사용하는 온디바이스 모델(로컬 임베딩 · 로컬 Whisper)의 최초 다운로드, 그리고 **Lumina Pro** 키를 등록한 사용자의 라이선스 활성화·주기적 검증(`api.polar.sh`, Pro 사용자 전용 · 무료 사용자는 Polar 서버와 통신하지 않으며 노트 내용은 일절 전송되지 않음) 시에만 발생합니다.

---

## 상세 기능 안내 (클릭하여 펼치기)

<details>
<summary><b>멀티 LLM 채팅 · 프로젝트 · 메모리 · 스킬</b></summary>

- **자유로운 모델 전환:** 전용 사이드 패널에서 클라우드 모델(데스크탑·모바일)과 로컬 LLM(Ollama, LM Studio — *데스크탑 전용*)을 자유롭게 전환하며 대화할 수 있습니다.
- **프로젝트 관리:** 프로젝트별로 관련 노트·폴더와 전용 시스템 프롬프트를 묶어 목적에 맞는 문맥을 유지합니다.
- **AI 메모리:** 선호 스타일이나 핵심 정보를 기억해 두어 매번 같은 설명을 반복할 필요가 없습니다.
- **재사용 가능한 스킬:** 마크다운 기반 워크플로우 스킬을 등록해 글쓰기, 리서치, 코딩 작업을 일관된 품질로 실행합니다.
- **빠른 문맥 전달:** 에디터에서 텍스트를 드래그해 우클릭하면 바로 채팅 문맥으로 넘겨 질문할 수 있습니다.
</details>

<details>
<summary><b>터미널 CLI 에이전트 연동 — 데스크탑 전용</b></summary>

- **지원 에이전트:** Anthropic **Claude Code**, Google **Antigravity**, **OpenCode**, OpenAI **Codex**.
- **읽기 전용 / 편집 모드 전환:** 툴바에서 원클릭으로 **👁️ 읽기 전용**(수정 차단, 안전한 탐색·분석)과 **✏️ 편집 모드**를 전환할 수 있습니다.
- **실시간 투명성:** 에이전트의 사고 과정(Thinking)을 접이식 스트림으로 확인하고, 실시간 도구 실행 상태와 수정된 파일 바로가기 뱃지를 제공합니다.
- **문맥 전달 및 외부 연동:** 현재 활성 노트와 첨부 파일을 자동으로 전달하며, 원할 경우 외부 터미널 CLI에서도 Lumina의 볼트 도구를 쓰도록 MCP 설정을 자동 동기화합니다.
</details>

<details>
<summary><b>제로 컨피그 RAG · 스마트 탐색 · 시맨틱 그래프 & 캔버스</b></summary>

- **오프라인 로컬 임베딩 (데스크탑):** 내장 다국어 로컬 임베딩 모델이 플러그인 활성화와 동시에 백그라운드 인덱싱과 실시간 동기화(`watch`)를 자동 처리합니다. 모바일에서는 클라우드 임베딩을 선택해 RAG를 켤 수 있습니다.
- **스마트 탐색 (Smart Discovery):** 작성 중인 노트의 의미를 분석해 유사 문서를 실시간으로 보여주고, 중복 노트를 경고하며, 추천 태그와 `[[위키링크]]`를 원클릭으로 삽입합니다.
- **시맨틱 그래프 & 캔버스:** 의미 유사도 기반의 시맨틱 그래프로 지식 연결망을 탐색하고, 노트나 그래프 클러스터를 옵시디언 캔버스 보드로 자동 시각화할 수 있습니다.
</details>

<details>
<summary><b>인라인 에디터 AI (퀵 액션 · 프롬프트 바 · 자동완성)</b></summary>

- **퀵 액션:** 선택한 텍스트를 에디터 흐름을 끊지 않고 즉시 요약, 번역, 교정, 설명하거나 커스텀 프롬프트로 변환합니다.
- **인라인 프롬프트 바:** 커서 위치에서 바로 프롬프트 바를 열어 본문 재작성·확장·생성을 실행하고 인라인 Diff로 결과를 검토합니다.
- **고스트 텍스트 자동완성:** 현재 문서의 맥락을 읽어 타이핑 중 자연스러운 이어쓰기를 제안합니다 *(데스크탑 및 태블릿 지원)*.
</details>

<details>
<summary><b>스마트 에이전트 모드 & 양방향 MCP</b></summary>

- **자율형 볼트 작업:** 채팅에서 `/mcp`로 에이전트 모드를 켜면 AI가 스스로 노트 검색·읽기·작성·수정·데일리 노트 연동(기간 범위 조회 포함)·웹 검색·터미널 명령 실행*(데스크탑)*을 조합해 복합 작업을 수행합니다.
- **로컬 LLM 지원:** 전용 텍스트 기반 툴 파서를 내장해 고성능 클라우드 모델뿐 아니라 로컬 LLM에서도 에이전트가 원활하게 동작합니다.
- **양방향 MCP *(외부 클라이언트 및 로컬 HTTP 서버: 데스크탑 전용)*:** 옵시디언 안에서 GitHub·DB 등 외부 MCP 서버 도구를 활용하거나, 반대로 Claude Desktop·Cursor 같은 외부 AI가 내 보관소에 접근하도록 연결할 수 있습니다.
- **다중 안전장치:** 인라인 Diff 검토, 인라인 승인 카드(HITL), 자동 덮어쓰기 백업, 도구 호출·길이 제한 설정으로 보관소를 안전하게 보호합니다.
- **Lumina Pro 에이전트·MCP 도구 (24종):** Pro 라이선스 활성화 시 전용 화면을 열지 않아도 내장 채팅이나 외부 AI(Claude Code, Claude Desktop, Cursor)에서 *"지난 한 달치 회고 노트 작성해 줘"*, *"이 주제로 볼트랑 웹 딥리서치해 줘"*, *"이 유튜브 영상 요약해서 노트로 만들어 줘"*, *"중복 노트 찾아서 병합하고 깨진 링크 고쳐 줘"*처럼 자연어로 지시하면 모든 Pro 워크플로우가 바로 실행됩니다.
</details>

<details>
<summary><b>모델 비교 (Split Chat) — 무료 · Pro</b></summary>

- **무료 (기본):** 동일한 프롬프트와 노트 문맥으로 **2개 모델**의 답변을 나란히 비교할 수 있습니다.
- **Lumina Pro:** **최대 4개 모델 동시 비교**, 모델명을 가리고 공정하게 평가하는 **블라인드 아레나 투표**, 채택한 답변을 기준으로 **대화 이어가기**, 비교 결과를 **마크다운 리포트로 내보내기**를 지원합니다.
</details>

<details>
<summary><b>배치 스튜디오 (Batch Studio) — 무료 · Pro</b></summary>

- **무료 (기본):** 태그 정리, 요약, 프론트매터 보정 등의 일괄 AI 작업을 **1회 최대 5개 노트** 단위로 Diff 미리보기와 함께 실행할 수 있습니다.
- **Lumina Pro:** **전체 보관소 일괄 처리**, **원클릭 일괄 수락**, **커스텀 배치 프롬프트**, 새 노트를 자동 처리하는 **백그라운드 폴더 자동감시**를 지원합니다.
</details>

<details>
<summary><b>AI 음성 노트 (Voice-to-Note) — 무료 · Pro</b></summary>

- **무료 (기본):** 전용 **보이스 스튜디오** 탭에서 녹음·업로드·볼트 오디오 선택·드래그&드롭을 지원하며*(탭을 닫아도 플로팅 필로 유지)*, **최대 5분 무료 텍스트 변환** *(5분 초과 녹음도 원본 오디오 안전 저장 · 5분 초과 파일 변환은 Pro)*와 기본 템플릿 3종*(그대로 받아쓰기·AI 깔끔 정리·데일리 저널)*을 제공합니다. **실시간 자막·라이브 메모**, **초안 검토·편집** *(타임스탬프 재생·미리보기/편집·템플릿 재정리)*, **저장 대상 3종** *(새 노트·데일리 노트·기존 노트)*, 로컬 Whisper*(데스크탑)* 및 클라우드 STT*(모바일 지연 대기열)*를 지원합니다.
- **Lumina Pro:** **시간 제한 없는 장시간 음성·오디오 텍스트 변환**, **회의록·강의록** 및 **볼트 커스텀 `.md` 템플릿**, 기존 노트와 연결되는 **자동 `[[위키링크]]`**, **고유명사 사전**을 제공합니다.
</details>

<details>
<summary><b>소스 노트화 (Source-to-Note) — 무료 · Pro</b></summary>

- **무료 (기본):** **YouTube 영상** *(최대 15분)*, **웹 페이지**, **PDF** *(최대 10페이지, 페이지 범위 지정 가능)*를 불러와 **최대 2개 소스**를 통합 합성할 수 있습니다. 기본 템플릿 4종*(원문 클리핑·핵심 요약·강의 스터디·실행 플레이북)*, 결정론적 자동 `[[위키링크]]`, 초안 빠른 재정리, 브라우저 북마클릿 및 `obsidian://lumina-capture` URI 빠른 캡처를 지원합니다.
- **Lumina Pro:** **최대 10개 소스** 통합 합성 및 **개별 노트 일괄 생성(배치)**, 길이·페이지 제한 없는 **Map-Reduce 대용량 처리**, **DOCX·EPUB·PPTX** 문서 및 **YouTube 재생목록** 일괄 가져오기, Pro 전문 템플릿*(논문 리뷰·교차 비교·아토믹 노트)*과 **볼트 커스텀 `.md` 템플릿**, **시맨틱 RAG 연관 노트 추천 및 기존 MOC 역링크 추가**를 지원합니다.
</details>

<details>
<summary><b>볼트 건강검진 (Vault Health) — 무료 · Pro</b></summary>

- **무료 (기본):** **볼트 건강 점수**와 5대 항목 — 의미 기반 중복 노트*(나란히 비교)*, 고아 노트*(단일 `[[위키링크]]` 삽입)*, 깨진·미생성 링크*(로컬 후보 확인)*, 파편화 태그·누락 프론트매터*(Diff 미리보기)*, 방치된 할 일·인박스 노트 — 무료 진단을 제공합니다.
- **Lumina Pro:** 백링크 자동 이전과 아카이브/휴지통 정리를 포함한 **AI 지능형 중복 병합**, **고아 노트 일괄 구출** *(AI 문맥 링크·MOC 묶음·일괄 정리)*, **RAG 기반 깨진 링크 일괄 수정**, **파편화 태그 일괄 정규화**, **방치 인박스 이관 & AI 정리 리포트**, 변경 히스토리 **원클릭 롤백**을 지원합니다.
</details>

<details>
<summary><b>딥리서치 (Deep Research) — 무료 · Pro</b></summary>

- **무료 (기본):** **볼트·웹·하이브리드** 범위에서 **Quick** 단일 라운드 리서치*(편집 가능한 하위 질문 최대 3개, 볼트 출처 최대 8개 + 웹 스니펫 최대 5개)*를 실행합니다. 기본 템플릿 2종*(핵심 요약 브리핑·종합 리서치 리포트)*, 폴더 범위 필터, 환각 인용을 자동 제거하는 결정론적 `[Ek]` 인라인 출처 검증, 참고문헌 자동 생성, 리서치 세션 히스토리, 저장 원클릭 되돌리기(Undo)를 지원합니다.
- **Lumina Pro:** **Standard** *(2라운드, 하위 질문 최대 5개)* 및 **Deep** *(3라운드, 하위 질문 최대 8개)* 멀티라운드 **갭 분석(Gap Analysis)**, 볼트 최대 **40개 + 웹 본문 전문 추출 최대 20개**, Pro 전문 템플릿 3종*(비교 분석 매트릭스·문헌·노트 고찰·의사결정 메모)* 및 **볼트 커스텀 `.md` 템플릿**, **출처 상충·지식 빈틈 인사이트 콜아웃**, 기존 **MOC 역링크 자동 추가**를 지원합니다.
</details>

<details>
<summary><b>데일리노트 AI (Daily Note AI) — 무료 · Pro</b></summary>

- **무료 (기본):** 옵시디언 코어 **Daily Notes** 및 커뮤니티 **Periodic Notes** 플러그인 설정을 자동 인식합니다. 최근 데일리노트·이월 할 일·최근 수정 노트·선택적 AI 메모리를 바탕으로 **모닝 브리핑**과 **이브닝 랩업**을 생성해 접이식 콜아웃으로 안전 삽입*(헤딩 지정·원클릭 되돌리기 지원)*하며, 검증된 `[[위키링크]]` 출처·반복 미완료 할 일 감지·선택적 **AI 메모리 동기화**가 포함된 **주간 AI 회고(최대 7일)**를 제공합니다.
- **Lumina Pro:** **월간 및 임의 기간(최대 90일)** AI 회고*(대용량 기간 자동 7일 청크 **Map-Reduce** 요약 지원)*, 브리핑·랩업·회고용 **볼트 커스텀 `.md` 템플릿** *(원클릭 샘플 생성 포함)*, MCP 기반 **최대 90일 데일리노트 기간 조회** 및 브리핑·회고 자동 실행을 지원합니다.
</details>

---

## Lumina Pro

Lumina의 모든 핵심 기능은 계속 무료로 제공되며, 아래 7가지 기능도 기본 모드로 무료 사용할 수 있습니다. 보유한 API 키와 로컬 모델을 그대로 쓰면서 전체 보관소 규모의 일괄 처리와 고급 자동화가 필요할 때, **일회성 구매(평생 라이선스 · 최대 30일 오프라인 지원)**로 **Lumina Pro**를 확장할 수 있습니다.

| 기능 | 무료 (기본) | Lumina Pro (일회성 라이선스) |
| :--- | :--- | :--- |
| **모델 비교 (Split Chat)** | 2개 모델 동시 비교 | 최대 **4개 모델**, 블라인드 아레나 투표, 채택 답변 이어가기, 마크다운 리포트 내보내기 |
| **배치 스튜디오** | 1회 최대 5개 노트 일괄 처리 | **전체 보관소 일괄 처리**, 원클릭 일괄 수락, 커스텀 프롬프트, 백그라운드 폴더 자동감시 |
| **AI 음성 노트** | 최대 5분 무료 텍스트 변환 *(5분 초과 녹음도 원본 오디오 안전 저장)*, 기본 템플릿 3종 *(받아쓰기·깔끔 정리·데일리 저널)* & 스튜디오 초안 검토 | **시간 제한 없는 장시간 음성·오디오 텍스트 변환**, 회의록·강의록 및 커스텀 `.md` 템플릿, 자동 `[[위키링크]]`, 고유명사 사전 |
| **소스 노트화** | 최대 2개 소스 (YouTube 15분·웹·PDF 10p 이하) & 기본 템플릿 4종 | 최대 **10개 소스** (통합·일괄 생성), 무제한 **Map-Reduce**, **DOCX·EPUB·PPTX** & YouTube 재생목록, Pro·커스텀 `.md` 템플릿, 시맨틱 RAG & MOC 역링크 |
| **볼트 건강검진** | 볼트 건강 점수 & 5대 항목 무료 스캔 (중복·고아·깨진 링크·태그/메타·방치 할 일) | **AI 지능형 중복 병합**(백링크 이전), 깨진 링크·태그 일괄 치유, 고아 노트 일괄 구출, AI 정리 리포트, 원클릭 롤백 |
| **딥리서치** | Quick 단일 라운드 (하위 질문 ≤3, 볼트 ≤8 + 웹 스니펫 ≤5), 기본 템플릿 2종 & 출처 검증 | **Standard·Deep** 멀티라운드 갭 분석 (하위 질문 ≤8), **볼트 40 + 웹 전문 20건**, Pro·커스텀 `.md` 템플릿, 상충·빈틈 콜아웃 & MOC 역링크 |
| **데일리노트 AI** | 모닝 브리핑, 이브닝 랩업, 주간 AI 회고(최대 7일), AI 메모리 동기화 & 되돌리기 | **월간·임의 기간(최대 90일)** 회고(**Map-Reduce**), 브리핑·랩업·회고용 **커스텀 `.md` 템플릿** |
| **에이전트 & 외부 MCP 자동화** | 기본 볼트 읽기·쓰기·검색·RAG·데일리 노트 MCP 도구 (최대 7일 기간 조회 포함) | **Pro 워크플로우 24종을 채팅·외부 AI(Claude Code, Claude Desktop, Cursor)에서 자연어로 바로 실행** — 딥리서치·데일리노트 브리핑/회고·소스 노트화·오디오 텍스트 변환·볼트 건강검진 및 치유·배치 큐 등록·시맨틱 캔버스 내보내기 *(승인·롤백 보호 적용)* |

<p align="left">
  <a href="https://buy.polar.sh/polar_cl_sItwiVKWVsHP1zSy5TCMLFbrf6XN7tY7IpogO15xW2n"><img src="https://img.shields.io/badge/%E2%9C%A6%20Lumina%20Pro%20%EA%B5%AC%EB%A7%A4%ED%95%98%EA%B8%B0-%EC%9D%BC%ED%9A%8C%EC%84%B1%20%EB%9D%BC%EC%9D%B4%EC%84%A0%EC%8A%A4-7C3AED?style=for-the-badge" alt="Lumina Pro 구매하기" /></a>
</p>

얼리버드 가격: **$19 일회성 결제** *(추후 정가 $29 예정 · 구독 없음)*.

---

## 디버그 모드 및 버그 신고

**설정 > 부가 기능 및 기타**에서 고급 설정을 켠 뒤 **디버그 모드**를 활성화하면 플러그인 내부 로그를 확인할 수 있습니다.

버그를 제보하실 때 아래 3가지만 함께 남겨 주시면 빠르게 해결할 수 있습니다:
- **사용 OS** (Windows, macOS, Linux, iOS, Android)
- **AI 프로바이더 및 모델명** (예: OpenAI / gpt-4o, Ollama / llama3)
- **디버그 모드에서 복사(또는 다운로드)한 오류 로그** *(민감한 대화·노트 내용은 제거 후 첨부해 주세요)*

👉 **[버그 신고하기 (GitHub Issues)](https://github.com/lumina-apps/obsidian-lumina/issues)**

---

## 후원 및 커뮤니티

Lumina는 꾸준히 업데이트되는 오픈소스 프로젝트입니다. Lumina가 지식 관리와 작업 효율에 도움이 되었다면, GitHub Star나 GitHub Sponsors로 개발을 응원해 주세요!

<p align="left">
  <a href="https://github.com/sponsors/lumina-apps"><img src="https://img.shields.io/badge/GitHub%20Sponsors-Sponsor-EA4AAA?style=for-the-badge&logo=githubsponsors&logoColor=white" alt="GitHub Sponsors" /></a>
  <a href="https://github.com/lumina-apps/obsidian-lumina"><img src="https://img.shields.io/github/stars/lumina-apps/obsidian-lumina?style=for-the-badge&logo=github&color=yellow" alt="GitHub Stars" /></a>
</p>
