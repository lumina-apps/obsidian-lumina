/**
 * Vault Health 및 고아 노트(Orphan Notes) 확장 E2E 검증 헬퍼 모듈.
 * - `scripts/e2e/pro-suites.mjs`의 비대화를 방지하기 위해 세부 검증 함수를 분리합니다.
 * - Freemium(잠금 + 무료 단건 흐름 + 필터/제외 규칙)과 Pro(중복/깨진링크/태그/인박스/가드너/고아/교차뷰) 전체를 커버합니다.
 */

/**
 * 지정 조건이 참이 될 때까지 폴링 대기하는 브라우저 평가용 헬퍼 스니펫을 반환합니다.
 * `client.evaluate(...)` 문자열 내부에 삽입해 사용합니다.
 */
const WAIT_FOR_HELPER_JS = `
const waitFor = async (fn, timeoutMs = 4000, intervalMs = 80) => {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const val = await fn();
		if (val) return val;
		await new Promise((r) => setTimeout(r, intervalMs));
	}
	return null;
};
const waitForRescanIdle = async (health, timeoutMs = 8000) => {
	await new Promise((r) => setTimeout(r, 80));
	return waitFor(() => {
		const btn = health?.querySelector('.lumina-health-rescan-btn');
		return !btn || !btn.disabled;
	}, timeoutMs, 100);
};
const waitForHealthReportReady = async (health, timeoutMs = 10000) => {
	return waitFor(() => {
		const btn = health?.querySelector('.lumina-health-rescan-btn');
		const scoreTxt = health?.querySelector('.lumina-health-score-ring__num')?.textContent?.trim();
		return (!btn || !btn.disabled) && scoreTxt && scoreTxt !== '–' && !Number.isNaN(Number(scoreTxt));
	}, timeoutMs, 100);
};
const rollbackTopHistoryCard = async (health) => {
	health?.querySelector('[data-tab="history"]')?.click();
	const card = await waitFor(() => health?.querySelector('.lumina-batch-history-card'), 3000, 80);
	if (!card) return false;
	card.querySelector('button.lumina-batch-btn')?.click();
	const confirmBtn = await waitFor(
		() => card.querySelector('.lumina-batch-confirm-inline button.mod-warning'),
		2000,
		60,
	);
	if (!confirmBtn) return false;
	confirmBtn.click();
	return true;
};
const setInputValue = (el, val) => {
	if (!el) return;
	const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
	setter.call(el, String(val));
	el.dispatchEvent(new Event('input', { bubbles: true }));
	el.dispatchEvent(new Event('change', { bubbles: true }));
};
const setSelectValue = (el, val) => {
	if (!el) return;
	const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
	setter.call(el, String(val));
	el.dispatchEvent(new Event('change', { bubbles: true }));
};
`;

/**
 * Freemium 환경의 고아 노트 탭 검증:
 * - 일괄 4버튼 잠금 및 추천 카드 AI 문맥 링크 잠금
 * - 무료 단건 링크 삽입(from-orphan / to-orphan), 단건 아카이브/휴지통, 무시 토글
 * - 감지 모드(no-backlinks), 빈 노트 필터(emptyOnly), 제외 폴더/태그 규칙 CRUD
 */
export async function runOrphanNotesFreeCheck(client, reporter) {
	const tStart = Date.now();
	try {
		const res = await client.evaluate(`(async () => {
			${WAIT_FOR_HELPER_JS}
			const lumina = app.plugins.plugins['lumina'];
			const origOrphanPrefs = lumina?.settings?.orphanNotes
				? JSON.parse(JSON.stringify(lumina.settings.orphanNotes))
				: null;
			const base = '__lumina_e2e_freemium_orphan__';
			const archiveDir = '__lumina_e2e_freemium_orphan_archive__';
			const excludedDir = '__lumina_e2e_orphan_excluded__';

			const dismissLocks = () => {
				document.querySelector('.lumina-pro-upgrade-modal__close-btn')?.click();
				document.querySelectorAll('.notice').forEach((n) => n.remove());
			};
			const hasLockFeedback = () =>
				Boolean(document.querySelector('.lumina-pro-upgrade-modal')) ||
				Boolean(document.querySelector('.notice .lumina-pro-notice-link'));

			const ensureMetadataReady = async (paths) => {
				await waitFor(() => {
					return paths.every((p) => {
						const f = app.vault.getAbstractFileByPath(p);
						return Boolean(f && app.metadataCache.getFileCache(f));
					});
				}, 5000, 100);
			};

			const clickOrphanItem = async (tab, name) => {
				const btn = await waitFor(() => {
					return Array.from(tab.querySelectorAll('.lumina-orphan-item__body')).find((b) =>
						(b.querySelector('.lumina-orphan-item__title')?.textContent || '').trim() === name,
					);
				}, 4000, 80);
				if (!btn) return false;
				btn.click();
				return true;
			};

			try {
				for (const p of [base, archiveDir, excludedDir]) {
					const ex = app.vault.getAbstractFileByPath(p);
					if (ex) await app.vault.delete(ex, true);
				}
				await app.vault.createFolder(base);
				await app.vault.createFolder(archiveDir);
				await app.vault.createFolder(excludedDir);

				// 허브 노트 2개 + 각종 무료/필터 테스트용 고아 노트 픽스처
				await app.vault.create(base + '/FreeHubAnchor.md', '# Free Hub Anchor\\nLinks to [[FreeHubTarget]] and covers FreeQuantumToken architecture.');
				await app.vault.create(base + '/FreeHubTarget.md', '# Free Hub Target\\nLinked from FreeHubAnchor and covers FreeQuantumToken.');
				await app.vault.create(base + '/FreeOrphanFrom.md', 'FreeOrphanFrom relates to FreeHubAnchor and FreeQuantumToken.');
				await app.vault.create(base + '/FreeOrphanTo.md', 'FreeOrphanTo relates to FreeHubAnchor and FreeQuantumToken.');
				await app.vault.create(base + '/FreeOrphanArchive.md', 'FreeOrphanArchive isolated note for single archive.');
				await app.vault.create(base + '/FreeOrphanTrash.md', 'FreeOrphanTrash isolated note for single trash.');
				await app.vault.create(base + '/FreeOrphanIgnore.md', 'FreeOrphanIgnore isolated note for ignore toggle.');
				await app.vault.create(base + '/FreeOrphanEmpty.md', '');
				await app.vault.create(base + '/FreeOrphanOutbound.md', 'Outbound only link to [[FreeHubTarget]].');
				await app.vault.create(base + '/FreeOrphanTagged.md', '---\\ntags:\\n  - e2e_exclude_tag\\n---\\nTagged note #e2e_exclude_tag');
				await app.vault.create(excludedDir + '/ExcludedNote.md', 'Note inside excluded folder for rule CRUD test.');

				await ensureMetadataReady([
					base + '/FreeHubAnchor.md',
					base + '/FreeOrphanOutbound.md',
					base + '/FreeOrphanTagged.md',
					excludedDir + '/ExcludedNote.md',
				]);

				// 초기 설정을 깨끗한 기본값으로 맞춘 뒤 Orphan 탭 오픈
				lumina.settings.orphanNotes = {
					...(lumina.settings.orphanNotes || {}),
					mode: 'isolated',
					gracePeriodDays: 0,
					ignoredPaths: [],
					ignoredFolders: [],
					ignoredTags: [],
				};
				await lumina.saveSettings();

				app.workspace.getLeavesOfType('lumina-vault-health').forEach((l) => l.detach());
				app.commands.executeCommandById('lumina:open-orphan-notes');
				const orphanTab = await waitFor(
					() => document.querySelector('div.lumina-vault-health .lumina-orphan-tab'),
					4000,
					100,
				);
				if (!orphanTab) return { success: false, reason: 'Orphan tab did not mount' };

				// 유예 기간 0일 + 폴더 필터 적용
				const graceIn = orphanTab.querySelector('.lumina-orphan-num-input');
				if (graceIn) {
					setInputValue(graceIn, '0');
				}
				const folderFilterIn = orphanTab.querySelector('.lumina-orphan-folder-wrap .lumina-folder-select__input');
				setInputValue(folderFilterIn, base);
				await waitFor(() => {
					const txt = orphanTab.querySelector('.lumina-orphan-list-scroll')?.textContent || '';
					return txt.includes('FreeOrphanFrom') && txt.includes('FreeOrphanEmpty');
				}, 4000, 100);

				// 1. 일괄 4버튼 잠금 확인 및 클릭 피드백 검증
				const bulkLockedCount = orphanTab.querySelectorAll('.lumina-orphan-bulk-actions button.is-locked').length;
				const firstCb = orphanTab.querySelector('.lumina-orphan-item input[aria-label="FreeOrphanFrom"]');
				if (firstCb && !firstCb.checked) firstCb.click();
				await new Promise((r) => setTimeout(r, 100));
				dismissLocks();
				orphanTab.querySelector('.lumina-orphan-bulk-actions button.is-locked')?.click();
				await new Promise((r) => setTimeout(r, 150));
				const bulkLockFeedback = hasLockFeedback();
				dismissLocks();
				if (firstCb && firstCb.checked) firstCb.click();

				// 2. 추천 카드 AI 문맥 링크 잠금 확인 + 무료 단건 링크 삽입 (from-orphan)
				const selectedFrom = await clickOrphanItem(orphanTab, 'FreeOrphanFrom');
				const recCardReady = await waitFor(() => orphanTab.querySelector('.lumina-orphan-rec-card'), 4000, 80);
				const aiLockBtn = orphanTab.querySelector('.lumina-orphan-rec-card__action-btns button.is-locked');
				const aiHasLock = Boolean(aiLockBtn && (aiLockBtn.textContent || '').includes('🔒'));
				dismissLocks();
				aiLockBtn?.click();
				await new Promise((r) => setTimeout(r, 150));
				const aiLockFeedback = hasLockFeedback();
				dismissLocks();

				// 기본 방향(from-orphan) 단건 삽입
				orphanTab.querySelector('.lumina-orphan-rec-card__action-btns button.mod-cta')?.click();
				const fromInsertedOk = Boolean(await waitFor(async () => {
					const f = app.vault.getAbstractFileByPath(base + '/FreeOrphanFrom.md');
					const txt = f ? await app.vault.read(f) : '';
					return txt.includes('[[');
				}, 4000, 100));

				// 3. 무료 단건 링크 삽입 (to-orphan)
				const clickedTo = await clickOrphanItem(orphanTab, 'FreeOrphanTo');
				const waitToOk = clickedTo && Boolean(await waitFor(() => {
					const title = (orphanTab.querySelector('.lumina-orphan-inspector__title')?.textContent || '').trim();
					const btn = orphanTab.querySelector('.lumina-orphan-rec-card__action-btns button.mod-cta');
					return title === 'FreeOrphanTo' && Boolean(btn) && !btn.disabled;
				}, 4000, 80));
				const dirBtns = orphanTab.querySelectorAll('.lumina-orphan-section__header .lumina-orphan-segmented button');
				dirBtns[1]?.click(); // to-orphan
				const toBadgeOk = waitToOk && Boolean(await waitFor(
					() => orphanTab.querySelector('.lumina-orphan-rec-card__target.is-target-rec'),
					2000,
					80,
				));
				// 테스트 픽스처 폴더(base) 외부 볼트 노트를 오염시키지 않도록 FreeHubAnchor 카드만 선택
				const toRecCard = toBadgeOk
					? Array.from(orphanTab.querySelectorAll('.lumina-orphan-rec-card')).find((card) =>
						(card.querySelector('.lumina-orphan-rec-card__link')?.textContent || '').trim() === '[[FreeHubAnchor]]',
					) || null
					: null;
				const recLinkLabel = (toRecCard?.querySelector('.lumina-orphan-rec-card__link')?.textContent || '')
					.replace(/\\[\\[|\\]\\]/g, '')
					.trim();
				toRecCard?.querySelector('.lumina-orphan-rec-card__action-btns button.mod-cta')?.click();
				const toInsertedOk = Boolean(toRecCard) && Boolean(await waitFor(async () => {
					if (!recLinkLabel) return false;
					const targetPath = base + '/' + recLinkLabel + '.md';
					const tf = app.vault.getAbstractFileByPath(targetPath);
					const txt = tf ? await app.vault.read(tf) : '';
					return txt.includes('[[FreeOrphanTo]]');
				}, 4000, 100));
				dirBtns[0]?.click(); // from-orphan 복귀

				// 4. 무료 단건 아카이브
				await clickOrphanItem(orphanTab, 'FreeOrphanArchive');
				await waitFor(() => {
					const title = (orphanTab.querySelector('.lumina-orphan-inspector__title')?.textContent || '').trim();
					const btn = orphanTab.querySelector('.lumina-orphan-single-actions .lumina-orphan-archive-group > button.lumina-orphan-btn');
					return title === 'FreeOrphanArchive' && Boolean(btn) && !btn.disabled;
				}, 4000, 80);
				const archIn = orphanTab.querySelector('.lumina-orphan-single-actions .lumina-orphan-archive-group input');
				setInputValue(archIn, archiveDir);
				await new Promise((r) => setTimeout(r, 100));
				orphanTab.querySelector('.lumina-orphan-single-actions .lumina-orphan-archive-group > button.lumina-orphan-btn')?.click();
				const singleArchiveOk = Boolean(await waitFor(
					() => Boolean(app.vault.getAbstractFileByPath(archiveDir + '/FreeOrphanArchive.md')),
					4000,
					100,
				));

				// 5. 무료 단건 휴지통
				await clickOrphanItem(orphanTab, 'FreeOrphanTrash');
				await waitFor(() => {
					const title = (orphanTab.querySelector('.lumina-orphan-inspector__title')?.textContent || '').trim();
					const btn = orphanTab.querySelector('.lumina-orphan-single-actions button.is-danger');
					return title === 'FreeOrphanTrash' && Boolean(btn) && !btn.disabled;
				}, 4000, 80);
				orphanTab.querySelector('.lumina-orphan-single-actions button.is-danger')?.click();
				const singleTrashOk = Boolean(await waitFor(
					() => !app.vault.getAbstractFileByPath(base + '/FreeOrphanTrash.md'),
					4000,
					100,
				));

				// 6. 무시 토글 (무시 → 배지 증가 & 목록 제거 → 무시됨 보기 → 복원)
				await clickOrphanItem(orphanTab, 'FreeOrphanIgnore');
				const singleBtns = orphanTab.querySelectorAll('.lumina-orphan-single-actions > button');
				// singleBtns[0] = 휴지통(is-danger), singleBtns[1] = 무시 토글
				const ignoreBtn = singleBtns[1];
				ignoreBtn?.click();
				const ignoredRemovedOk = Boolean(await waitFor(() => {
					const listTxt = orphanTab.querySelector('.lumina-orphan-list-scroll')?.textContent || '';
					const pillNum = Number(orphanTab.querySelector('.lumina-orphan-ignored-toggle .lumina-orphan-pill')?.textContent?.trim() || '0');
					return !listTxt.includes('FreeOrphanIgnore') && pillNum >= 1;
				}, 4000, 100));

				const showIgnoredCb = orphanTab.querySelector('.lumina-orphan-ignored-toggle input[type="checkbox"]');
				showIgnoredCb?.click();
				const ignoredShownOk = Boolean(await waitFor(() => {
					return (orphanTab.querySelector('.lumina-orphan-list-scroll')?.textContent || '').includes('FreeOrphanIgnore');
				}, 4000, 100));
				await clickOrphanItem(orphanTab, 'FreeOrphanIgnore');
				orphanTab.querySelectorAll('.lumina-orphan-single-actions > button')[1]?.click();
				await waitFor(() => {
					const pillNum = Number(orphanTab.querySelector('.lumina-orphan-ignored-toggle .lumina-orphan-pill')?.textContent?.trim() || '0');
					return pillNum === 0;
				}, 3000, 100);
				if (showIgnoredCb?.checked) showIgnoredCb.click();

				// 7. 감지 모드 (no-backlinks) & 빈 노트 필터 (emptyOnly)
				const outboundHiddenInIsolated = !(orphanTab.querySelector('.lumina-orphan-list-scroll')?.textContent || '').includes('FreeOrphanOutbound');
				const modeBtns = orphanTab.querySelectorAll('.lumina-orphan-toolbar .lumina-orphan-segmented button');
				modeBtns[1]?.click(); // no-backlinks
				const outboundShownInNoBacklinks = Boolean(await waitFor(() => {
					return (orphanTab.querySelector('.lumina-orphan-list-scroll')?.textContent || '').includes('FreeOrphanOutbound');
				}, 4000, 100));
				modeBtns[0]?.click(); // isolated 원복
				await waitFor(() => {
					return !(orphanTab.querySelector('.lumina-orphan-list-scroll')?.textContent || '').includes('FreeOrphanOutbound');
				}, 3000, 100);

				// 툴바 첫 번째 행 체크박스: [0]=canvas, [1]=emptyOnly, [2]=showIgnored
				const toolbarCbs = orphanTab.querySelectorAll('.lumina-orphan-toolbar__row input[type="checkbox"]');
				const emptyCb = toolbarCbs[1];
				emptyCb?.click();
				const emptyFilterOk = Boolean(await waitFor(() => {
					const titles = Array.from(orphanTab.querySelectorAll('.lumina-orphan-item__title')).map((el) => (el.textContent || '').trim());
					return titles.length === 1 && titles[0] === 'FreeOrphanEmpty';
				}, 4000, 100));
				if (emptyCb?.checked) emptyCb.click();

				// 8. 제외 폴더 / 태그 규칙 CRUD
				setInputValue(folderFilterIn, '');
				await waitFor(() => {
					const txt = orphanTab.querySelector('.lumina-orphan-list-scroll')?.textContent || '';
					return txt.includes('ExcludedNote') && txt.includes('FreeOrphanTagged');
				}, 4000, 100);

				orphanTab.querySelector('.lumina-orphan-exclude-toggle')?.click();
				await waitFor(() => orphanTab.querySelector('.lumina-orphan-exclude-panel'), 2000, 80);

				const excludeGroups = orphanTab.querySelectorAll('.lumina-orphan-exclude-group');
				// 제외 폴더 추가
				const exFolderIn = excludeGroups[0]?.querySelector('.lumina-folder-select__input');
				setInputValue(exFolderIn, excludedDir);
				await new Promise((r) => setTimeout(r, 80));
				excludeGroups[0]?.querySelector('.lumina-orphan-exclude-add-btn')?.click();
				const exFolderAddedOk = Boolean(await waitFor(() => {
					const chip = orphanTab.querySelector('[data-exclude-folder="' + excludedDir + '"]');
					const listTxt = orphanTab.querySelector('.lumina-orphan-list-scroll')?.textContent || '';
					return Boolean(chip) && !listTxt.includes('ExcludedNote');
				}, 4000, 100));
				// 제외 폴더 제거
				orphanTab.querySelector('[data-exclude-folder="' + excludedDir + '"] .lumina-orphan-chip__remove')?.click();
				const exFolderRemovedOk = Boolean(await waitFor(() => {
					const chip = orphanTab.querySelector('[data-exclude-folder="' + excludedDir + '"]');
					const listTxt = orphanTab.querySelector('.lumina-orphan-list-scroll')?.textContent || '';
					return !chip && listTxt.includes('ExcludedNote');
				}, 4000, 100));

				// 제외 태그 추가
				const exTagIn = excludeGroups[1]?.querySelector('input');
				setInputValue(exTagIn, 'e2e_exclude_tag');
				await new Promise((r) => setTimeout(r, 80));
				excludeGroups[1]?.querySelector('.lumina-orphan-exclude-add-btn')?.click();
				const exTagAddedOk = Boolean(await waitFor(() => {
					const chip = orphanTab.querySelector('[data-exclude-tag="e2e_exclude_tag"]');
					const listTxt = orphanTab.querySelector('.lumina-orphan-list-scroll')?.textContent || '';
					return Boolean(chip) && !listTxt.includes('FreeOrphanTagged');
				}, 4000, 100));
				// 제외 태그 제거
				orphanTab.querySelector('[data-exclude-tag="e2e_exclude_tag"] .lumina-orphan-chip__remove')?.click();
				const exTagRemovedOk = Boolean(await waitFor(() => {
					const chip = orphanTab.querySelector('[data-exclude-tag="e2e_exclude_tag"]');
					const listTxt = orphanTab.querySelector('.lumina-orphan-list-scroll')?.textContent || '';
					return !chip && listTxt.includes('FreeOrphanTagged');
				}, 4000, 100));

				const success =
					bulkLockedCount === 4 &&
					bulkLockFeedback &&
					selectedFrom &&
					Boolean(recCardReady) &&
					aiHasLock &&
					aiLockFeedback &&
					fromInsertedOk &&
					toBadgeOk &&
					toInsertedOk &&
					singleArchiveOk &&
					singleTrashOk &&
					ignoredRemovedOk &&
					ignoredShownOk &&
					outboundHiddenInIsolated &&
					outboundShownInNoBacklinks &&
					emptyFilterOk &&
					exFolderAddedOk &&
					exFolderRemovedOk &&
					exTagAddedOk &&
					exTagRemovedOk;

				return {
					success,
					bulkLockedCount,
					bulkLockFeedback,
					aiHasLock,
					aiLockFeedback,
					fromInsertedOk,
					toBadgeOk,
					toInsertedOk,
					singleArchiveOk,
					singleTrashOk,
					ignoredRemovedOk,
					ignoredShownOk,
					outboundHiddenInIsolated,
					outboundShownInNoBacklinks,
					emptyFilterOk,
					exFolderAddedOk,
					exFolderRemovedOk,
					exTagAddedOk,
					exTagRemovedOk,
				};
			} finally {
				dismissLocks();
				app.workspace.getLeavesOfType('lumina-vault-health').forEach((l) => l.detach());
				for (const p of [base, archiveDir, excludedDir]) {
					const f = app.vault.getAbstractFileByPath(p);
					if (f) await app.vault.delete(f, true).catch(() => {});
				}
				if (lumina) {
					if (origOrphanPrefs === null) delete lumina.settings.orphanNotes;
					else lumina.settings.orphanNotes = origOrphanPrefs;
					await lumina.saveSettings();
				}
			}
		})()`, 60000);

		reporter.record(
			'Freemium Orphan Notes: Locks, Single Actions, Direction, Filters & Exclude Rules CRUD',
			Boolean(res.success),
			res.reason || `BulkLocks=${res.bulkLockedCount}/${res.bulkLockFeedback}, AiLock=${res.aiHasLock}/${res.aiLockFeedback}, From=${res.fromInsertedOk}, To=${res.toBadgeOk}/${res.toInsertedOk}, Arch=${res.singleArchiveOk}, Trash=${res.singleTrashOk}, Ignore=${res.ignoredRemovedOk}/${res.ignoredShownOk}, Mode=${res.outboundHiddenInIsolated}/${res.outboundShownInNoBacklinks}, Empty=${res.emptyFilterOk}, ExFolder=${res.exFolderAddedOk}/${res.exFolderRemovedOk}, ExTag=${res.exTagAddedOk}/${res.exTagRemovedOk}`,
			Date.now() - tStart,
		);
	} catch (err) {
		reporter.record(
			'Freemium Orphan Notes: Locks, Single Actions, Direction, Filters & Exclude Rules CRUD',
			false,
			err.message,
			Date.now() - tStart,
		);
	}
}

/**
 * Pro 환경의 RAG 비활성(!ragAvailable) 상태 UI 검증:
 * - 임베딩 벡터를 임시로 비우고 재스캔 시 Overview의 중복 배지가 'RAG'이고 Duplicates 탭이 비활성 안내를 표시하는지 확인
 * - 검증 종료 후 원래 벡터를 복원하고 재스캔해 중복 쌍이 다시 탐지되는지 보장
 */
export async function runHealthRagDisabledCheck(client, reporter) {
	const tStart = Date.now();
	try {
		const res = await client.evaluate(`(async () => {
			${WAIT_FOR_HELPER_JS}
			const lumina = app.plugins.plugins['lumina'];
			const health = document.querySelector('div.lumina-vault-health');
			if (!health || !lumina?.indexer) {
				return { success: false, reason: 'Health view or indexer missing' };
			}
			const origDesc = Object.getOwnPropertyDescriptor(lumina.indexer, 'indexedChildChunks');
			const origCentroidsDesc = Object.getOwnPropertyDescriptor(lumina.indexer, 'documentCentroids');
			try {
				Object.defineProperty(lumina.indexer, 'indexedChildChunks', {
					value: [],
					configurable: true,
					writable: true,
				});
				Object.defineProperty(lumina.indexer, 'documentCentroids', {
					value: new Map(),
					configurable: true,
					writable: true,
				});
				health.querySelector('[data-tab="overview"]')?.click();
				await waitFor(() => health.querySelector('.lumina-health-overview'), 3000, 80);
				health.querySelector('.lumina-health-rescan-btn')?.click();
				await waitFor(() => {
					const btn = health.querySelector('.lumina-health-rescan-btn');
					const pill = health.querySelector('[data-category="duplicates"] .lumina-health-pill')?.textContent?.trim();
					return btn && !btn.disabled && pill === 'RAG';
				}, 8000, 100);
				const overviewRagPill = health.querySelector('[data-category="duplicates"] .lumina-health-pill')?.textContent?.trim() || '';

				health.querySelector('[data-tab="duplicates"]')?.click();
				const dupEmptyShown = Boolean(await waitFor(
					() => health.querySelector('.lumina-health-empty'),
					2500,
					80,
				));
				const noDupCards = health.querySelectorAll('.lumina-health-item').length === 0;
				return {
					success: overviewRagPill === 'RAG' && dupEmptyShown && noDupCards,
					overviewRagPill,
					dupEmptyShown,
					noDupCards,
				};
			} finally {
				if (origDesc) {
					Object.defineProperty(lumina.indexer, 'indexedChildChunks', origDesc);
				} else {
					delete lumina.indexer.indexedChildChunks;
				}
				if (origCentroidsDesc) {
					Object.defineProperty(lumina.indexer, 'documentCentroids', origCentroidsDesc);
				} else {
					delete lumina.indexer.documentCentroids;
				}
				health.querySelector('[data-tab="overview"]')?.click();
				await waitFor(() => health.querySelector('.lumina-health-overview'), 3000, 80);
				health.querySelector('.lumina-health-rescan-btn')?.click();
				await waitFor(() => {
					const btn = health.querySelector('.lumina-health-rescan-btn');
					const pill = health.querySelector('[data-category="duplicates"] .lumina-health-pill')?.textContent?.trim();
					return btn && !btn.disabled && pill && pill !== 'RAG' && pill !== '–';
				}, 9000, 100);
			}
		})()`, 30000);

		reporter.record(
			'Vault Health Overview & Duplicates: RAG Disabled State UI & Recovery',
			Boolean(res.success),
			res.reason || `Pill=${res.overviewRagPill}, EmptyShown=${res.dupEmptyShown}, NoDupCards=${res.noDupCards}`,
			Date.now() - tStart,
		);
	} catch (err) {
		reporter.record(
			'Vault Health Overview & Duplicates: RAG Disabled State UI & Recovery',
			false,
			err.message,
			Date.now() - tStart,
		);
	}
}

/**
 * Pro 환경의 깨진 링크 확장 검증:
 * - 정렬 4종, 고신뢰(85%+) 일괄 선택 버튼
 * - RAG 매칭 중 AbortController 취소 -> 정상 매칭(배지 확인) -> RAG 초기화
 * - HealthPreviewStaleError 외부 변경 충돌 보호 및 최신 Diff 재렌더링
 * - Pro 일괄 적용 -> 히스토리 탭 롤백
 */
export async function runHealthBrokenLinksExtendedCheck(client, reporter) {
	const tStart = Date.now();
	try {
		const res = await client.evaluate(`(async () => {
			${WAIT_FOR_HELPER_JS}
			const lumina = app.plugins.plugins['lumina'];
			const health = document.querySelector('div.lumina-vault-health');
			if (!health) return { success: false, reason: 'Health view missing' };

			const base = '__lumina_e2e_health__';
			const origOramaDesc = lumina?.indexer
				? Object.getOwnPropertyDescriptor(lumina.indexer, 'oramaDb')
				: undefined;
			const origEmbedDesc = lumina?.indexer
				? Object.getOwnPropertyDescriptor(lumina.indexer, 'embed')
				: undefined;

			const installRagStub = (delayMs) => {
				if (!lumina?.indexer) return;
				const stubOrama = {
					searchFulltext: async () => [],
					search: async () => {
						return [{
							activeDocument: { path: base + '/E2E_Rag_Semantic_Dest.md' },
							score: 0.92,
						}];
					},
				};
				Object.defineProperty(lumina.indexer, 'oramaDb', {
					value: stubOrama,
					configurable: true,
					writable: true,
				});
				Object.defineProperty(lumina.indexer, 'embed', {
					value: async (queries, signal) => {
						await new Promise((resolve, reject) => {
							const timer = setTimeout(resolve, delayMs);
							if (signal) {
								if (signal.aborted) {
									clearTimeout(timer);
									reject(new DOMException('Aborted', 'AbortError'));
									return;
								}
								signal.addEventListener('abort', () => {
									clearTimeout(timer);
									reject(new DOMException('Aborted', 'AbortError'));
								}, { once: true });
							}
						});
						return queries.map(() => [0.5, 0.5, 0, 0]);
					},
					configurable: true,
					writable: true,
				});
			};

			try {
				await waitForRescanIdle(health);
				health.querySelector('[data-tab="broken-links"]')?.click();
				await waitFor(() => (health.textContent || '').includes('E2E_Ghost_Target'), 4000, 80);

				const hasBrokenTarget = (health.textContent || '').includes('E2E_Ghost_Target');
				const hasSingleRowBeforeBulk = Boolean(health.querySelector('.lumina-health-single-fix-row'));

				// 1. 정렬 4종 확인
				const getTargetOrder = () =>
					Array.from(health.querySelectorAll('.lumina-health-broken-target')).map((el) =>
						(el.textContent || '').trim(),
					);
				const sortSel = health.querySelector('.lumina-health-sort-select');
				let sortNameAscOk = false;
				let sortNoCandFirstOk = false;
				let sortScoreDescOk = false;
				let sortRefsDescOk = false;
				if (sortSel) {
					setSelectValue(sortSel, 'name-asc');
					await new Promise((r) => setTimeout(r, 80));
					const nameOrder = getTargetOrder();
					const idxGhost = nameOrder.findIndex((t) => t.includes('E2E_Ghost_Target'));
					const idxRag = nameOrder.findIndex((t) => t.includes('E2E_Rag_Only_Link'));
					const idxStale = nameOrder.findIndex((t) => t.includes('E2E_Stale_Broken'));
					sortNameAscOk = idxGhost !== -1 && idxRag !== -1 && idxStale !== -1 && idxGhost < idxRag && idxRag < idxStale;

					setSelectValue(sortSel, 'no-candidates-first');
					await new Promise((r) => setTimeout(r, 80));
					const noCandOrder = getTargetOrder();
					const noCandRagIdx = noCandOrder.findIndex((t) => t.includes('E2E_Rag_Only_Link'));
					const noCandGhostIdx = noCandOrder.findIndex((t) => t.includes('E2E_Ghost_Target'));
					const noCandStaleIdx = noCandOrder.findIndex((t) => t.includes('E2E_Stale_Broken'));
					sortNoCandFirstOk =
						noCandRagIdx !== -1 &&
						noCandGhostIdx !== -1 &&
						noCandStaleIdx !== -1 &&
						noCandRagIdx < noCandGhostIdx &&
						noCandRagIdx < noCandStaleIdx;

					setSelectValue(sortSel, 'score-desc');
					await new Promise((r) => setTimeout(r, 80));
					const scoreOrder = getTargetOrder();
					sortScoreDescOk = !(scoreOrder[0] || '').includes('E2E_Rag_Only_Link');

					setSelectValue(sortSel, 'refs-desc');
					await new Promise((r) => setTimeout(r, 80));
					sortRefsDescOk = getTargetOrder().length >= 3;
				}

				// 2. 고신뢰 선택 버튼
				const quickSelectBtn = health.querySelector('.lumina-health-quick-select-btn');
				quickSelectBtn?.click();
				await new Promise((r) => setTimeout(r, 80));
				const quickSelectedCount = health.querySelectorAll('.lumina-health-item-checkbox:checked').length;
				const quickSelectOk = quickSelectedCount >= 1;
				// 다음 단계를 위해 전체 해제
				health.querySelectorAll('.lumina-health-item-checkbox:checked').forEach((cb) => cb.click());
				await new Promise((r) => setTimeout(r, 60));

				// 3. RAG 매칭 중 AbortController 취소 -> 정상 매칭 -> 초기화
				installRagStub(1500);
				health.querySelector('.lumina-health-toolbar .lumina-health-rag-btn')?.click();
				const cancelBtn = await waitFor(
					() => health.querySelector('.lumina-health-toolbar__actions button:not(.lumina-health-rag-btn)'),
					2000,
					40,
				);
				const ragCancelSeen = Boolean(cancelBtn);
				cancelBtn?.click();
				await waitFor(() => {
					const btn = health.querySelector('.lumina-health-toolbar .lumina-health-rag-btn');
					return Boolean(btn && !btn.disabled);
				}, 3000, 60);
				const ragCanceledClean = !health.querySelector('.lumina-health-rag-badge');

				// 정상 RAG 매칭
				installRagStub(10);
				health.querySelector('.lumina-health-toolbar .lumina-health-rag-btn')?.click();
				const ragBadgeAppeared = Boolean(await waitFor(() => {
					const ragCard = Array.from(health.querySelectorAll('.lumina-health-item')).find((el) =>
						(el.querySelector('.lumina-health-broken-target')?.textContent || '').includes('E2E_Rag_Only_Link'),
					);
					return Boolean(ragCard?.querySelector('.lumina-health-rag-badge'));
				}, 5000, 80));

				// RAG 후보 초기화
				const resetBtn = health.querySelector('.lumina-health-rag-reset-btn');
				resetBtn?.click();
				const ragResetOk = Boolean(await waitFor(
					() => !health.querySelector('.lumina-health-rag-badge'),
					3000,
					80,
				));

				// 4. HealthPreviewStaleError 복구 흐름 (E2E_Stale_Broken)
				const staleCard = Array.from(health.querySelectorAll('.lumina-health-item')).find((el) =>
					(el.querySelector('.lumina-health-broken-target')?.textContent || '').includes('E2E_Stale_Broken'),
				);
				staleCard?.querySelector('.lumina-health-single-preview-btn')?.click();
				const stalePreviewOpened = Boolean(await waitFor(
					() => staleCard?.querySelector('.lumina-health-single-preview'),
					3000,
					80,
				));
				// 외부 수정 시뮬레이션 (mtime 전진 + 마커 삽입)
				const brokenPath = base + '/BrokenSource.md';
				const brokenFile = app.vault.getAbstractFileByPath(brokenPath);
				const beforeExtText = brokenFile ? await app.vault.read(brokenFile) : '';
				await app.vault.adapter.write(
					brokenPath,
					beforeExtText + '\\nEXTERNAL_EDIT_MARKER',
					{ mtime: Date.now() + 5000 },
				);
				document.querySelectorAll('.notice').forEach((n) => n.remove());
				staleCard?.querySelector('.lumina-health-single-apply-btn')?.click();
				await new Promise((r) => setTimeout(r, 400));
				const afterStaleAttemptText = brokenFile ? await app.vault.read(brokenFile) : '';
				const staleBlockedOverwrite =
					afterStaleAttemptText.includes('EXTERNAL_EDIT_MARKER') &&
					afterStaleAttemptText.includes('[[E2E_Stale_Broken]]');
				const staleNoticeOrPreview =
					Boolean(document.querySelector('.notice')) &&
					Boolean(staleCard?.querySelector('.lumina-health-single-preview'));
				document.querySelectorAll('.notice').forEach((n) => n.remove());

				// 외부 수정 마커 복원 (깨진 링크 일괄 적용 전 정상화)
				await app.vault.adapter.write(brokenPath, beforeExtText, { mtime: Date.now() });
				await new Promise((r) => setTimeout(r, 150));

				// 5. Pro 일괄 적용 (E2E_Ghost_Target) -> 히스토리 탭 롤백
				const targetCard = Array.from(health.querySelectorAll('.lumina-health-item')).find((el) =>
					(el.querySelector('.lumina-health-broken-target')?.textContent || '').includes('E2E_Ghost_Target'),
				);
				const targetCb = targetCard?.querySelector('.lumina-health-item-checkbox');
				if (targetCb && !targetCb.checked) targetCb.click();
				const revBtn = await waitFor(() => {
					const b = health.querySelector('.lumina-health-review-btn');
					return b && !b.disabled ? b : null;
				}, 3000, 80);
				revBtn?.click();
				const hasFixPanel = Boolean(await waitFor(() => {
					const panel = health.querySelector('.lumina-health-fix-panel');
					const applyBtn = panel?.querySelector('.lumina-health-pro-btn');
					return panel && applyBtn && !applyBtn.disabled ? panel : null;
				}, 6000, 100));
				const singleRowHiddenInBulk = !health.querySelector('.lumina-health-single-fix-row');
				health.querySelector('.lumina-health-fix-panel .lumina-health-pro-btn')?.click();

				const fixedOnDisk = Boolean(await waitFor(async () => {
					const f = app.vault.getAbstractFileByPath(brokenPath);
					const txt = f ? await app.vault.read(f) : '';
					return txt.includes('[[E2E_Ghost_Target_Real]]') && !txt.includes('[[E2E_Ghost_Target]]');
				}, 5000, 100));

				// 히스토리 롤백 검증
				const rbStarted = await rollbackTopHistoryCard(health);
				const rolledBackOnDisk = rbStarted && Boolean(await waitFor(async () => {
					const f = app.vault.getAbstractFileByPath(brokenPath);
					const txt = f ? await app.vault.read(f) : '';
					return txt.includes('[[E2E_Ghost_Target]]') && !txt.includes('[[E2E_Ghost_Target_Real]]');
				}, 5000, 100));
				await waitForRescanIdle(health);

				return {
					success:
						hasBrokenTarget &&
						hasSingleRowBeforeBulk &&
						sortNameAscOk &&
						sortNoCandFirstOk &&
						sortScoreDescOk &&
						sortRefsDescOk &&
						quickSelectOk &&
						ragCancelSeen &&
						ragCanceledClean &&
						ragBadgeAppeared &&
						ragResetOk &&
						stalePreviewOpened &&
						staleBlockedOverwrite &&
						staleNoticeOrPreview &&
						hasFixPanel &&
						singleRowHiddenInBulk &&
						fixedOnDisk &&
						rolledBackOnDisk,
					sortOk: sortNameAscOk + '/' + sortNoCandFirstOk + '/' + sortScoreDescOk + '/' + sortRefsDescOk,
					quickSelectOk,
					ragCancel: ragCancelSeen + '/' + ragCanceledClean,
					ragBadgeAppeared,
					ragResetOk,
					staleErrorOk: stalePreviewOpened + '/' + staleBlockedOverwrite + '/' + staleNoticeOrPreview,
					fixedOnDisk,
					rolledBackOnDisk,
				};
			} finally {
				if (lumina?.indexer) {
					if (origOramaDesc) Object.defineProperty(lumina.indexer, 'oramaDb', origOramaDesc);
					else delete lumina.indexer.oramaDb;
					if (origEmbedDesc) Object.defineProperty(lumina.indexer, 'embed', origEmbedDesc);
					else delete lumina.indexer.embed;
				}
			}
		})()`, 50000);

		reporter.record(
			'Vault Health Broken Links: Sort, QuickSelect, RAG Cancel/Reset, StaleError & Rollback',
			Boolean(res.success),
			res.reason || `Sort=${res.sortOk}, Quick=${res.quickSelectOk}, RagCancel=${res.ragCancel}, RagBadge=${res.ragBadgeAppeared}, RagReset=${res.ragResetOk}, Stale=${res.staleErrorOk}, Fix=${res.fixedOnDisk}, Rollback=${res.rolledBackOnDisk}`,
			Date.now() - tStart,
		);
	} catch (err) {
		reporter.record(
			'Vault Health Broken Links: Sort, QuickSelect, RAG Cancel/Reset, StaleError & Rollback',
			false,
			err.message,
			Date.now() - tStart,
		);
	}
}

/**
 * Pro 환경의 태그 위생 확장 검증:
 * - Diff를 연 상태에서 변형 칩 변경 시 선택 태그/Diff 실시간 갱신
 * - 정규화 적용 후 히스토리 탭 롤백 (원본 대소문자 복원)
 * - 유사 태그 제안(tagFragmentSuggestions) 접이식 섹션 펼침·칩 선택 후 활성화·적용
 * - 필수 프론트매터 누락 추가 -> Batch Studio 연동(sendFrontmatterMissingToWorkspace)
 */
export async function runHealthTagsExtendedCheck(client, reporter) {
	const tStart = Date.now();
	try {
		const res = await client.evaluate(`(async () => {
			${WAIT_FOR_HELPER_JS}
			const health = document.querySelector('div.lumina-vault-health');
			if (!health) return { success: false, reason: 'Health view missing' };

			const base = '__lumina_e2e_health__';
			await waitForRescanIdle(health);
			health.querySelector('[data-tab="tags"]')?.click();
			await waitFor(() => (health.textContent || '').toLowerCase().includes('e2ehealthtag'), 4000, 80);

			// 1. 확정 파편화 카드에서 Diff 오픈 -> 변형 칩 선택 변경 -> Diff 유지/갱신 확인
			const tagItems = Array.from(health.querySelectorAll('.lumina-health-item'));
			const targetGroup = tagItems.find((el) => (el.textContent || '').toLowerCase().includes('e2ehealthtag'));
			if (!targetGroup) return { success: false, reason: 'E2EHealthTag cluster not found' };

			targetGroup.querySelector('.lumina-health-item__actions button.lumina-health-btn:not(.mod-cta)')?.click();
			const hasDiffPreview = Boolean(await waitFor(() => targetGroup.querySelector('.lumina-health-diff-stack'), 3000, 80));

			const initialCanonical = targetGroup.querySelector('.lumina-health-canonical-row code')?.textContent?.trim() || '';
			const unselectedChip = targetGroup.querySelector('.lumina-health-variant-chip:not(.is-selected)');
			const expectedChipTag = (unselectedChip?.querySelector('span')?.textContent || '').trim();
			unselectedChip?.click();
			const chipSwitchedOk = Boolean(await waitFor(() => {
				const nextCanonical = targetGroup.querySelector('.lumina-health-canonical-row code')?.textContent?.trim() || '';
				return Boolean(expectedChipTag && nextCanonical === expectedChipTag && nextCanonical !== initialCanonical);
			}, 2500, 80));
			const diffStillOpenAfterSwitch = Boolean(targetGroup.querySelector('.lumina-health-diff-stack'));

			// 선택한 대표 태그로 정규화 적용
			targetGroup.querySelector('.lumina-health-item__actions button.mod-cta')?.click();
			const normalizedOnDisk = Boolean(await waitFor(async () => {
				const fA = app.vault.getAbstractFileByPath(base + '/TagNoteA.md');
				const fB = app.vault.getAbstractFileByPath(base + '/TagNoteB.md');
				const tA = fA ? await app.vault.read(fA) : '';
				const tB = fB ? await app.vault.read(fB) : '';
				const targetRaw = expectedChipTag.replace(/^#/, '');
				return Boolean(targetRaw && tA.includes('#' + targetRaw) && tB.includes('#' + targetRaw));
			}, 5000, 100));

			// 2. 히스토리 롤백 검증 (원본 대소문자 복원)
			const rbStarted = await rollbackTopHistoryCard(health);
			const tagRolledBackOk = rbStarted && Boolean(await waitFor(async () => {
				const fA = app.vault.getAbstractFileByPath(base + '/TagNoteA.md');
				const fB = app.vault.getAbstractFileByPath(base + '/TagNoteB.md');
				const tA = fA ? await app.vault.read(fA) : '';
				const tB = fB ? await app.vault.read(fB) : '';
				return tA.includes('#E2EHealthTag') && tB.includes('#e2ehealthtag');
			}, 5000, 100));
			await waitForRescanIdle(health);

			// 3. 유사 태그 제안(tagFragmentSuggestions) 섹션 검증
			health.querySelector('[data-tab="tags"]')?.click();
			const suggestedDetails = await waitFor(
				() => health.querySelector('details.lumina-health-suggested-section'),
				4000,
				80,
			);
			let suggestedOk = false;
			if (suggestedDetails) {
				if (!suggestedDetails.hasAttribute('open')) {
					suggestedDetails.querySelector('summary')?.click();
					await new Promise((r) => setTimeout(r, 120));
				}
				const sugCard = Array.from(suggestedDetails.querySelectorAll('.lumina-health-item')).find((el) =>
					(el.textContent || '').toLowerCase().includes('e2e-garden-note'),
				);
				const sugApplyBtn = sugCard?.querySelector('.lumina-health-item__actions button.mod-cta');
				const disabledBeforeSelect = Boolean(sugApplyBtn?.disabled);
				const singularChip = Array.from(sugCard?.querySelectorAll('.lumina-health-variant-chip') || []).find((c) =>
					(c.querySelector('span')?.textContent || '').trim() === '#e2e-garden-note',
				);
				singularChip?.click();
				await new Promise((r) => setTimeout(r, 100));
				const enabledAfterSelect = Boolean(sugApplyBtn && !sugApplyBtn.disabled);
				sugApplyBtn?.click();
				const sugAppliedOnDisk = Boolean(await waitFor(async () => {
					const fB = app.vault.getAbstractFileByPath(base + '/TagSuggestB.md');
					const txt = fB ? await app.vault.read(fB) : '';
					return txt.includes('#e2e-garden-note') && !txt.includes('#e2e-garden-notes');
				}, 5000, 100));
				suggestedOk = disabledBeforeSelect && enabledAfterSelect && sugAppliedOnDisk;
			}

			// 4. 필수 프론트매터 누락 키 추가 -> Batch Studio 연동 (sendFrontmatterMissingToWorkspace)
			health.querySelectorAll('.lumina-health-subtab')[1]?.click();
			await new Promise((r) => setTimeout(r, 150));
			const keyIn = health.querySelector('.lumina-health-key-input');
			setInputValue(keyIn, 'e2e_req_key');
			await new Promise((r) => setTimeout(r, 80));
			health.querySelector('.lumina-health-inline-add button')?.click();

			const missingFmDetected = Boolean(await waitFor(() => {
				const rows = Array.from(health.querySelectorAll('.lumina-health-fm-row'));
				return rows.some((r) => (r.textContent || '').includes('NoFmNote') && (r.textContent || '').includes('e2e_req_key'));
			}, 6000, 120));

			let batchFmHandoffOk = false;
			const fmBatchBtn = health.querySelector('.lumina-health-toolbar__actions button.mod-cta');
			if (fmBatchBtn) {
				app.workspace.getLeavesOfType('lumina-batch-studio').forEach((l) => l.detach());
				fmBatchBtn.click();
				const studio = await waitFor(() => document.querySelector('div.lumina-batch-studio'), 4000, 100);
				if (studio) {
					const wsTabActive = Boolean(studio.querySelector('.lumina-batch-main-tab[data-tab="workspace"]')?.classList.contains('is-active'));
					const hasActiveRecipe = Boolean(studio.querySelector('.lumina-batch-recipe-tab.is-active'));
					batchFmHandoffOk = wsTabActive && hasActiveRecipe;
				}
				app.workspace.getLeavesOfType('lumina-batch-studio').forEach((l) => l.detach());
			}

			return {
				success:
					hasDiffPreview &&
					chipSwitchedOk &&
					diffStillOpenAfterSwitch &&
					normalizedOnDisk &&
					tagRolledBackOk &&
					suggestedOk &&
					missingFmDetected &&
					batchFmHandoffOk,
				hasDiffPreview,
				chipSwitchedOk,
				diffStillOpenAfterSwitch,
				normalizedOnDisk,
				tagRolledBackOk,
				suggestedOk,
				missingFmDetected,
				batchFmHandoffOk,
			};
		})()`, 50000);

		reporter.record(
			'Vault Health Tag Hygiene: Variant Chip, Suggestions, Rollback, Missing FM & Batch Handoff',
			Boolean(res.success),
			res.reason || `Preview=${res.hasDiffPreview}, ChipSwitch=${res.chipSwitchedOk}/${res.diffStillOpenAfterSwitch}, Norm=${res.normalizedOnDisk}, Rollback=${res.tagRolledBackOk}, Suggested=${res.suggestedOk}, MissingFM=${res.missingFmDetected}, BatchHandoff=${res.batchFmHandoffOk}`,
			Date.now() - tStart,
		);
	} catch (err) {
		reporter.record(
			'Vault Health Tag Hygiene: Variant Chip, Suggestions, Rollback, Missing FM & Batch Handoff',
			false,
			err.message,
			Date.now() - tStart,
		);
	}
}

/**
 * Pro 환경의 방치 할 일·인박스 서브탭·방치 설정·Watch 드래프트·가드너 리포트(취소 포함) 검증.
 */
export async function runHealthStaleInboxAndGardenerCheck(client, reporter, mockServer) {
	const tStart = Date.now();
	try {
		// 1단계: 방치 할 일 + 설정 CRUD + 인박스 일괄 이동/롤백 + Watch 드래프트 연동
		const stalePart = await client.evaluate(`(async () => {
			${WAIT_FOR_HELPER_JS}
			const health = document.querySelector('div.lumina-vault-health');
			if (!health) return { success: false, reason: 'Health view missing' };

			const inbox = '__lumina_e2e_health_inbox__';
			const inboxDest = '__lumina_e2e_health_inbox_dest__';
			const extraInboxFolder = '__lumina_e2e_health__';
			const exDest = app.vault.getAbstractFileByPath(inboxDest);
			if (exDest) await app.vault.delete(exDest, true);
			await app.vault.createFolder(inboxDest);

			await waitForRescanIdle(health);
			health.querySelector('[data-tab="stale-tasks"]')?.click();
			const staleCard = await waitFor(() => {
				const items = Array.from(health.querySelectorAll('.lumina-health-item'));
				return items.find((el) => (el.textContent || '').includes('StaleTaskNote')) || null;
			}, 4000, 80);
			if (!staleCard) return { success: false, reason: 'StaleTaskNote not detected' };

			// 1. 지연 태스크 펼침
			staleCard.querySelector('.lumina-health-task-actions button')?.click();
			const taskExpanded = Boolean(await waitFor(
				() => (staleCard.querySelector('.lumina-health-task-list')?.textContent || '').includes('E2E old unfinished task'),
				3000,
				80,
			));

			// 2. 방치 기준 UI(상시 노출): 기준일 60일 변경(StaleTaskNote 미노출) -> 30일 복구
			const daysIn = health.querySelector('.lumina-health-toolbar__actions .lumina-health-number-input');
			let staleDaysCrudOk = false;
			if (daysIn) {
				setInputValue(daysIn, '60');
				const hiddenAt60 = Boolean(await waitFor(() => {
					return !(health.querySelector('.lumina-health-list')?.textContent || '').includes('StaleTaskNote');
				}, 5000, 100));
				setInputValue(daysIn, '30');
				const shownAt30 = Boolean(await waitFor(() => {
					return (health.querySelector('.lumina-health-list')?.textContent || '').includes('StaleTaskNote');
				}, 5000, 100));
				staleDaysCrudOk = hiddenAt60 && shownAt30;
			}

			// 3. 인박스 서브탭 전환 + 추가 인박스 폴더 토글/CRUD
			health.querySelector('[data-subtab="inbox"]')?.click();
			const inboxNoteShown = Boolean(await waitFor(() => {
				return (health.querySelector('.lumina-health-list')?.textContent || '').includes('OldInboxNote');
			}, 4000, 80));

			let inboxFolderCrudOk = false;
			const inboxFoldersToggleBtn = await waitFor(
				() => health.querySelector('.lumina-health-inbox-folders-toggle'),
				2000,
				60,
			);
			inboxFoldersToggleBtn?.click();
			const curSettingsBox = await waitFor(() => health.querySelector('.lumina-health-settings-box'), 2000, 60);
			const inboxFolderIn = curSettingsBox?.querySelector('.lumina-folder-select__input');
			const getExactChip = (folderName) =>
				Array.from(curSettingsBox?.querySelectorAll('.lumina-health-chip') || []).find((c) =>
					(c.querySelector('span')?.textContent || '').trim() === folderName,
				) || null;
			if (inboxFolderIn) {
				setInputValue(inboxFolderIn, extraInboxFolder);
				const addBtn = await waitFor(
					() => curSettingsBox.querySelector('.lumina-health-inline-add > button.lumina-health-btn'),
					2000,
					60,
				);
				addBtn?.click();
				const chipAdded = Boolean(await waitFor(() => Boolean(getExactChip(extraInboxFolder)), 4000, 100));
				getExactChip(extraInboxFolder)?.querySelector('.lumina-health-chip__remove')?.click();
				const chipRemoved = Boolean(await waitFor(() => !getExactChip(extraInboxFolder), 4000, 100));
				inboxFolderCrudOk = chipAdded && chipRemoved;
			}

			// 4. Watch 규칙 드래프트 전달 (인박스 목록이 확실히 렌더링된 시점에서 handleCreateWatchRule 검증)
			const oldInboxCard = Array.from(health.querySelectorAll('.lumina-health-item')).find((el) =>
				(el.textContent || '').includes('OldInboxNote'),
			);
			const oldInboxCb = oldInboxCard?.querySelector('input[type="checkbox"]');
			if (oldInboxCb && !oldInboxCb.checked) oldInboxCb.click();
			await new Promise((r) => setTimeout(r, 80));
			const watchBtn = health.querySelector('.lumina-health-action-box:not(.lumina-health-settings-box) .lumina-health-action-controls button.lumina-health-btn:not(.mod-cta)');
			app.workspace.getLeavesOfType('lumina-batch-studio').forEach((l) => l.detach());
			watchBtn?.click();
			let watchDebug = '';
			const watchHandoffOk = Boolean(await waitFor(() => {
				const studio = document.querySelector('div.lumina-batch-studio');
				const watchPane = studio?.querySelector('.lumina-watch-pane');
				const srcIn = studio?.querySelector('#lumina-watch-src');
				const srcVal = srcIn ? (srcIn.value || '') : '';
				watchDebug = 'pane=' + Boolean(watchPane) + ',srcIn=' + Boolean(srcIn) + ',val=' + srcVal + ',watchBtn=' + Boolean(watchBtn);
				return Boolean(watchPane && srcIn && srcVal.includes(inbox));
			}, 4000, 100));
			app.workspace.getLeavesOfType('lumina-batch-studio').forEach((l) => l.detach());
			const healthLeaf = app.workspace.getLeavesOfType('lumina-vault-health')[0];
			if (healthLeaf) app.workspace.setActiveLeaf(healthLeaf, { focus: true });
			await new Promise((r) => setTimeout(r, 100));

			// 5. 인박스 일괄 이동 + 히스토리 탭 롤백
			const inboxMoveBox = health.querySelector('.lumina-health-action-box:not(.lumina-health-settings-box)');
			const selectAllCb = inboxMoveBox?.querySelector('.lumina-health-select-all input[type="checkbox"]');
			if (selectAllCb && !selectAllCb.checked) selectAllCb.click();
			await new Promise((r) => setTimeout(r, 80));
			const destIn = inboxMoveBox?.querySelector('.lumina-folder-select__input');
			setInputValue(destIn, inboxDest);
			await new Promise((r) => setTimeout(r, 80));
			inboxMoveBox?.querySelector('button.mod-cta')?.click();

			const inboxMovedOk = Boolean(await waitFor(
				() => Boolean(app.vault.getAbstractFileByPath(inboxDest + '/OldInboxNote.md')),
				5000,
				100,
			));

			const rbStarted = await rollbackTopHistoryCard(health);
			const inboxRolledBackOk = rbStarted && Boolean(await waitFor(
				() => Boolean(app.vault.getAbstractFileByPath(inbox + '/OldInboxNote.md')),
				5000,
				100,
			));
			await waitForRescanIdle(health);

			return {
				success:
					taskExpanded &&
					staleDaysCrudOk &&
					inboxNoteShown &&
					inboxFolderCrudOk &&
					inboxMovedOk &&
					inboxRolledBackOk &&
					watchHandoffOk,
				taskExpanded,
				staleDaysCrudOk,
				inboxNoteShown,
				inboxFolderCrudOk,
				inboxMovedOk,
				inboxRolledBackOk,
				watchHandoffOk,
				watchDebug,
			};
		})()`, 50000);

		// 2단계: 주간 정원사 AI 리포트 생성 중 취소(AbortController)
		let gardenerCancelOk = false;
		let gardenerSaveOk = false;
		let hasDraft = false;
		try {
			mockServer.setBatchDelayMs(1500);
			const cancelRes = await client.evaluate(`(async () => {
				${WAIT_FOR_HELPER_JS}
				const health = document.querySelector('div.lumina-vault-health');
				if (!health) return { ok: false };
				health.querySelector('[data-tab="overview"]')?.click();
				await waitFor(() => health.querySelector('.lumina-health-overview'), 3000, 80);
				health.querySelector('.lumina-health-report-btn')?.click();
				const actionBox = await waitFor(() => health.querySelector('.lumina-health-action-box'), 2500, 80);
				const reportFolderIn = actionBox?.querySelector('.lumina-folder-select__input');
				setInputValue(reportFolderIn, '__lumina_e2e_health_reports__');
				await new Promise((r) => setTimeout(r, 80));

				actionBox?.querySelector('.lumina-health-generate-btn.mod-cta')?.click();
				const cancelBtn = await waitFor(
					() => actionBox?.querySelector('.lumina-health-action-btns button:not(.mod-cta)'),
					2000,
					40,
				);
				const sawCancelBtn = Boolean(cancelBtn);
				cancelBtn?.click();
				await waitFor(() => {
					const genBtn = actionBox?.querySelector('.lumina-health-generate-btn.mod-cta');
					return Boolean(genBtn && !genBtn.disabled);
				}, 3000, 60);
				await new Promise((r) => setTimeout(r, 150));
				const noPreview = !health.querySelector('.lumina-health-preview-wrap');
				return { ok: sawCancelBtn && noPreview, sawCancelBtn, noPreview };
			})()`, 15000);
			gardenerCancelOk = Boolean(cancelRes.ok);
		} finally {
			mockServer.setBatchDelayMs(0);
		}

		// 3단계: 정상 초안 생성 및 볼트 저장
		const genRes = await client.evaluate(`(async () => {
			${WAIT_FOR_HELPER_JS}
			const health = document.querySelector('div.lumina-vault-health');
			if (!health) return { hasDraft: false, savedReportOk: false };
			health.querySelector('.lumina-health-action-controls button.mod-cta')?.click();
			const hasDraft = Boolean(await waitFor(() => health.querySelector('.lumina-health-preview-wrap'), 6000, 100));
			health.querySelector('.lumina-health-action-footer button.mod-cta')?.click();
			const savedReportOk = Boolean(await waitFor(async () => {
				const files = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith('__lumina_e2e_health_reports__/'));
				if (files.length === 0) return false;
				const txt = await app.vault.read(files[0]);
				return txt.includes('Review stale E2E tasks');
			}, 5000, 100));
			return { hasDraft, savedReportOk };
		})()`, 20000);
		hasDraft = Boolean(genRes.hasDraft);
		gardenerSaveOk = Boolean(genRes.savedReportOk);

		reporter.record(
			'Vault Health Stale/Inbox & Gardener: Settings CRUD, Move/Rollback, Watch Draft & Report Cancel/Save',
			Boolean(stalePart.success && gardenerCancelOk && hasDraft && gardenerSaveOk),
			stalePart.reason || `Task=${stalePart.taskExpanded}, DaysCRUD=${stalePart.staleDaysCrudOk}, Inbox=${stalePart.inboxNoteShown}/CRUD=${stalePart.inboxFolderCrudOk}/Move=${stalePart.inboxMovedOk}/RB=${stalePart.inboxRolledBackOk}, Watch=${stalePart.watchHandoffOk}${stalePart.watchHandoffOk ? '' : `(${stalePart.watchDebug})`}, GardenerCancel=${gardenerCancelOk}, Draft=${hasDraft}, Saved=${gardenerSaveOk}`,
			Date.now() - tStart,
		);
	} catch (err) {
		mockServer.setBatchDelayMs(0);
		reporter.record(
			'Vault Health Stale/Inbox & Gardener: Settings CRUD, Move/Rollback, Watch Draft & Report Cancel/Save',
			false,
			err.message,
			Date.now() - tStart,
		);
	}
}

/**
 * Pro 환경의 고아 노트 전체 검증 (기존 Batch 스위트에서 Vault Health 스위트로 이관 + bulkLink + 작업실 연동 추가):
 * - 7-A. AI 문맥 링크 제안/적용
 * - 7-B. MOC 생성
 * - 7-C. 일괄 아카이브 + 히스토리 롤백
 * - 7-D. 일괄 휴지통 + 내용 복원 롤백
 * - 7-E. 일괄 연결(bulkLink) + 히스토리 롤백
 * - 7-F. Batch Studio 일괄 작업실로 보내기(sendOrphansToWorkspace)
 */
export async function runOrphanNotesProCheck(client, reporter) {
	const tOrphan = Date.now();
	try {
		const orphanRes = await client.evaluate(`(async () => {
			${WAIT_FOR_HELPER_JS}
			const folder = '__lumina_e2e_orphan_test__';
			const archiveDir = '__lumina_e2e_orphan_archive__';
			try {
				for (const p of [folder, archiveDir]) {
					const ex = app.vault.getAbstractFileByPath(p);
					if (ex) await app.vault.delete(ex, true);
				}
				await app.vault.createFolder(folder);
				await app.vault.createFolder(archiveDir);
				// 허브 노트와 공통 키워드(QuantumBananaProtocol)를 공유하는 고아노트 3개
				await app.vault.create(folder + '/HubAnchor.md', '# Hub Anchor\\nReferences [[HubTarget]] and discusses QuantumBananaProtocol architecture.');
				await app.vault.create(folder + '/HubTarget.md', '# Hub Target\\nLinked from HubAnchor.');
				await app.vault.create(folder + '/OrphanOne.md', 'OrphanOne discusses QuantumBananaProtocol in depth for E2E recommendation.');
				await app.vault.create(folder + '/OrphanTwo.md', 'OrphanTwo also covers QuantumBananaProtocol for MOC and bulk action.');
				await app.vault.create(folder + '/OrphanThree.md', 'OrphanThree covers QuantumBananaProtocol for AI contextual linking.');
				await waitFor(() => Boolean(app.metadataCache.getFileCache(app.vault.getAbstractFileByPath(folder + '/HubAnchor.md'))), 4000, 100);

				app.workspace.getLeavesOfType('lumina-vault-health').forEach((l) => l.detach());
				await new Promise((r) => setTimeout(r, 200));
				app.commands.executeCommandById('lumina:open-orphan-notes');
				const health = await waitFor(() => document.querySelector('div.lumina-vault-health'), 4000, 100);
				const orphanTab = await waitFor(() => health?.querySelector('.lumina-orphan-tab'), 4000, 100);
				if (!orphanTab) return { success: false, reason: 'Orphan tab failed to open via command' };

				// 유예 기간 0일 적용 후 비동기 설정 저장/재스캔 완료를 대기하고 폴더 필터 지정
				const graceIn = orphanTab.querySelector('.lumina-orphan-num-input');
				setInputValue(graceIn, '0');
				await new Promise((r) => setTimeout(r, 500));
				const folderFilterIn = orphanTab.querySelector('.lumina-orphan-folder-wrap .lumina-folder-select__input');
				setInputValue(folderFilterIn, folder);
				await waitFor(() => {
					const txt = orphanTab.querySelector('.lumina-orphan-list-scroll')?.textContent || '';
					return txt.includes('OrphanOne') && txt.includes('OrphanTwo') && txt.includes('OrphanThree');
				}, 4000, 100);
				await new Promise((r) => setTimeout(r, 200));

				// 7-A. OrphanThree 선택 -> 인스펙터 타이틀/추천 카드 동기화 확인 -> Pro AI 문맥 링크 생성 & 적용
				const threeBtn = Array.from(orphanTab.querySelectorAll('.lumina-orphan-item__body')).find(
					(b) => (b.textContent || '').includes('OrphanThree'),
				);
				threeBtn?.click();
				await waitFor(() => {
					const title = orphanTab.querySelector('.lumina-orphan-inspector__title')?.textContent?.trim() || '';
					return title === 'OrphanThree' && orphanTab.querySelectorAll('.lumina-orphan-rec-card').length > 0;
				}, 4000, 100);
				const recCount = orphanTab.querySelectorAll('.lumina-orphan-rec-card').length;
				const aiBtn = orphanTab.querySelector('.lumina-orphan-rec-card__action-btns button:not(.mod-cta)');
				const aiBtnDisabled = Boolean(aiBtn?.disabled);
				document.querySelectorAll('.notice').forEach((n) => n.remove());
				aiBtn?.click();
				const diffCard = await waitFor(() => orphanTab.querySelector('.lumina-orphan-diff-card'), 5000, 100);
				const diffMeta = diffCard?.querySelector('.lumina-orphan-muted')?.textContent?.trim() || '';
				const noticeText = Array.from(document.querySelectorAll('.notice')).map((n) => (n.textContent || '').trim()).join(' | ');
				diffCard?.querySelector('button.mod-cta')?.click();
				const aiAppliedOk = Boolean(await waitFor(async () => {
					const f = app.vault.getAbstractFileByPath(folder + '/OrphanThree.md');
					return f ? (await app.vault.read(f)).includes('[[') : false;
				}, 4000, 100));
				const aiDebug = aiAppliedOk ? '' : ('three=' + Boolean(threeBtn) + ',recs=' + recCount + ',aiBtn=' + Boolean(aiBtn) + ',disabled=' + aiBtnDisabled + ',diff=' + Boolean(diffCard) + ',meta=' + diffMeta + ',notice=' + noticeText);

				// 7-B. OrphanOne, OrphanTwo 체크 -> Pro MOC 생성
				for (const name of ['OrphanOne', 'OrphanTwo']) {
					const cb = orphanTab.querySelector('.lumina-orphan-item input[aria-label="' + name + '"]');
					if (cb && !cb.checked) cb.click();
				}
				await new Promise((r) => setTimeout(r, 150));
				orphanTab.querySelectorAll('.lumina-orphan-bulk-actions button')[2]?.click(); // MOC
				await waitFor(() => orphanTab.querySelector('.lumina-orphan-moc-form'), 2000, 60);
				const mocInputs = orphanTab.querySelectorAll('.lumina-orphan-moc-form input');
				setInputValue(mocInputs[0], folder + '/OrphanMOC.md');
				orphanTab.querySelector('.lumina-orphan-moc-form button.mod-cta')?.click();
				const mocCreatedOk = Boolean(await waitFor(async () => {
					const mocFile = app.vault.getAbstractFileByPath(folder + '/OrphanMOC.md');
					if (!mocFile) return false;
					const txt = await app.vault.read(mocFile);
					return txt.includes('OrphanOne') && txt.includes('OrphanTwo');
				}, 4000, 100));
				const mocFile = app.vault.getAbstractFileByPath(folder + '/OrphanMOC.md');
				if (mocFile) await app.vault.delete(mocFile, true);
				await new Promise((r) => setTimeout(r, 300));

				// 7-C. OrphanOne, OrphanTwo 체크 -> Pro Bulk Archive -> 롤백
				for (const name of ['OrphanOne', 'OrphanTwo']) {
					const cb = orphanTab.querySelector('.lumina-orphan-item input[aria-label="' + name + '"]');
					if (cb && !cb.checked) cb.click();
				}
				const archIn = orphanTab.querySelector('.lumina-orphan-archive-group input');
				setInputValue(archIn, archiveDir);
				await new Promise((r) => setTimeout(r, 120));
				orphanTab.querySelectorAll('.lumina-orphan-bulk-actions button')[1]?.click(); // Bulk Archive
				const bulkArchivedOk = Boolean(await waitFor(
					() =>
						Boolean(app.vault.getAbstractFileByPath(archiveDir + '/OrphanOne.md')) &&
						Boolean(app.vault.getAbstractFileByPath(archiveDir + '/OrphanTwo.md')),
					4000,
					100,
				));

				const rbArchStarted = await rollbackTopHistoryCard(health);
				const bulkArchiveRolledBackOk = rbArchStarted && Boolean(await waitFor(
					() =>
						Boolean(app.vault.getAbstractFileByPath(folder + '/OrphanOne.md')) &&
						Boolean(app.vault.getAbstractFileByPath(folder + '/OrphanTwo.md')),
					4000,
					100,
				));

				// 7-D. Pro Bulk Trash -> 히스토리 내용 복원 롤백
				health.querySelector('.lumina-health-tab[data-tab="orphans"]')?.click();
				await waitFor(() => health.querySelector('.lumina-orphan-item input[aria-label="OrphanOne"]'), 4000, 100);
				let checkedCount = 0;
				for (const name of ['OrphanOne', 'OrphanTwo']) {
					const cb = health.querySelector('.lumina-orphan-item input[aria-label="' + name + '"]');
					if (cb) {
						if (!cb.checked) cb.click();
						if (cb.checked) checkedCount++;
					}
				}
				await new Promise((r) => setTimeout(r, 100));
				health.querySelector('.lumina-orphan-bulk-actions button.is-danger')?.click();
				await waitFor(() => health.querySelector('.lumina-orphan-confirm-row button.mod-warning'), 2000, 60);
				health.querySelector('.lumina-orphan-confirm-row button.mod-warning')?.click();
				const bulkTrashedOk = checkedCount === 2 && Boolean(await waitFor(
					() =>
						!app.vault.getAbstractFileByPath(folder + '/OrphanOne.md') &&
						!app.vault.getAbstractFileByPath(folder + '/OrphanTwo.md'),
					4000,
					100,
				));

				const rbTrashStarted = await rollbackTopHistoryCard(health);
				const bulkTrashRolledBackOk = rbTrashStarted && Boolean(await waitFor(async () => {
					const restored = app.vault.getAbstractFileByPath(folder + '/OrphanOne.md');
					return restored ? (await app.vault.read(restored)).includes('QuantumBananaProtocol') : false;
				}, 4000, 100));

				// 7-E. Pro Bulk Link -> 히스토리 롤백
				health.querySelector('.lumina-health-tab[data-tab="orphans"]')?.click();
				await waitFor(() => health.querySelector('.lumina-orphan-item input[aria-label="OrphanOne"]'), 4000, 100);
				for (const name of ['OrphanOne', 'OrphanTwo']) {
					const cb = health.querySelector('.lumina-orphan-item input[aria-label="' + name + '"]');
					if (cb && !cb.checked) cb.click();
				}
				await new Promise((r) => setTimeout(r, 100));
				health.querySelectorAll('.lumina-orphan-bulk-actions button')[0]?.click(); // Bulk Link
				const bulkLinkedOk = Boolean(await waitFor(async () => {
					const f1 = app.vault.getAbstractFileByPath(folder + '/OrphanOne.md');
					const f2 = app.vault.getAbstractFileByPath(folder + '/OrphanTwo.md');
					const t1 = f1 ? await app.vault.read(f1) : '';
					const t2 = f2 ? await app.vault.read(f2) : '';
					return t1.includes('[[') && t2.includes('[[');
				}, 5000, 100));

				const rbLinkStarted = await rollbackTopHistoryCard(health);
				const bulkLinkRolledBackOk = rbLinkStarted && Boolean(await waitFor(async () => {
					const f1 = app.vault.getAbstractFileByPath(folder + '/OrphanOne.md');
					const f2 = app.vault.getAbstractFileByPath(folder + '/OrphanTwo.md');
					const t1 = f1 ? await app.vault.read(f1) : '';
					const t2 = f2 ? await app.vault.read(f2) : '';
					return !t1.includes('[[') && !t2.includes('[[');
				}, 4000, 100));

				// 7-F. 고아 노트 툴바 -> Batch Studio 일괄 작업실 연동 (sendOrphansToWorkspace)
				health.querySelector('.lumina-health-tab[data-tab="orphans"]')?.click();
				await waitFor(() => health.querySelector('.lumina-orphan-toolbar'), 3000, 80);
				const toolbarRows = health.querySelectorAll('.lumina-orphan-toolbar__row');
				const secondRowBtns = toolbarRows[toolbarRows.length - 1]?.querySelectorAll('button') || [];
				const sendToWsBtn = secondRowBtns[secondRowBtns.length - 1];
				app.workspace.getLeavesOfType('lumina-batch-studio').forEach((l) => l.detach());
				sendToWsBtn?.click();
				const sendOrphansToWsOk = Boolean(await waitFor(() => {
					const studio = document.querySelector('div.lumina-batch-studio');
					return Boolean(studio?.querySelector('.lumina-batch-main-tab[data-tab="workspace"]')?.classList.contains('is-active'));
				}, 4000, 100));
				app.workspace.getLeavesOfType('lumina-batch-studio').forEach((l) => l.detach());

				return {
					success:
						aiAppliedOk &&
						mocCreatedOk &&
						bulkArchivedOk &&
						bulkArchiveRolledBackOk &&
						bulkTrashedOk &&
						bulkTrashRolledBackOk &&
						bulkLinkedOk &&
						bulkLinkRolledBackOk &&
						sendOrphansToWsOk,
					aiAppliedOk,
					aiDebug,
					mocCreatedOk,
					bulkArchivedOk,
					bulkArchiveRolledBackOk,
					bulkTrashedOk,
					bulkTrashRolledBackOk,
					bulkLinkedOk,
					bulkLinkRolledBackOk,
					sendOrphansToWsOk,
				};
			} finally {
				app.workspace.getLeavesOfType('lumina-batch-studio').forEach((l) => l.detach());
				for (const p of [folder, archiveDir]) {
					const f = app.vault.getAbstractFileByPath(p);
					if (f) await app.vault.delete(f, true).catch(() => {});
				}
			}
		})()`, 60000);

		reporter.record(
			'Orphan Notes Pro (AI Link, MOC, Bulk Link/Archive/Trash, Rollback & Batch Handoff)',
			Boolean(orphanRes.success),
			orphanRes.reason || `AiLink=${orphanRes.aiAppliedOk}${orphanRes.aiAppliedOk ? '' : `(${orphanRes.aiDebug})`}, MOC=${orphanRes.mocCreatedOk}, BulkLink=${orphanRes.bulkLinkedOk}/${orphanRes.bulkLinkRolledBackOk}, BulkArchive=${orphanRes.bulkArchivedOk}/${orphanRes.bulkArchiveRolledBackOk}, BulkTrash=${orphanRes.bulkTrashedOk}/${orphanRes.bulkTrashRolledBackOk}, SendWS=${orphanRes.sendOrphansToWsOk}`,
			Date.now() - tOrphan,
		);
	} catch (err) {
		reporter.record(
			'Orphan Notes Pro (AI Link, MOC, Bulk Link/Archive/Trash, Rollback & Batch Handoff)',
			false,
			err.message,
			Date.now() - tOrphan,
		);
	}
}

/**
 * 교차 뷰 연동 검증: Smart Discovery 사이드바의 DiscoveryHealthBar(.lumina-discovery__orphan-bar).
 * - 실시간 점수/이슈 수 렌더링 확인
 * - 클릭 시 Vault Health 뷰의 개요(overview) 탭 진입 확인
 */
export async function runDiscoveryHealthBarCheck(client, reporter) {
	const tStart = Date.now();
	try {
		const res = await client.evaluate(`(async () => {
			${WAIT_FOR_HELPER_JS}
			try {
				app.commands.executeCommandById('lumina:open-chat');
				const sidebar = await waitFor(() => document.querySelector('.lumina-sidebar'), 4000, 100);
				if (!sidebar) return { success: false, reason: 'Lumina sidebar not mounted' };

				const tabs = sidebar.querySelectorAll('.lumina-sidebar__tab');
				tabs[1]?.click(); // Smart Discovery 탭
				const bar = await waitFor(() => sidebar.querySelector('.lumina-discovery__orphan-bar'), 4000, 100);
				if (!bar) return { success: false, reason: 'DiscoveryHealthBar not rendered' };

				const barText = (bar.textContent || '').trim();
				const hasMetricText = barText.length > 0 && /\\d|clean|건강|깨끗|issue|이슈/i.test(barText);

				// Vault Health 뷰를 닫은 상태에서 바 클릭 시 overview 탭으로 진입하는지 검증
				app.workspace.getLeavesOfType('lumina-vault-health').forEach((l) => l.detach());
				await new Promise((r) => setTimeout(r, 120));
				bar.click();
				const openedOverview = Boolean(await waitFor(() => {
					const h = document.querySelector('div.lumina-vault-health');
					return Boolean(h?.querySelector('.lumina-health-overview'));
				}, 4000, 100));

				return {
					success: hasMetricText && openedOverview,
					barText,
					hasMetricText,
					openedOverview,
				};
			} finally {
				app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach());
			}
		})()`, 20000);

		reporter.record(
			'DiscoveryHealthBar Cross-View: Issue Bar Render & Click Opens Vault Health Overview',
			Boolean(res.success),
			res.reason || `BarText=${JSON.stringify(res.barText)}, OpenedOverview=${res.openedOverview}`,
			Date.now() - tStart,
		);
	} catch (err) {
		reporter.record(
			'DiscoveryHealthBar Cross-View: Issue Bar Render & Click Opens Vault Health Overview',
			false,
			err.message,
			Date.now() - tStart,
		);
	}
}
