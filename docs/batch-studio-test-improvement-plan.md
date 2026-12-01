# Batch Studio 테스트 자동화 개선 플랜

기준 시나리오: [batch-studio-test-scenarios.md](./batch-studio-test-scenarios.md)
점검 일자: 2026-12-02

## 1. 현황 요약

- **단위·UI 테스트 (Vitest)**: 배치스튜디오 핵심 및 스토어 **19개 파일 112개 테스트 전부 통과** (`npm run test:batch`, 소요 시간 ~1.5초).
  - 핵심 로직(8): `batchRecipes`, `batchRecipesEdge`, `batchController`, `batchTargetResolver`, `batchApplyHelper`, `batchLlmHelper`, `batchStudioView`, `batchFolderSelect`
  - 보안 불변식(1): `batchSecurity` (`SEC-01`, `SEC-02`, `SEC-04`)
  - UI 컴포넌트(3): `batchStudioPanel` (`TGT-09`, `APP-07`, `APP-12`, `APP-13`), `batchWatchTab` (`WCH-02`, `WCH-05`, `WCH-19`), `batchOrphanTab` (`ORP-10`)
  - Watch/이동(2): `folderMover`, `folderWatchManager` (`WCH-02/04/07/12/17`, `ENT-04`, `EDGE-02/03`)
  - Orphans(3): `orphanScanner`, `orphanActionService`, `orphanRecommender`
  - 스토어(2): `batchStore`, `batchWatchStore`
- **E2E 테스트 인프라 (CDP + Mock OpenAI 서버)**: `scripts/e2e-cdp-runner.mjs`에 `--batch-only` 단독 실행 플래그와 `package.json`의 `test:e2e:batch` 스크립트 추가 완료, `scripts/e2e/mock-openai-server.mjs`에 `setRateLimitOnce`·`setMalformedJsonOnce` 오류 주입 메서드 추가 완료.
- **완료된 개선 항목**:
  1. **Phase 1 P0 단위테스트 & 보안 정적 검사 완료**: `FM-01/03~08/10`, `AL-02~05`, `SC-03`, `CP-01/03~06`, `RUN-07/08/11/12`, `APP-04`, `WCH-02/04/05/07/12/17`, `ENT-03/04`, `TGT-03/04/05/10`, `SEC-01/02/04`, `EDGE-01~04`.
  2. **Phase 2 Svelte UI 컴포넌트 테스트 완료**: `batchStudioPanel.test.ts`, `batchWatchTab.test.ts`, `batchOrphanTab.test.ts`.
  3. **Phase 3~4 테스트 실행 인프라 보강 완료**: `--batch-only` 플래그, Mock 서버 429/비JSON 오류 주입, `npm run test:batch` / `test:batch:coverage` / `test:e2e:batch` 스크립트 *(CI 워크플로우는 보류)*.

## 2. 시나리오별 누락·부분 커버 매트릭스

| 영역 | 상태 | 누락·부분 커버 항목 (**P0 우선**) |
|---|---|---|
| **1. Entitlement** | 부분 | `ENT-03`(중복 뷰 방지), `ENT-04`(Pro 만료 시 Watch 중단·설정 보존), `ENT-05`(모바일 상태바 배지 미표시 단언) |
| **2. Scope/Target** | 부분 | `TGT-03`(접두사 유사 폴더), `TGT-04`(인라인 태그/`#` 생략), `TGT-05`(프론트매터 제외 본문 길이), `TGT-07`(리졸버 단위), `TGT-09`(빈 상태 UI), `TGT-10`(1000+ 경고) |
| **3-1. frontmatter** | 미흡 | **`FM-01`**(empty-only), **`FM-07`**(비JSON/빈 응답 `empty-generation` 스킵), `FM-03/04/05/06/08`(최대 3개)/`10`(3000자 절단) |
| **3-2. autolink** | 미흡 | **`AL-03`**(코드블록/인라인코드/기존 링크/URL 내부 비변환), `AL-02`(aliases), `AL-04`(자기 링크 방지), `AL-05`(대상 없음 스킵) |
| **3-3/4. summary · custom** | 부분 | **`CP-04`**(`replace` diff·스냅샷), `SC-03`(기존 콜아웃 스킵), `CP-01`(`{{content}}`/`{{frontmatter}}`), `CP-03`(`append`), `CP-05/06`(빈 값 차단) |
| **3-5. folder-move** | 양호 | `MV-03`(fallback 미지정 미이동), `MV-07`(`createFolderIfMissing: false`), `MV-09`(이미 대상 폴더 스킵), `MV-10`(이동 후 타 노트 내부 링크 갱신) |
| **4. 실행 제어** | 양호 | **`RUN-07`**(프로바이더 미설정 차단), **`RUN-11`**(unload 시 `abortActiveBatchRun`), `RUN-08`(429 대기 중 취소 즉시 중단), `RUN-10`(외부 수정 `locked`), `RUN-12`(동시 시작 방지) |
| **5. 검토/적용/롤백** | 양호 | **`APP-04`**(적용 시점 외부 변경 충돌 감지), `APP-12`(롤백 시 이후 수정 경고), `APP-13`(manual/watch/orphan 라벨) |
| **6. Orphans** | 양호 | **`ORP-10`**(휴지통/아카이브 HITL 취소 경로), `ORP-12`(5000+ 대용량) |
| **7. Watch** | 부분 | **`WCH-02`**(루트 `/`·빈 폴더 거부), `WCH-04/05`(연속 수정 1회 디바운스·3초 보정), `WCH-07/08/11/12/17/19/20/23` |
| **8. 설정/i18n** | 양호 | `SET-01`(`batchWatch`·`orphanNotes` 구버전 마이그레이션), `SET-02`(MiscTab 동기화) *(※ `SET-03` 11개 언어 정합성은 이미 완전 커버)* |
| **9. 보안/안정성** | 미흡 | **`SEC-01`**(`{@html}` 금지 정적 검사), **`SEC-02`**(인젝션 범위 외 쓰기 차단), **`SEC-04`**(`debugLogger` API 키 미노출), `SEC-05/06/07` |
| **10. E2E 통합 1~6** | 부분 | #2(이동 후 내부 링크 유지), #3(다중 레시피+`ai-route`+5건 전체 수락+활동 로그), #4(버스트·일일 한도 E2E), #6(취소 재개·실패 재시도·재시작 복원) |

## 3. 단계별 테스트 자동화 개선 플랜

### Phase 1. P0 단위테스트 보강 & 보안 정적 검사 (최우선)
- `src/features/batch/__tests__/batchRecipes.test.ts`
  - `FM-01`, `FM-03~08`, `FM-10` 추가 (empty-only/overwrite/no-fields/too-short/already-filled/비JSON `empty-generation`/최대 3태그/3000자 절단).
  - **`AL-03`**(코드펜스·인라인코드·기존 `[[링크]]`·URL 보호), `AL-02`(aliases), `AL-04`(자기 링크 방지), `AL-05`(대상 없음 스킵) 추가.
  - `SC-03`(기존 콜아웃 스킵), **`CP-04`**(`replace` 모드 diff·원본 보존), `CP-01`(`{{content}}`/`{{frontmatter}}`), `CP-03`(`append`), `CP-05/06`(빈 값 검증) 추가.
  - `EDGE-01`(손상된 YAML 프론트매터 안전 실패), `EDGE-04`(유니코드 NFD/NFC·특수문자 파일명) 추가.
- `src/features/batch/__tests__/batchController.test.ts`
  - **`APP-04`**(적용 시점 외부 변경 충돌 감지·덮어쓰기 방지), **`RUN-07`**(프로바이더 미설정 Notice+차단), **`RUN-11`**(unload 시 `abortActiveBatchRun` 정리), `RUN-08`(429 카운트다운 중 취소 즉시 중단), `RUN-12`(동시 두 번 시작 차단) 추가.
- `src/features/batch/watch/__tests__/folderWatchManager.test.ts`
  - **`WCH-02`**(루트 `/`·빈 폴더 거부), `WCH-04/05`(연속 수정 1회 디바운스·3초 하한 보정), `WCH-07/08/11/12/17/23`, `ENT-04`(Pro 만료 시 감시 중단·설정 보존), `EDGE-02/03` 추가.
- `src/features/batch/__tests__/batchTargetResolver.test.ts` & `batchStudioView.test.ts`
  - `TGT-03/04/05/07/10`(1000+ 경고), `ENT-03`(이미 열린 뷰 재활성화), `SEC-06`(닫기·재오픈 리스너 정리) 추가.
- `src/features/batch/__tests__/batchSecurity.test.ts` (신규)
  - `src/features/batch/ui/*.svelte` 내 `{@html}` 미사용 정적 검사(`SEC-01`).
  - `debugLogger` 출력에 API 키(`sk-...` 등) 미포함 검증(`SEC-04`).
  - 프롬프트 인젝션 문자열 입력 시 허용 필드 외 파일 변경 불가 불변식 검증(`SEC-02`).

### Phase 2. Svelte UI 컴포넌트 테스트로 '수동' 항목 자동화 전환
- 이미 설치된 `@testing-library/svelte` + `jsdom`을 활용해 대형 UI 컴포넌트 3종(`BatchStudioPanel.svelte`, `BatchOrphanTab.svelte`, `BatchWatchTab.svelte`)의 핵심 안전장치 테스트 추가.
- 자동화 전환 대상:
  - **`ORP-10`**: 휴지통/아카이브 HITL 확인 다이얼로그에서 '취소' 클릭 시 파일 변경 0건.
  - `TGT-09`: 결과 0건 빈 상태 UI 및 시작 버튼 비활성.
  - `APP-07`, `APP-12`, `APP-13`: 5종 큐 필터 건수 일치, 롤백 시 외부 수정 경고 UI, 히스토리 `manual`/`watch`/`orphan` 라벨 구분.
  - `WCH-02`, `WCH-19`: 루트 폴더 저장 거부 검증 메시지, 규칙 → Workspace 초안 프리필.

### Phase 3. CDP E2E 러너 및 Mock 서버 고도화
- `scripts/e2e-cdp-runner.mjs`: `--batch-only` 플래그를 추가해 Split Chat·Voice-to-Note 없이 Batch Studio 스위트만 빠르게 단독 실행.
- `scripts/e2e/mock-openai-server.mjs`: `setRateLimitOnce(modelId)`(HTTP 429) 및 `setMalformedJsonOnce(modelId)` 주입 메서드 추가.
- `scripts/e2e/pro-suites.mjs` SUITE 13 보강:
  - E2E #2: `folder-move` 적용 후 다른 노트의 내부 `[[링크]]` 자동 갱신 여부 검증.
  - E2E #3·#4: Watch 다중 레시피(`frontmatter`+`autolink`)+`ai-route` 이동 및 `burstLimit=3`/`dailyMaxItems=5` 대량 생성 한도 검증.
  - E2E #6: 취소 후 `resumeCancelledItems` 재개 및 실패 후 `retryFailedItems` 재시도 검증.
  - `ENT-05`: 모바일 E2E(5-C)에서 상태바 배지 미표시 단언 추가.

### Phase 4. 원커맨드 실행 & CI 자동화
- `package.json` 스크립트 추가:
  - `"test:batch": "vitest run src/features/batch src/core/store/batchStore.test.ts src/core/store/batchWatchStore.test.ts"`
  - `"test:batch:coverage": "vitest run --coverage src/features/batch src/core/store/batchStore.test.ts src/core/store/batchWatchStore.test.ts"`
  - `"test:e2e:batch": "node scripts/e2e-cdp-runner.mjs --batch-only --require-pro"`
- `.github/workflows/ci.yml` 신설:
  - `push` 및 `pull_request` 이벤트에서 `npm ci --legacy-peer-deps && npm run build && npm test` 자동 실행.

## 4. 자동 스크립트로 커버가 어려운 영역 (수동 QA 체크리스트)

| 시나리오 ID | 항목 | 자동화 제약 사유 | 보완 전략 |
|---|---|---|---|
| **FM-09** | 한글→한글, 영문→영문 태그 언어 일치 | 실제 LLM 출력 품질·확률적 응답에 의존 | 프롬프트 언어 지시문 포함은 단위테스트로 검증, 실모델은 릴리스 전 스모크 체크 |
| **WCH-22 / E2E #6** | Obsidian 앱 완전 종료 후 재시작 복원 | 단일 CDP 세션에서 앱 프로세스 재기동 오케스트레이션 불안정 | 플러그인 `disablePlugin`/`enablePlugin` 리로드(E2E) + `data.json` 직렬화 단위테스트로 대체, 실재기동 1회 수동 확인 |
| **SET-04 / ENT-05** | 다크·라이트 테마 대비 및 실기기 모바일 UX | CDP 모바일 에뮬레이션으로 오버플로·높이는 검증 가능하나 실제 iOS/Android WebView·CSS 대비는 육안 확인 필요 | 스크린샷 비교 + 릴리스 전 실기기 1회 점검 |
| **ORP-12** | 5000+ 노트 대용량 스캔 UI 프리징 | jsdom에서는 메인 스레드 프레임 드랍 측정 불가 | 5000개 가상 파일 스캔 시간 상한 벤치마크 단위테스트 추가 + 실기 체감 확인 |
| **ENT-04 (실서버)** | 실제 라이선스 서버 만료 시점의 권한 회수 | 외부 라이선스 서버 만료 토큰 상태 재현 불가 | `entitlementStore` 전환 모킹 단위테스트로 커버, 실서버 연동은 수동 1회 검증 |
| **SEC-02 (실모델)** | 실제 LLM 대상 프롬프트 인젝션 우회 여부 | 모델별 취약성은 비결정적 | 도구 미노출·허용 범위 외 쓰기 차단 불변식을 단위테스트로 강제 |

## 5. 스펙 정합성 및 시나리오 보강 메모

- **CLI 프로바이더 (`RUN-14`)**: `batchLlmHelper.ts`의 `getBatchEligibleProviders`가 `cli-*` 프로바이더를 의도적으로 제외하고 있음. Batch Studio에서 CLI 미지원 정책을 유지하는 한 `RUN-14`는 제외 정책 검증으로 관리하고, 향후 CLI 지원이 추가될 때 프로세스 누수 점검으로 확장.
- **추가 엣지케이스 (`EDGE-01~04`)**: 손상된 YAML 프론트매터, Watch 다중 레시피 중간 실패, Watch+수동 Batch 동시 경합, 유니코드 NFD/NFC·특수문자 파일명을 시나리오 문서 9-1절에 반영 완료.
