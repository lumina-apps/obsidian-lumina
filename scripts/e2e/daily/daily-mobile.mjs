/**
 * 모바일(390x844) 환경 Daily Note AI 검증 모듈입니다.
 */

import { cleanupDailyArtifacts } from './daily-env.mjs';

/**
 * 모바일(390x844) 환경에서 DailyHubView 마운트, 가로 오버플로 0 및 티어별 프리셋 잠금 검증.
 */
export async function runMobileDailyChecks(client, _input, reporter, _mockServer, mode) {
	const tMob = Date.now();
	try {
		const mobRes = await client.evaluate(`(async () => {
			app.workspace.getLeavesOfType('lumina-daily-hub').forEach((l) => l.detach());
			app.commands.executeCommandById('lumina:open-daily-hub');

			const dead = Date.now() + 4000;
			while (Date.now() < dead) {
				if (document.querySelector('.lumina-daily-hub.is-mobile')) break;
				await new Promise((r) => setTimeout(r, 100));
			}
			const hub = document.querySelector('.lumina-daily-hub.is-mobile');
			if (!hub) return { success: false, reason: 'Mobile DailyHubPanel did not mount' };

			await new Promise((r) => setTimeout(r, 150));
			const briefingOverflowOk = hub.clientWidth > 0 && hub.scrollWidth <= hub.clientWidth + 4;

			// 회고 탭 전환 및 오버플로 + 티어 게이트 검증
			const tabs = Array.from(hub.querySelectorAll('button.lumina-daily-hub__tab'));
			tabs[1]?.click();
			await new Promise((r) => setTimeout(r, 200));
			const rollupOverflowOk = hub.clientWidth > 0 && hub.scrollWidth <= hub.clientWidth + 4;

			const presets = Array.from(hub.querySelectorAll('button.lumina-daily-preset'));
			const isFreemium = ${JSON.stringify(mode === 'freemium')};
			let tierCheckOk = false;

			document.querySelectorAll('.lumina-pro-upgrade-modal__close-btn').forEach((b) => b.click());
			document.querySelectorAll('.notice').forEach((n) => n.remove());

			if (isFreemium) {
				const hasLock = Boolean(presets[1]?.textContent?.includes('🔒'));
				presets[1]?.click();
				await new Promise((r) => setTimeout(r, 150));
				const stayedWeekly = Boolean(presets[0]?.classList.contains('is-active'));
				const lockShown = Boolean(
					document.querySelector('.lumina-pro-upgrade-modal') ||
					document.querySelector('.notice .lumina-pro-notice-link'),
				);
				tierCheckOk = hasLock && stayedWeekly && lockShown;
			} else {
				presets[2]?.click(); // Custom
				await new Promise((r) => setTimeout(r, 120));
				tierCheckOk = hub.querySelectorAll('.lumina-daily-dates input[type="date"]').length === 2;
				presets[0]?.click();
			}

			document.querySelectorAll('.lumina-pro-upgrade-modal__close-btn').forEach((b) => b.click());
			document.querySelectorAll('.notice').forEach((n) => n.remove());
			app.workspace.getLeavesOfType('lumina-daily-hub').forEach((l) => l.detach());

			return {
				success: briefingOverflowOk && rollupOverflowOk && tierCheckOk,
				briefingOverflowOk,
				rollupOverflowOk,
				tierCheckOk,
			};
		})()`);

		reporter.record(
			`Mobile Daily Note (${mode}): Mount, Zero Overflow & Tier Gate`,
			Boolean(mobRes?.success),
			JSON.stringify(mobRes),
			Date.now() - tMob,
		);
	} catch (err) {
		reporter.record(
			`Mobile Daily Note (${mode}): Mount, Zero Overflow & Tier Gate`,
			false,
			err.message,
			Date.now() - tMob,
		);
	} finally {
		await cleanupDailyArtifacts(client).catch(() => {});
	}
}
