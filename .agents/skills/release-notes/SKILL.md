---
name: release-notes
description: >-
  Use this skill whenever the user asks to write or draft release notes (릴리스 노트 작성/정리).
  Generates concise Korean release notes strictly scoped to changes made in the current conversation session,
  following the project's Markdown template and 30-50 character noun-ending style.
---

# Release Notes 작성 가이드

## 1. 대상 범위 (필수)
- **현재 대화 세션에서 실제로 수정한 내용만** 포함한다.
- 이전 커밋 이력, 다른 대화 세션의 작업, 현재 세션과 무관한 워킹 트리 변경 사항은 포함하지 않는다.

## 2. 출력 양식
아래 마크다운 구조를 따른다. 해당 항목이 없는 섹션은 생략하고, 기능 개선·버그 수정은 필요에 따라 `#### 도메인명`으로 묶는다.

```markdown
## vX.Y.Z — Release Notes

### 새로운 기능
- ...

### 기능 개선

#### 도메인명
- ...

### 버그 수정

#### 도메인명
- ...
```

- 버전(`vX.Y.Z`)은 사용자가 지정한 값을 우선 사용하고, 미지정 시 `manifest.json` 버전을 참고해 표기한다.

## 3. 문장 작성 규칙
- **길이**: 각 항목은 공백 포함 **30~50자**의 간략한 한국어 한 줄로 작성한다.
- **종결 어미**: `~습니다`, `~합니다`, `~했습니다`를 사용하지 않고 **`~ 추가`, `~ 개선`, `~ 수정`, `~ 지원`, `~ 개편`, `~ 표시`** 등 간결한 **명사형**으로 끝맺는다.
- **표현 관점**: 내부 파일명·함수명·CSS 클래스명 대신 사용자에게 드러나는 기능 및 UX 변화 중심으로 작성한다.

## 4. 작성 예시
- `스마트 탐색 필터에 볼트 폴더·태그 자동 목록 팝오버와 칩 선택 추가`
- `상단 건강검진·검색·필터 3줄의 레이아웃과 시각적 구분 개선`
- `공백 포함 폴더명이나 유사 이름 폴더 필터링 시 경로 오매칭 수정`
