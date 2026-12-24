/**
 * 모바일(390x844) 환경 Deep Research 검증 모듈입니다.
 */

import { cleanupResearchArtifacts } from './research-env.mjs';

/**
 * 모바일(390x844) 환경에서 DeepResearchView 마운트, 가로 오버플로 0 및 티어별 잠금/경고 검증.
 */
export async function runMobileResearchChecks(client, _input, reporter, _mockServer, mode) {
	const tMob = Date.now();
	try {
		const mobRes = await client.evaluate(`(async () => {
			const lumina = app.plugins.plugins['lumina'];
			app.workspace.getLeavesOfType('lumina-deep-research').forEach((l) => l.detach());
			app.commands.executeCommandById('lumina:open-deep-research');

			const dead = Date.now() + 4000;
			while (Date.now() < dead) {
				if (document.querySelector('.lumina-research-panel.is-mobile')) break;
				await new Promise((r) => setTimeout(r, 100));
			}
			const panel = document.querySelector('.lumina-research-panel.is-mobile');
			if (!panel) return { success: false, reason: 'Mobile DeepResearchPanel did not mount' };

			await new Promise((r) => setTimeout(r, 150));
			const startOverflowOk = panel.scrollWidth <= panel.clientWidth + 4;

			const depthBtns = Array.from(panel.querySelectorAll('.lumina-option-group')[1]?.querySelectorAll('button') || []);
			const deepBtn = depthBtns[2];
			const isFreemium = ${JSON.stringify(mode === 'freemium')};
			let tierCheckOk = false;

			document.querySelectorAll('.lumina-pro-upgrade-modal__close-btn').forEach((b) => b.click());
			document.querySelectorAll('.notice').forEach((n) => n.remove());

			if (isFreemium) {
				const hasLockLabel = Boolean(deepBtn?.textContent?.includes('🔒'));
				deepBtn?.click();
				await new Promise((r) => setTimeout(r, 150));
				const stayedQuick = Boolean(depthBtns[0]?.classList.contains('is-active'));
				const lockShown = Boolean(
					document.querySelector('.lumina-pro-upgrade-modal') ||
					document.querySelector('.notice .lumina-pro-notice-link'),
				);
				tierCheckOk = hasLockLabel && stayedQuick && lockShown;
			} else {
				deepBtn?.click();
				await new Promise((r) => setTimeout(r, 150));
				const warnShown = Boolean(panel.querySelector('.lumina-research-warn'));
				tierCheckOk = warnShown;
				depthBtns[0]?.click();
			}

			document.querySelectorAll('.lumina-pro-upgrade-modal__close-btn').forEach((b) => b.click());
			document.querySelectorAll('.notice').forEach((n) => n.remove());

			const ctrl = lumina.deepResearchManager?.getController?.();
			ctrl?.resetSession?.();
			app.workspace.getLeavesOfType('lumina-deep-research').forEach((l) => l.detach());

			return {
				success: startOverflowOk && tierCheckOk,
				startOverflowOk,
				tierCheckOk,
				isFreemium,
			};
		})()`);

		reporter.record(
			`Mobile Deep Research (${mode}): Mount, Zero Overflow & Tier Gate`,
			Boolean(mobRes?.success),
			JSON.stringify(mobRes),
			Date.now() - tMob,
		);
	} catch (err) {
		reporter.record(
			`Mobile Deep Research (${mode}): Mount, Zero Overflow & Tier Gate`,
			false,
			err.message,
			Date.now() - tMob,
		);
	} finally {
		await cleanupResearchArtifacts(client).catch(() => {});
	}
}
