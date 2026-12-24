/**
 * Deep Research (deep-research) 도메인 전용 E2E 테스트 스위트 배럴 모듈 (CDP).
 * 실제 구현은 `./research/` 하위 모듈로 분리되어 있습니다.
 */

export { cleanupResearchArtifacts } from './research/research-env.mjs';
export { runResearchFreemiumSuite } from './research/research-freemium.mjs';
export { runResearchProSuite } from './research/research-pro.mjs';
export { runMobileResearchChecks } from './research/research-mobile.mjs';
