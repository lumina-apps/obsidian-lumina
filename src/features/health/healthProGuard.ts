import { canUseProFeature } from '../../core/store/entitlementStore';
import { t } from '../../shared/locales/helpers';

/**
 * Vault Health Pro 전용 치유·일괄 작업 실행 전 권한을 재검증합니다.
 * 권한이 없는 경우 사용자 안내 메시지와 함께 예외를 발생시킵니다.
 */
export function assertVaultHealthPro(): void {
	if (!canUseProFeature('vault-health')) {
		throw new Error(t('vaultHealth.proLockedReason'));
	}
}
