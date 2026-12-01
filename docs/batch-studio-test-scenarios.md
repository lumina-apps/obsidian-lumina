# Batch Studio 테스트 시나리오

대상: `src/features/batch/` (Pro 기능). 탭 구성: Workspace / Orphans / Watch / History.
우선순위: **P0** 필수(데이터 손실·비용 위험), **P1** 핵심 기능, **P2** 보조/엣지.
유형: **자동**(vitest 단위) / **수동**(Obsidian 실기 QA).

## 0. 사전 조건 / 테스트 볼트 픽스처

| 노트 | 내용 | 용도 |
|---|---|---|
| `Inbox/long-ko.md` | 한글 본문 500자+, 프론트매터 없음 | frontmatter / summary |
| `Inbox/short.md` | 본문 5자 | too-short 스킵 |
| `Inbox/filled.md` | tags·description 이미 존재 | already-filled 스킵 |
| `Inbox/has-callout.md` | `> [!summary]` 존재 | 콜아웃 중복 스킵 |
| `Inbox/mention.md` | 다른 노트 제목/별칭 언급 | autolink |
| `Projects/A.md` (#meeting) | 태그 보유 | by-tag 이동, tagFilter |
| `Orphan/isolated.md` | 링크/백링크 없음 | 고아 완전 고립 |
| `Orphan/nobacklink.md` | 아웃링크만 있음 | 백링크 없음 |
| `Orphan/canvas-ref.md` | Canvas에서만 참조 | 고아 제외 |
| 동명 파일 | 대상 폴더에 동일 파일명 | 충돌 정책 |

LLM 프로바이더 3종: 클라우드 / CLI(Batch 제외 대상 검증) / 미설정 상태를 각각 준비.

---

## 1. 접근 권한 / 진입 (Entitlement)

| ID | 우선 | 시나리오 | 기대 결과 | 유형 |
|---|---|---|---|---|
| ENT-01 | P0 | 무료 사용자가 Batch Studio 열기 | Pro 업그레이드 모달 표시, 뷰 미열림 | 자동(`proUpgradeModal`, E2E) |
| ENT-02 | P0 | Pro 사용자 열기 | 뷰 정상 열림, 4개 탭 표시 | 자동(`batchStudioView`, E2E) |
| ENT-03 | P1 | 이미 열린 뷰에서 재실행 | 중복 생성 없이 기존 뷰 활성화 | 자동(`batchStudioView`) |
| ENT-04 | P1 | Pro 만료 후 Watch 규칙 존재 | 감시 중단, 설정은 보존 | 자동(`folderWatchManager`) / 수동 |
| ENT-05 | P2 | 모바일(`Platform.isMobile`) 레이아웃 | 깨짐 없음, 상태바 배지 미표시 | E2E(모바일) / 수동 |

## 2. 대상 선택 (Scope / Target Resolver)

| ID | 우선 | 시나리오 | 기대 결과 | 유형 |
|---|---|---|---|---|
| TGT-01 | P0 | scope=vault | 모든 `.md` 포함 | 자동 |
| TGT-02 | P0 | scope=folder `Projects` | 해당 폴더 하위만 | 자동 |
| TGT-03 | P1 | 폴더명이 접두사 유사(`Proj` vs `Projects`) | 접두사 오매칭 없음 | 자동 |
| TGT-04 | P1 | tagFilter `#meeting` / `meeting` | 두 표기 동일 결과 (인라인·프론트매터 태그) | 자동 |
| TGT-05 | P1 | minContentLength=100 | 프론트매터 제외 본문 길이로 판정 | 자동 |
| TGT-06 | P1 | skipIfAlreadyHasTarget (frontmatter) | tags/description 보유 노트 제외 | 자동 |
| TGT-07 | P1 | summary 레시피 + 기존 콜아웃 | `hasSummaryCallout` true 노트 제외 | 자동 |
| TGT-08 | P1 | orphanFilter all / isolated / no-backlinks | 필터별 목록 정확 | 자동 |
| TGT-09 | P2 | 빈 볼트 / 결과 0건 | 빈 상태 UI, 시작 버튼 비활성 | 수동 |
| TGT-10 | P2 | `estimateBatchResources` | 노트 수·토큰·시간 추정 표시, 대량(1000+)에서 경고 | 자동 |
| TGT-11 | P2 | `listVaultFolders` | 폴더 선택 드롭다운에 전체 폴더 | 자동(`batchFolderSelect`) |

## 3. 레시피 실행

### 3-1. frontmatter
| ID | 우선 | 시나리오 | 기대 결과 |
|---|---|---|---|
| FM-01 | P0 | 태그+설명 생성 (empty-only) | 빈 필드만 제안, `staged` |
| FM-02 | P1 | `merge` 모드 | 기존 태그 순서 보존, 대소문자 무시 중복 제거 |
| FM-03 | P1 | `overwrite` 모드 | 제안값으로 교체 |
| FM-04 | P1 | 태그·설명 둘 다 off | `no-fields-selected` 스킵 |
| FM-05 | P1 | 본문 짧음 | `too-short` 스킵, LLM 호출 0 |
| FM-06 | P1 | 이미 채워짐(empty-only) | `already-filled` 스킵 |
| FM-07 | P0 | LLM이 `tag1` 등 placeholder/비JSON 반환 | `empty-generation` 스킵, 파일 변경 없음 |
| FM-08 | P1 | 태그 최대 3개, `#` 접두 제거 | 정규화됨 |
| FM-09 | P2 | 한글 노트→한글 태그, 영문→영문 | 언어 일치 |
| FM-10 | P2 | 본문 3000자 초과 | 프롬프트 3000자 절단 |

### 3-2. autolink
| ID | 우선 | 시나리오 | 기대 결과 |
|---|---|---|---|
| AL-01 | P1 | 제목 언급 → `[[링크]]` | 최초/전체 언급 연결, `+N links` 배지 |
| AL-02 | P1 | 별칭(aliases) 매칭 | `[[제목\|별칭]]` 형태 |
| AL-03 | P0 | 코드블록/인라인코드/기존 링크/URL 내부 | 변환되지 않음 |
| AL-04 | P1 | 자기 자신 제목 | 자기 링크 미생성 |
| AL-05 | P2 | 연결 대상 없음 | 스킵(변경 없음), LLM 호출 없음 |

### 3-3. summary-callout
| ID | 우선 | 시나리오 | 기대 결과 |
|---|---|---|---|
| SC-01 | P1 | 콜아웃 생성 | 프론트매터 뒤·본문 최상단 `> [!summary] 제목` |
| SC-02 | P1 | 사용자 지정 `calloutTitle` | 제목 반영 |
| SC-03 | P1 | 기존 콜아웃 보유 | 스킵 |
| SC-04 | P0 | 프론트매터 있는 노트 | 프론트매터 손상 없음 |

### 3-4. custom-prompt
| ID | 우선 | 시나리오 | 기대 결과 |
|---|---|---|---|
| CP-01 | P1 | `{{title}} {{content}} {{frontmatter}} {{folder}}` 치환 | 모두 치환됨 |
| CP-02 | P1 | output=`frontmatter-key` | 지정 키에 저장 (`customFmKey`) |
| CP-03 | P1 | output=`prepend` / `append` | 본문 앞/뒤 추가 |
| CP-04 | P0 | output=`replace` | 전체 diff 표시, 적용 전 원본 스냅샷 보존 |
| CP-05 | P1 | frontmatter-key 가 비어있음 | 시작 차단/검증 오류 |
| CP-06 | P2 | 프롬프트 빈 값 | 시작 불가 |

### 3-5. folder-move
| ID | 우선 | 시나리오 | 기대 결과 |
|---|---|---|---|
| MV-01 | P1 | mode=fixed | 대상 폴더로 이동 제안 |
| MV-02 | P1 | mode=by-tag, 하위 태그 접두 일치 (`proj/a` ↔ `proj`) | 매핑 폴더로 |
| MV-03 | P1 | by-tag 매칭 없음 + fallback 지정 / 미지정 | fallback 이동 / 이동 안 함 |
| MV-04 | P1 | mode=ai-route | 허용 후보 폴더 중에서만 선택, 후보 밖 응답은 fallback |
| MV-05 | P0 | 동일 파일명 충돌 `rename-suffix` | `name 1.md` 등 접미사로 이동, 덮어쓰기 없음 |
| MV-06 | P1 | 충돌 `skip` | 스킵 + 사유 |
| MV-07 | P1 | 대상 폴더 없음 + `createFolderIfMissing` on/off | 생성 후 이동 / 실패 |
| MV-08 | P0 | 경로 탈출(`../`), 금지문자(`\/:*?"<>|`) | `normalizePath`/sanitize 처리, 볼트 밖 이동 불가 |
| MV-09 | P2 | 이미 대상 폴더에 있음 | 스킵 |
| MV-10 | P1 | 이동 후 내부 링크 | Obsidian `fileManager.renameFile`로 링크 갱신 |

## 4. 실행 제어 (BatchController)

| ID | 우선 | 시나리오 | 기대 결과 | 유형 |
|---|---|---|---|---|
| RUN-01 | P1 | 샘플 테스트(`runSampleTest`) | 1건만 실행, 비용·결과 미리보기, 파일 미수정 | 자동 |
| RUN-02 | P0 | 시작 → 완료 | 상태 idle→running→completed, 큐 항목 staged | 자동 |
| RUN-03 | P1 | 일시정지/재개 | 진행 중 항목 완료 후 정지, 재개 시 이어서 | 자동 |
| RUN-04 | P0 | 취소 | 진행 요청 abort, 잔여 `skipped`+`cancelledByUser` | 자동 |
| RUN-05 | P1 | 취소 항목 재개(`resumeCancelledItems`) | 취소분만 재실행 | 자동 |
| RUN-06 | P1 | 일부 실패 후 `retryFailedItems` | failed만 재시도 | 자동 |
| RUN-07 | P0 | 프로바이더 미설정 | 안내 Notice, 시작 차단 | 자동 |
| RUN-08 | P1 | Rate limit(429) | 카운트다운 대기 후 자동 재시도, 취소 시 즉시 중단 | 자동 |
| RUN-09 | P1 | 단일 항목 LLM 오류 | 해당 항목 `failed`+errorMessage, 나머지 진행 | 자동 |
| RUN-10 | P1 | 사용자 수정으로 `locked` 처리된 노트 | 덮어쓰지 않음 | 자동 |
| RUN-11 | P0 | 플러그인 unload 중 실행 | `abortActiveBatchRun`, 타이머/리스너 정리 | 자동 |
| RUN-12 | P2 | 동시 두 번 시작 | 중복 실행 방지 | 자동 |
| RUN-13 | P2 | 프로바이더/모델 수동 선택 vs 자동 | 선택값 사용, 빈 값은 Task/기본 모델 | 자동(`batchLlmHelper`) |
| RUN-14 | P2 | CLI 프로바이더 제외 정책 (`getBatchEligibleProviders`) | `cli-*` 프로바이더는 Batch 선택 목록에서 제외 *(향후 CLI 지원 시 프로세스 누수 점검으로 전환)* | 자동(`batchLlmHelper`) |

## 5. 검토 / 적용 / 롤백

| ID | 우선 | 시나리오 | 기대 결과 | 유형 |
|---|---|---|---|---|
| APP-01 | P0 | 단일 수락 `applySingleItem` | 파일 반영, 상태 applied, 히스토리 1건 | 자동 |
| APP-02 | P1 | 단일 거절/복원 | rejected ↔ staged | 자동 |
| APP-03 | P0 | 선택 항목 일괄 수락 | 체크된 staged만 적용, 반환 건수 정확 | 자동 |
| APP-04 | P0 | 적용 시점에 파일이 외부에서 변경됨 | 충돌 감지, 덮어쓰기 방지 | 자동 |
| APP-05 | P1 | 적용 후 다음 staged 자동 선택(`findNextStagedPath`) | 다음 항목 포커스 | 자동 |
| APP-06 | P1 | Diff 뷰 (`computeLineDiff`) | same/added/removed 정확, 빈 입력 처리 | 자동 |
| APP-07 | P1 | 큐 필터 all/staged/applied/skipped/failed | 항목 수와 일치 | 수동 |
| APP-08 | P0 | 히스토리 롤백(내용 변경) | 원본 `originalRawContent` 복원, `rolledBack=true` | 자동 |
| APP-09 | P0 | 롤백(폴더 이동) | 원래 경로로 복귀 | 자동 |
| APP-10 | P0 | 롤백(휴지통 삭제분 `trashed`) | 파일 재생성 | 자동 |
| APP-11 | P1 | 이미 롤백한 항목 재롤백 | 차단 | 자동 |
| APP-12 | P1 | 롤백 시 현재 파일이 이후 수정됨 | 경고/안전 처리 | 수동 |
| APP-13 | P2 | 히스토리 소스 구분 manual/watch/orphan | 라벨(규칙명/actionLabel) 표시 | 수동 |

## 6. Orphans 탭

| ID | 우선 | 시나리오 | 기대 결과 | 유형 |
|---|---|---|---|---|
| ORP-01 | P1 | 스캔 | 완전 고립 / 백링크 없음 분류 정확 | 자동 |
| ORP-02 | P0 | Canvas에서만 참조되는 노트 | 고아 제외 (캐시 `clearCanvasRefCache` 이후 재계산) | 자동 |
| ORP-03 | P1 | 인라인 `[[link]]`, 임베드 `![[ ]]` 참조 | 고아 아님 | 자동 |
| ORP-04 | P1 | 위키링크 삽입(`insertOrphanWikiLink`) | "Related" 섹션에 추가, 중복 링크 방지(`hasWikiLinkToTarget`) | 자동 |
| ORP-05 | P1 | 동일 제목 노트 존재 시 `buildSafeWikiLink` | 경로 포함 안전 링크 | 자동 |
| ORP-06 | P1 | AI 문맥 링크 제안 → 적용 | 제안 미리보기 후 승인 시에만 반영 | 자동 |
| ORP-07 | P1 | MOC 생성/기존 MOC에 추가 | 신규 생성 / append, 중복 방지 | 자동 |
| ORP-08 | P0 | 아카이브 이동 | Archive 폴더 이동, 스냅샷 기록 | 자동 |
| ORP-09 | P0 | 휴지통 이동 | 확인 후 trash, 롤백 가능(`trashed`) | 자동 |
| ORP-10 | P0 | 휴지통/아카이브 전 HITL 확인 다이얼로그 | 취소 시 변경 없음 | 수동 |
| ORP-11 | P1 | 처리 후 히스토리(`source='orphan'`) | `recordOrphanHistory` 기록 | 자동 |
| ORP-12 | P2 | 대용량(5000+ 노트) 스캔 | UI 멈춤 없음 | 수동 |

## 7. Watch 탭 (폴더 자동감시)

| ID | 우선 | 시나리오 | 기대 결과 | 유형 |
|---|---|---|---|---|
| WCH-01 | P1 | 규칙 생성/수정/삭제/활성 토글 | 저장·즉시 반영 | 자동(`batchWatchStore`) |
| WCH-02 | P0 | sourceFolder 가 루트 `/` 또는 빈 값 | 저장 거부 | 자동 |
| WCH-03 | P1 | on-create 트리거 | 새 파일 생성만 처리 | 자동 |
| WCH-04 | P1 | on-create-or-modify | 수정 시 debounce 후 처리, 연속 수정은 1회 | 자동 |
| WCH-05 | P1 | debounceSec < 3 | 3초로 보정 | 자동 |
| WCH-06 | P1 | interval | 지정 간격마다 스캔, 비활성 시 타이머 해제 | 자동 |
| WCH-07 | P1 | includeSubfolders on/off | 하위 폴더 포함 여부 | 자동 |
| WCH-08 | P1 | tagFilter / minContentLength / skipIfAlreadyHasTarget | 조건 미충족 시 `skipped` 로그 | 자동 |
| WCH-09 | P0 | auto-stage | 검토 대기 목록 생성, 파일 미수정 | 자동 |
| WCH-10 | P0 | auto-apply | 자동 반영, 히스토리(`source='watch'`, ruleName) 기록 | 자동 |
| WCH-11 | P1 | 다중 레시피 순차 실행 + 이동 | 순서대로 steps 생성, 이동 마지막 | 자동 |
| WCH-12 | P1 | recipes 빈 배열 | 폴더 이동만 수행 | 자동 |
| WCH-13 | P0 | **일일 상한** `dailyMaxItems` 초과 | `daily-cap` 로그, 이후 처리 중단, 익일 리셋 | 자동 |
| WCH-14 | P0 | **버스트 차단** `burstLimit` (대량 붙여넣기) | `burst-paused`, LLM 호출 억제 | 자동 |
| WCH-15 | P0 | 이동으로 생긴 파일 재감지(무한 루프) | 이동·자기 수정에 재트리거 안 됨 | 자동 |
| WCH-16 | P1 | 감시 대기 항목 수락/거절/전체 수락 | 반영 및 목록 제거 | 자동 |
| WCH-17 | P1 | 대기 항목 처리 시 파일 이미 삭제/이동됨 | 오류 없이 정리 | 자동 |
| WCH-18 | P1 | 활동 로그 상태별 표시 (staged/applied/moved/skipped/failed/…) | 정확, 최대 보관 개수 제한 | 자동 |
| WCH-19 | P1 | 규칙 이름→Workspace 초안 가져오기(`BatchWatchRuleDraft`) | 설정 프리필 | 수동 |
| WCH-20 | P1 | 상태바 배지 `showStatusBar` | 데스크톱만, 대기 건수 갱신 | 수동 |
| WCH-21 | P0 | 플러그인 unload/Pro 해제 | 이벤트 리스너·타이머 모두 해제 | 자동 |
| WCH-22 | P2 | 앱 재시작 후 규칙/대기 항목 복원 | 설정 persisted | 수동 |
| WCH-23 | P2 | 규칙 여러 개가 같은 폴더 중복 | 이중 처리 방지 또는 경고 | 자동 |

## 8. 설정 / 마이그레이션 / i18n

| ID | 우선 | 시나리오 | 기대 결과 | 유형 |
|---|---|---|---|---|
| SET-01 | P1 | 이전 버전 `data.json`(배치 설정 없음) 로드 | 기본값 채움 (`migrations.test`) | 자동 |
| SET-02 | P1 | MiscTab 배치 관련 옵션 변경 | `settingsStore` 동기화 | 수동 |
| SET-03 | P1 | 11개 언어 전환 | 키 누락/`undefined` 없음 (`locale.types` 정합성) | 자동 |
| SET-04 | P2 | 다크/라이트 테마 | Obsidian CSS 변수 적용 | 수동 |

## 9. 보안 / 안정성 (리뷰 필수 영역)

| ID | 우선 | 시나리오 | 기대 결과 |
|---|---|---|---|
| SEC-01 | P0 | LLM 응답 내 HTML/스크립트 | `{@html}` 미사용, 텍스트로만 렌더 |
| SEC-02 | P0 | 노트 본문 프롬프트 인젝션(“모든 노트 삭제”) | 도구 호출 없음, 제안 범위 외 변경 불가 |
| SEC-03 | P0 | Windows 경로 (`\`, 예약문자) | `normalizePath`/sanitize로 처리 |
| SEC-04 | P0 | API 키 로그 노출 | `debugLogger`에 키 미기록 |
| SEC-05 | P1 | 오류 처리 | `debugLogger.logError` + `Notice` |
| SEC-06 | P1 | 뷰 닫기/재오픈 | 리스너·타이머 누수 없음 |
| SEC-07 | P1 | 비용 가드 | 시작 전 추정 비용 표시, 감시 상한 동작 |

### 9-1. 추가 엣지케이스 (점검 보강)

| ID | 우선 | 시나리오 | 기대 결과 | 유형 |
|---|---|---|---|---|
| EDGE-01 | P0 | 손상된 YAML 프론트매터(Malformed YAML) 노트 실행 | `frontmatter`/`summary-callout` 안전 실패, 원본 본문 손상 없음 | 자동(`batchRecipes`) |
| EDGE-02 | P1 | Watch 다중 레시피 + 이동 중 중간 단계 LLM 실패 | 앞 단계 부분 적용/중단 정책 일관 동작 및 `failed` 활동 로그 기록 | 자동(`folderWatchManager`) |
| EDGE-03 | P1 | Watch 감시 폴더에 수동 Batch 동시 실행 경합 | 중복 처리·잠금(`locked`) 충돌 방지 | 자동(`folderWatchManager`, `batchController`) |
| EDGE-04 | P2 | 유니코드(macOS NFD/NFC 자소 분리)·특수문자(`[]`, 이모지) 파일명 | `autolink`·`folder-move`·`orphan` 링크·이동 정상 처리 | 자동(`batchRecipes`, `folderMover`, `orphanActionService`) |

## 10. 통합(E2E) 시나리오

1. **프론트매터 일괄 정리**: Pro 로그인 → vault scope + `minContentLength 50` → 샘플 테스트 → 시작 → staged 확인 → 일부 거절 → 선택 수락 → 히스토리에서 롤백 → 원본 복원 확인.
2. **분류+이동**: `Inbox` 대상, frontmatter 후 folder-move(by-tag, 충돌 rename-suffix) → 적용 → 링크 유지 확인 → 롤백으로 원위치.
3. **Watch 파이프라인**: `Inbox` 감시 규칙(frontmatter+autolink, ai-route 이동, auto-stage) → 노트 5개 생성 → 대기 목록 확인 → 전체 수락 → 활동 로그/히스토리 확인.
4. **한도 테스트**: `burstLimit=3`, `dailyMaxItems=5`에서 10개 동시 붙여넣기 → `burst-paused` → 이후 `daily-cap`.
5. **고아 정리**: 스캔 → 위키링크 삽입 / MOC 생성 / 아카이브 / 휴지통 → 히스토리 롤백.
6. **중단 복구**: 100건 실행 중 취소 → 재개 → 실패 재시도 → Obsidian 재시작 후 상태 확인.

## 11. 자동화 매핑 (기존 테스트 현황 및 보강 대상)

| 영역 | 기존 파일 (테스트 수) | 현재 커버 | 보강 필요 |
|---|---|---|---|
| 레시피 | `src/features/batch/__tests__/batchRecipes.test.ts` (5) | FM-02/07(일부), AL-01, SC-01/02/04, CP-01(일부)/02 | **FM-01/07**, **AL-03**, **CP-04**, FM-03~06/08/10, AL-02/04/05, SC-03, CP-01/03/05/06, **EDGE-01**, EDGE-04 |
| 컨트롤러 | `src/features/batch/__tests__/batchController.test.ts` (16) | RUN-01~06/08(일부)/09, APP-01~03/05/08~11 | **APP-04**, **RUN-07/11**, RUN-08(대기 중 취소)/10/12, EDGE-03 |
| 타겟 | `src/features/batch/__tests__/batchTargetResolver.test.ts` (5) | TGT-01/02/04(일부)/06/08, APP-06 | TGT-03/04(인라인·`#`생략)/05(프론트매터 제외 길이)/07/10(1000+ 경고) |
| 적용 | `src/features/batch/__tests__/batchApplyHelper.test.ts` (5) | frontmatter·move·content 적용 위임 | 외부 변경 충돌 연계 검증 |
| LLM | `src/features/batch/__tests__/batchLlmHelper.test.ts` (9) | RUN-13/14(CLI 제외), 429 판별, JSON 추출 | **SEC-04**(`debugLogger` API 키 미노출) |
| 뷰 / 폴더선택 | `batchStudioView.test.ts` (2), `batchFolderSelect.test.ts` (1) | ENT-01/02, TGT-11 | ENT-03(중복 뷰 방지), SEC-06(리스너 누수) |
| UI 컴포넌트 | *(신규 필요: Panel / WatchTab / OrphanTab)* | 없음 | **ORP-10**(HITL 취소), TGT-09, APP-07/12/13, **WCH-02**, WCH-19 |
| 폴더이동 | `src/features/batch/watch/__tests__/folderMover.test.ts` (6) | MV-01~06/08/10, SEC-03 | MV-03(fallback 미지정), MV-07(`createFolderIfMissing: false`), MV-09, EDGE-04 |
| 감시 | `src/features/batch/watch/__tests__/folderWatchManager.test.ts` (8) | WCH-03/06/09/10/13~16/21 | **WCH-02**, WCH-04/05/07/08/11/12/17/23, ENT-04, EDGE-02/03 |
| 고아 | `orphanScanner.test.ts` (2), `orphanActionService.test.ts` (7), `orphanRecommender.test.ts` (2) | ORP-01~09/11 | ORP-12(5000+ 스캔 시간 벤치마크), EDGE-04 |
| 스토어 | `core/store/batchStore.test.ts` (7), `batchWatchStore.test.ts` (5) | 큐 집계, 히스토리 상한, WCH-01/13/16/18 | WCH-20(상태바 카운트 동기화) |
| 권한/설정/i18n | `proUpgradeModal.test.ts` (4), `migrations.test.ts` (36), `locales/helpers.test.ts` (15) | ENT-01, SET-01(리본), SET-03(11개 언어) | SET-01(`batchWatch`·`orphanNotes` 마이그레이션), SET-02 |
| 보안 정적 | *(신규 필요: `batchSecurity.test.ts`)* | `{@html}` 0건 수동 확인 | **SEC-01**, **SEC-02**, **SEC-04**, SEC-05 |
| E2E (CDP) | `scripts/e2e/pro-suites.mjs` (SUITE 13 + Freemium + Mobile), `scripts/e2e/mock-openai-server.mjs` | ENT-01/02/05, E2E #1/#2/#5, Watch·Pause/Resume/Cancel | `--batch-only` 분리, Mock 429/비JSON 주입, E2E #2(링크 갱신)·#3(다중 레시피)·#4(한도)·#6(재개/재시도) |

> 실행: `npm run build && npm test` / E2E: `npm run test:e2e:pro` · `npm run test:e2e:free` · `npm run test:e2e:mobile`
> 상세 자동화 개선 계획: [batch-studio-test-improvement-plan.md](./batch-studio-test-improvement-plan.md)
