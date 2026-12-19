/**
 * QuickSettings 프리셋 상수
 *
 * 온도(creativity)와 최대 토큰(length) 버튼 그룹에 사용되는
 * 값, 활성화 임계값, i18n 키를 한 곳에서 관리합니다.
 */

export interface PresetOption {
	/** 설정값 */
	value: number;
	/** i18n 접미사 키 (settings.chat.quickSettings.{i18nKey}) */
	i18nKey: string;
	/** 버튼에 병기할 보조 수치 라벨 (예: "4K", "8K", "16K") */
	subLabel?: string;
}

export const TEMPERATURE_PRESETS: readonly PresetOption[] = [
	{ value: 0.2, i18nKey: "precise" },
	{ value: 0.7, i18nKey: "balanced" },
	{ value: 1.0, i18nKey: "creative" },
] as const;

export const TOKEN_PRESETS: readonly PresetOption[] = [
	{ value: 4096, i18nKey: "short", subLabel: "4K" },
	{ value: 8192, i18nKey: "medium", subLabel: "8K" },
	{ value: 16384, i18nKey: "long", subLabel: "16K" },
] as const;