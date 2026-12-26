/**
 * 모바일(390x844) 환경 Deep Research 검증 모듈입니다.
 */

import { cleanupResearchArtifacts, withResearchMockEnvironment } from './research-env.mjs';

/**
 * 모바일(390x844) 환경에서 DeepResearchView 마운트, 가로 오버플로 0, 티어별 잠금/경고 및 컴팩트 탭 전환 검증.
 */
export async function runMobileResearchChecks(client, _input, reporter, mockServer, mode) {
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
			const startOverflowOk = panel.clientWidth > 0 && panel.scrollWidth <= panel.clientWidth + 4;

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

		let compactTabsRes = { skipped: true, success: false, reason: 'mockServer is required for compact tabs check' };
		if (mockServer) {
			compactTabsRes = await withResearchMockEnvironment(client, mockServer, async () => {
				return client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					const mgr = await lumina.ensureDeepResearchManager();
					const ctrl = mgr.getController();
					ctrl.resetSession();
					await mgr.openStudio('E2E_MOBILE_TABS');
					const mDead = Date.now() + 4000;
					while (Date.now() < mDead) {
						if (document.querySelector('.lumina-research-panel.is-mobile .lumina-research-topic-input')) break;
						await new Promise((r) => setTimeout(r, 80));
					}
					const panel = document.querySelector('.lumina-research-panel.is-mobile');
					if (!panel) return { success: false, reason: 'Mobile panel did not mount for compact tabs' };

					ctrl.setScope('web');
					ctrl.setDepth('quick');
					await new Promise((r) => setTimeout(r, 80));
					panel.querySelector('.lumina-start-cta')?.click();

					const pDead = Date.now() + 8000;
					while (Date.now() < pDead) {
						if (panel.querySelector('.lumina-plan-pane')) break;
						await new Promise((r) => setTimeout(r, 100));
					}
					panel.querySelector('.lumina-plan-cta-group button.mod-cta')?.click();

					const rDead = Date.now() + 14000;
					while (Date.now() < rDead) {
						if (panel.querySelector('.lumina-mobile-tabs') && panel.querySelector('.lumina-report-pane')) break;
						await new Promise((r) => setTimeout(r, 120));
					}

					const tabBtns = Array.from(panel.querySelectorAll('.lumina-mobile-tabs button'));
					const hasAll3Tabs = tabBtns.length === 3;
					const reportOverflowOk = panel.clientWidth > 0 && panel.scrollWidth <= panel.clientWidth + 4;

					tabBtns[1]?.click(); // sources
					await new Promise((r) => setTimeout(r, 120));
					const sourcesMounted = Boolean(panel.querySelector('.lumina-evidence-pane'));
					const sourcesOverflowOk = panel.clientWidth > 0 && panel.scrollWidth <= panel.clientWidth + 4;

					tabBtns[2]?.click(); // save
					await new Promise((r) => setTimeout(r, 120));
					const saveMounted = Boolean(panel.querySelector('.lumina-save-bar'));
					const saveOverflowOk = panel.clientWidth > 0 && panel.scrollWidth <= panel.clientWidth + 4;

					tabBtns[0]?.click(); // report
					await new Promise((r) => setTimeout(r, 100));
					const reportBackMounted = Boolean(panel.querySelector('.lumina-report-pane'));

					ctrl.resetSession();
					app.workspace.getLeavesOfType('lumina-deep-research').forEach((l) => l.detach());

					return {
						success:
							hasAll3Tabs &&
							reportOverflowOk &&
							sourcesMounted &&
							sourcesOverflowOk &&
							saveMounted &&
							saveOverflowOk &&
							reportBackMounted,
						hasAll3Tabs,
						reportOverflowOk,
						sourcesMounted,
						sourcesOverflowOk,
						saveMounted,
						saveOverflowOk,
						reportBackMounted,
					};
				})()`);
			});
		}

		reporter.record(
			`Mobile Deep Research (${mode}): Mount, Zero Overflow, Tier Gate & Compact Tabs`,
			Boolean(mobRes?.success) && Boolean(compactTabsRes?.success),
			JSON.stringify({ mobRes, compactTabsRes }),
			Date.now() - tMob,
		);
	} catch (err) {
		reporter.record(
			`Mobile Deep Research (${mode}): Mount, Zero Overflow, Tier Gate & Compact Tabs`,
			false,
			err.message,
			Date.now() - tMob,
		);
	} finally {
		await cleanupResearchArtifacts(client).catch(() => {});
	}
}
