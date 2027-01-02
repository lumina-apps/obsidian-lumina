<script lang="ts">
	import { untrack } from "svelte";
	import { tStore } from "../../../shared/locales/index";
	import type {
		CustomOutputMode,
		FrontmatterMergeMode,
	} from "../../../shared/types/batch.types";
	import type {
		FolderMoveMode,
		FolderWatchRule,
		MoveConflictPolicy,
		WatchContentRecipeId,
		WatchExecutionMode,
		WatchTriggerMode,
	} from "../../../shared/types/batchWatch.types";
	import {
		parseProviderModelValue,
		toProviderModelValue,
	} from "../../../shared/utils/modelUtils";
	import { sanitizeFolderPath, validateMoveDestination } from "../watch/folderMover";
	import BatchFolderSelect from "../../../shared/ui/BatchFolderSelect.svelte";

	function cloneRule(rule: FolderWatchRule): FolderWatchRule {
		return {
			...rule,
			recipes: [...rule.recipes],
			recipeOptions: { ...rule.recipeOptions },
			moveAction: {
				...rule.moveAction,
				tagMappings: rule.moveAction.tagMappings.map((m) => ({ ...m })),
				aiCandidateFolders: [...rule.moveAction.aiCandidateFolders],
			},
		};
	}

	let {
		initialRule,
		editingRuleId,
		vaultFolders,
		modelOptions,
		autoModelOptionLabel,
		excludedPaths,
		configDir,
		getRecipeShortLabel,
		onSave,
		onCancel,
	}: {
		initialRule: FolderWatchRule;
		editingRuleId: string | null;
		vaultFolders: string[];
		modelOptions: Array<{ value: string; label: string }>;
		autoModelOptionLabel?: string;
		excludedPaths: string[];
		configDir?: string;
		getRecipeShortLabel: (recipeId: WatchContentRecipeId) => string;
		onSave: (normalizedRule: FolderWatchRule) => Promise<void>;
		onCancel: () => void;
	} = $props();

	let draftRule = $state<FolderWatchRule>(untrack(() => cloneRule(initialRule)));
	let formError = $state<string | null>(null);
	let isSaving = $state(false);
	let newTagMapTag = $state("");
	let newTagMapFolder = $state("");
	let newAiCandidateFolder = $state("");

	const draftModelValue = $derived(
		draftRule.recipeOptions.providerId && draftRule.recipeOptions.modelId
			? toProviderModelValue(draftRule.recipeOptions.providerId, draftRule.recipeOptions.modelId)
			: "",
	);

	function toggleRecipeInDraft(recipeId: WatchContentRecipeId): void {
		if (draftRule.recipes.includes(recipeId)) {
			draftRule.recipes = draftRule.recipes.filter((r) => r !== recipeId);
		} else {
			draftRule.recipes = [...draftRule.recipes, recipeId];
		}
	}

	function addTagMapping(): void {
		const tag = newTagMapTag.trim().replace(/^#+/, "");
		const target = sanitizeFolderPath(newTagMapFolder);
		if (!tag || !target) return;
		draftRule.moveAction.tagMappings = [
			...draftRule.moveAction.tagMappings,
			{ tag, targetFolder: target },
		];
		newTagMapTag = "";
		newTagMapFolder = "";
	}

	function removeTagMapping(idx: number): void {
		draftRule.moveAction.tagMappings = draftRule.moveAction.tagMappings.filter(
			(_, i) => i !== idx,
		);
	}

	function addAiCandidate(): void {
		const norm = sanitizeFolderPath(newAiCandidateFolder);
		if (!norm) return;
		if (!draftRule.moveAction.aiCandidateFolders.some((c) => c.toLowerCase() === norm.toLowerCase())) {
			draftRule.moveAction.aiCandidateFolders = [
				...draftRule.moveAction.aiCandidateFolders,
				norm,
			];
		}
		newAiCandidateFolder = "";
	}

	function removeAiCandidate(folder: string): void {
		draftRule.moveAction.aiCandidateFolders = draftRule.moveAction.aiCandidateFolders.filter(
			(f) => f !== folder,
		);
	}

	async function handleSave(): Promise<void> {
		if (isSaving) return;
		const srcCheck = validateMoveDestination(draftRule.sourceFolder, {
			excludedPaths,
			configDir,
		});
		if (!srcCheck.valid) {
			formError = $tStore("batchStudio.watch.validationSourceRequired");
			return;
		}

		if (draftRule.recipes.length === 0 && draftRule.moveAction.mode === "none") {
			formError = $tStore("batchStudio.watch.validationActionRequired");
			return;
		}

		if (
			draftRule.recipes.includes("frontmatter") &&
			!draftRule.recipeOptions.generateTags &&
			!draftRule.recipeOptions.generateDescription
		) {
			formError = $tStore("batchStudio.options.fmNoFieldsNotice");
			return;
		}

		if (
			draftRule.recipes.includes("custom-prompt") &&
			!draftRule.recipeOptions.customPrompt.trim()
		) {
			formError = $tStore("batchStudio.options.customPromptPlaceholder");
			return;
		}

		const loopOpts = {
			excludedPaths,
			configDir,
			disallowedSourceFolder: srcCheck.normalizedFolder,
			includeSubfolders: draftRule.includeSubfolders,
		};

		const formatFolderError = (reason?: string, emptyFallbackKey?: "batchStudio.options.moveNoTargetNotice"): string => {
			if (reason === "self-loop-folder") {
				return $tStore("batchStudio.watch.validationSelfLoop");
			}
			if (
				reason === "hidden-folder" ||
				reason === "system-folder" ||
				reason === "excluded-folder" ||
				reason === "path-traversal"
			) {
				return $tStore("batchStudio.watch.validationInvalidFolder");
			}
			return emptyFallbackKey
				? $tStore(emptyFallbackKey)
				: $tStore("batchStudio.watch.validationInvalidFolder");
		};

		if (draftRule.moveAction.mode === "fixed") {
			const destCheck = validateMoveDestination(draftRule.moveAction.fixedTargetFolder, loopOpts);
			if (!destCheck.valid) {
				formError = formatFolderError(destCheck.reason, "batchStudio.options.moveNoTargetNotice");
				return;
			}
			draftRule.moveAction.fixedTargetFolder = destCheck.normalizedFolder;
		} else if (draftRule.moveAction.mode === "by-tag") {
			if (
				draftRule.moveAction.tagMappings.length === 0 &&
				!draftRule.moveAction.fallbackFolder.trim()
			) {
				formError = $tStore("batchStudio.options.moveNoRulesNotice");
				return;
			}
			for (const mapping of draftRule.moveAction.tagMappings) {
				const check = validateMoveDestination(mapping.targetFolder, loopOpts);
				if (!check.valid) {
					formError = formatFolderError(check.reason);
					return;
				}
				mapping.targetFolder = check.normalizedFolder;
			}
		} else if (draftRule.moveAction.mode === "ai-route") {
			if (draftRule.moveAction.aiCandidateFolders.length === 0) {
				formError = $tStore("batchStudio.options.moveNoCandidatesNotice");
				return;
			}
			const normalizedCandidates: string[] = [];
			for (const cand of draftRule.moveAction.aiCandidateFolders) {
				const check = validateMoveDestination(cand, loopOpts);
				if (!check.valid) {
					formError = formatFolderError(check.reason);
					return;
				}
				normalizedCandidates.push(check.normalizedFolder);
			}
			draftRule.moveAction.aiCandidateFolders = normalizedCandidates;
		}

		if (
			(draftRule.moveAction.mode === "by-tag" || draftRule.moveAction.mode === "ai-route") &&
			draftRule.moveAction.fallbackFolder.trim()
		) {
			const fbCheck = validateMoveDestination(draftRule.moveAction.fallbackFolder, loopOpts);
			if (!fbCheck.valid) {
				formError = formatFolderError(fbCheck.reason);
				return;
			}
			draftRule.moveAction.fallbackFolder = fbCheck.normalizedFolder;
		}

		const normalizedRule: FolderWatchRule = {
			...cloneRule(draftRule),
			name: draftRule.name.trim() || srcCheck.normalizedFolder,
			sourceFolder: srcCheck.normalizedFolder,
			debounceSec: Math.max(3, Number(draftRule.debounceSec) || 15),
			intervalMin: Math.max(1, Number(draftRule.intervalMin) || 15),
			minContentLength: Math.max(0, Number(draftRule.minContentLength) || 0),
		};

		formError = null;
		isSaving = true;
		try {
			await onSave(normalizedRule);
		} finally {
			isSaving = false;
		}
	}
</script>

<div class="lumina-watch-editor">
	<div class="lumina-watch-editor__header">
		<h3>
			{editingRuleId
				? $tStore("batchStudio.watch.ruleEditorTitleEdit")
				: $tStore("batchStudio.watch.ruleEditorTitleNew")}
		</h3>
		<button type="button" class="lumina-watch-btn-ghost" disabled={isSaving} onclick={onCancel}>
			{$tStore("common.cancel")}
		</button>
	</div>

	<div class="lumina-watch-editor__grid">
		<div class="lumina-watch-field">
			<label for="lumina-watch-name">{$tStore("batchStudio.watch.ruleNameLabel")}</label>
			<input
				id="lumina-watch-name"
				type="text"
				placeholder={$tStore("batchStudio.watch.ruleNamePlaceholder")}
				bind:value={draftRule.name}
			/>
		</div>

		<div class="lumina-watch-field">
			<label for="lumina-watch-src">{$tStore("batchStudio.watch.sourceFolderLabel")}</label>
			<BatchFolderSelect
				id="lumina-watch-src"
				folders={vaultFolders}
				placeholder={$tStore("batchStudio.watch.sourceFolderPlaceholder")}
				value={draftRule.sourceFolder}
				onChange={(val) => (draftRule.sourceFolder = val)}
			/>
		</div>

		<div class="lumina-watch-field-inline">
			<label class="lumina-watch-checkbox">
				<input type="checkbox" bind:checked={draftRule.includeSubfolders} />
				<span>{$tStore("batchStudio.watch.includeSubfoldersLabel")}</span>
			</label>
			<label class="lumina-watch-checkbox">
				<input type="checkbox" bind:checked={draftRule.skipIfAlreadyHasTarget} />
				<span>{$tStore("batchStudio.target.skipExistingFm")}</span>
			</label>
		</div>

		<div class="lumina-watch-field-row">
			<div class="lumina-watch-field">
				<label for="lumina-watch-trigger">{$tStore("batchStudio.watch.triggerModeLabel")}</label>
				<select
					id="lumina-watch-trigger"
					class="dropdown lumina-watch-select"
					value={draftRule.triggerMode}
					onchange={(e) =>
						(draftRule.triggerMode = (e.currentTarget as HTMLSelectElement)
							.value as WatchTriggerMode)}
				>
					<option value="on-create">{$tStore("batchStudio.watch.triggerOnCreate")}</option>
					<option value="on-create-or-modify">
						{$tStore("batchStudio.watch.triggerOnCreateOrModify")}
					</option>
					<option value="interval">{$tStore("batchStudio.watch.triggerInterval")}</option>
				</select>
			</div>

			{#if draftRule.triggerMode === "interval"}
				<div class="lumina-watch-field is-narrow">
					<label for="lumina-watch-interval">{$tStore("batchStudio.watch.intervalMinLabel")}</label>
					<input
						id="lumina-watch-interval"
						type="number"
						min="1"
						bind:value={draftRule.intervalMin}
					/>
				</div>
			{:else}
				<div
					class="lumina-watch-field is-narrow"
					title={$tStore("batchStudio.watch.debounceSecTooltip")}
				>
					<label for="lumina-watch-debounce">{$tStore("batchStudio.watch.debounceSecLabel")}</label>
					<input
						id="lumina-watch-debounce"
						type="number"
						min="3"
						bind:value={draftRule.debounceSec}
					/>
				</div>
			{/if}

			<div class="lumina-watch-field is-narrow">
				<label for="lumina-watch-minchars">{$tStore("batchStudio.target.minCharsLabel")}</label>
				<input
					id="lumina-watch-minchars"
					type="number"
					min="0"
					step="10"
					bind:value={draftRule.minContentLength}
				/>
			</div>

			<div class="lumina-watch-field">
				<label for="lumina-watch-tagfilter">{$tStore("batchStudio.watch.tagFilterLabel")}</label>
				<input
					id="lumina-watch-tagfilter"
					type="text"
					placeholder={$tStore("batchStudio.target.tagFilterPlaceholder")}
					bind:value={draftRule.tagFilter}
				/>
			</div>
		</div>

		<!-- 실행 레시피 다중 선택 -->
		<div class="lumina-watch-field">
			<span class="lumina-watch-label">{$tStore("batchStudio.watch.recipesLabel")}</span>
			<div class="lumina-watch-chip-group">
				{#each ["frontmatter", "summary-callout", "autolink", "custom-prompt"] as rId (rId)}
					{@const typedId = rId as WatchContentRecipeId}
					<label class="lumina-watch-chip-check">
						<input
							type="checkbox"
							checked={draftRule.recipes.includes(typedId)}
							onchange={() => toggleRecipeInDraft(typedId)}
						/>
						<span>{getRecipeShortLabel(typedId)}</span>
					</label>
				{/each}
			</div>
		</div>

		{#if draftRule.recipes.some((r) => r !== "autolink") || draftRule.moveAction.mode === "ai-route"}
			<div class="lumina-watch-field">
				<label for="lumina-watch-model">{$tStore("batchStudio.options.modelLabel")}</label>
				<select
					id="lumina-watch-model"
					class="dropdown lumina-watch-select"
					value={draftModelValue}
					onchange={(e) => {
						const raw = (e.currentTarget as HTMLSelectElement).value;
						if (!raw) {
							draftRule.recipeOptions.providerId = "";
							draftRule.recipeOptions.modelId = "";
						} else {
							const parsed = parseProviderModelValue(raw);
							if (parsed) {
								draftRule.recipeOptions.providerId = parsed.providerId;
								draftRule.recipeOptions.modelId = parsed.modelId;
							}
						}
					}}
				>
					<option value="">{autoModelOptionLabel ?? $tStore("batchStudio.options.modelAutoTask")}</option>
					{#each modelOptions as opt (opt.value)}
						<option value={opt.value}>{opt.label}</option>
					{/each}
				</select>
			</div>
		{/if}

		{#if draftRule.recipes.includes("frontmatter")}
			<div class="lumina-watch-subbox">
				<div class="lumina-watch-field-inline">
					<label class="lumina-watch-checkbox">
						<input type="checkbox" bind:checked={draftRule.recipeOptions.generateTags} />
						<span>{$tStore("batchStudio.options.generateTagsLabel")}</span>
					</label>
					<label class="lumina-watch-checkbox">
						<input
							type="checkbox"
							bind:checked={draftRule.recipeOptions.generateDescription}
						/>
						<span>{$tStore("batchStudio.options.generateDescriptionLabel")}</span>
					</label>
					<label
						class="lumina-watch-checkbox"
						title={$tStore("batchStudio.options.strictVaultTagsHint")}
					>
						<input
							type="checkbox"
							disabled={!draftRule.recipeOptions.generateTags}
							checked={Boolean(draftRule.recipeOptions.strictVaultTags)}
							onchange={(e) =>
								(draftRule.recipeOptions.strictVaultTags = (
									e.currentTarget as HTMLInputElement
								).checked)}
						/>
						<span>{$tStore("batchStudio.options.strictVaultTagsLabel")}</span>
					</label>
					<select
						class="dropdown lumina-watch-select"
						value={draftRule.recipeOptions.fmMergeMode}
						onchange={(e) =>
							(draftRule.recipeOptions.fmMergeMode = (
								e.currentTarget as HTMLSelectElement
							).value as FrontmatterMergeMode)}
					>
						<option value="empty-only">{$tStore("batchStudio.options.fmModeEmptyOnly")}</option>
						<option value="merge">{$tStore("batchStudio.options.fmModeMerge")}</option>
						<option value="overwrite">{$tStore("batchStudio.options.fmModeOverwrite")}</option>
					</select>
				</div>
			</div>
		{/if}

		{#if draftRule.recipes.includes("summary-callout")}
			<div class="lumina-watch-field">
				<label for="lumina-watch-callout">{$tStore("batchStudio.options.calloutTitleLabel")}</label>
				<input
					id="lumina-watch-callout"
					type="text"
					placeholder={$tStore("batchStudio.options.calloutTitlePlaceholder")}
					bind:value={draftRule.recipeOptions.calloutTitle}
				/>
			</div>
		{/if}

		{#if draftRule.recipes.includes("custom-prompt")}
			<div class="lumina-watch-subbox">
				<textarea
					rows="3"
					placeholder={$tStore("batchStudio.options.customPromptPlaceholder")}
					bind:value={draftRule.recipeOptions.customPrompt}
				></textarea>
				<div class="lumina-watch-field-row">
					<select
						class="dropdown lumina-watch-select"
						value={draftRule.recipeOptions.customOutputMode}
						onchange={(e) =>
							(draftRule.recipeOptions.customOutputMode = (
								e.currentTarget as HTMLSelectElement
							).value as CustomOutputMode)}
					>
						<option value="frontmatter-key">{$tStore("batchStudio.options.outputFmKey")}</option>
						<option value="prepend">{$tStore("batchStudio.options.outputPrepend")}</option>
						<option value="append">{$tStore("batchStudio.options.outputAppend")}</option>
						<option value="replace">{$tStore("batchStudio.options.outputReplace")}</option>
					</select>
					{#if draftRule.recipeOptions.customOutputMode === "frontmatter-key"}
						<input
							type="text"
							placeholder={$tStore("batchStudio.options.fmKeyPlaceholder")}
							bind:value={draftRule.recipeOptions.customFrontmatterKey}
						/>
					{/if}
				</div>
			</div>
		{/if}

		<!-- 후처리 폴더 이동 설정 -->
		<div class="lumina-watch-subbox">
			<div class="lumina-watch-field-row">
				<div class="lumina-watch-field">
					<label for="lumina-watch-movemode">{$tStore("batchStudio.watch.moveActionLabel")}</label>
					<select
						id="lumina-watch-movemode"
						class="dropdown lumina-watch-select"
						value={draftRule.moveAction.mode}
						onchange={(e) =>
							(draftRule.moveAction.mode = (
								e.currentTarget as HTMLSelectElement
							).value as FolderMoveMode)}
					>
						<option value="none">{$tStore("batchStudio.watch.moveModeNone")}</option>
						<option value="fixed">{$tStore("batchStudio.options.moveModeFixed")}</option>
						<option value="by-tag">{$tStore("batchStudio.options.moveModeByTag")}</option>
						<option value="ai-route">{$tStore("batchStudio.options.moveModeAiRoute")}</option>
					</select>
				</div>

				{#if draftRule.moveAction.mode !== "none"}
					<div class="lumina-watch-field">
						<label for="lumina-watch-conflict">{$tStore("batchStudio.options.moveConflictLabel")}</label>
						<select
							id="lumina-watch-conflict"
							class="dropdown lumina-watch-select"
							value={draftRule.moveAction.conflictPolicy}
							onchange={(e) =>
								(draftRule.moveAction.conflictPolicy = (
									e.currentTarget as HTMLSelectElement
								).value as MoveConflictPolicy)}
						>
							<option value="rename-suffix">
								{$tStore("batchStudio.options.moveConflictRename")}
							</option>
							<option value="skip">{$tStore("batchStudio.options.moveConflictSkip")}</option>
						</select>
					</div>
				{/if}
			</div>

			{#if draftRule.moveAction.mode === "fixed"}
				<div class="lumina-watch-field">
					<label for="lumina-watch-fixeddest">
						{$tStore("batchStudio.options.moveTargetFolderLabel")}
					</label>
					<BatchFolderSelect
						id="lumina-watch-fixeddest"
						folders={vaultFolders}
						placeholder={$tStore("batchStudio.options.moveTargetFolderPlaceholder")}
						value={draftRule.moveAction.fixedTargetFolder}
						onChange={(val) => (draftRule.moveAction.fixedTargetFolder = val)}
					/>
				</div>
			{:else if draftRule.moveAction.mode === "by-tag"}
				<div class="lumina-watch-field">
					<span class="lumina-watch-label">
						{$tStore("batchStudio.options.moveTagMappingsLabel")}
					</span>
					<div class="lumina-watch-inline-add">
						<input
							type="text"
							placeholder={$tStore("batchStudio.options.moveTagPlaceholder")}
							bind:value={newTagMapTag}
						/>
						<BatchFolderSelect
							folders={vaultFolders}
							placeholder={$tStore("batchStudio.options.moveTargetFolderPlaceholder")}
							value={newTagMapFolder}
							onChange={(val) => (newTagMapFolder = val)}
						/>
						<button type="button" onclick={addTagMapping}>
							{$tStore("batchStudio.options.moveAddMappingBtn")}
						</button>
					</div>
					{#if draftRule.moveAction.tagMappings.length > 0}
						<div class="lumina-watch-chip-list">
							{#each draftRule.moveAction.tagMappings as mapping, idx (`${mapping.tag}-${idx}`)}
								<span class="lumina-watch-chip">
									#{mapping.tag} → {mapping.targetFolder}
									<button type="button" onclick={() => removeTagMapping(idx)}>×</button>
								</span>
							{/each}
						</div>
					{/if}
				</div>
			{:else if draftRule.moveAction.mode === "ai-route"}
				<div class="lumina-watch-field">
					<span class="lumina-watch-label">
						{$tStore("batchStudio.options.moveAiCandidatesLabel")}
					</span>
					<div class="lumina-watch-inline-add">
						<BatchFolderSelect
							folders={vaultFolders}
							placeholder={$tStore("batchStudio.options.moveAiCandidatesPlaceholder")}
							value={newAiCandidateFolder}
							onChange={(val) => (newAiCandidateFolder = val)}
							onEnter={addAiCandidate}
						/>
						<button type="button" onclick={addAiCandidate}>
							{$tStore("batchStudio.options.moveAddCandidateBtn")}
						</button>
					</div>
					{#if draftRule.moveAction.aiCandidateFolders.length > 0}
						<div class="lumina-watch-chip-list">
							{#each draftRule.moveAction.aiCandidateFolders as folder (folder)}
								<span class="lumina-watch-chip">
									{folder}
									<button type="button" onclick={() => removeAiCandidate(folder)}>×</button>
								</span>
							{/each}
						</div>
					{/if}
				</div>
			{/if}

			{#if draftRule.moveAction.mode === "by-tag" || draftRule.moveAction.mode === "ai-route"}
				<div class="lumina-watch-field">
					<label for="lumina-watch-fallback">
						{$tStore("batchStudio.options.moveFallbackFolderLabel")}
					</label>
					<BatchFolderSelect
						id="lumina-watch-fallback"
						folders={vaultFolders}
						placeholder={$tStore("batchStudio.options.moveFallbackFolderPlaceholder")}
						value={draftRule.moveAction.fallbackFolder}
						onChange={(val) => (draftRule.moveAction.fallbackFolder = val)}
					/>
				</div>
			{/if}
		</div>

		<!-- 적용 모드 -->
		<div class="lumina-watch-field">
			<label for="lumina-watch-exec">{$tStore("batchStudio.watch.executionModeLabel")}</label>
			<select
				id="lumina-watch-exec"
				class="dropdown lumina-watch-select"
				value={draftRule.executionMode}
				onchange={(e) =>
					(draftRule.executionMode = (
						e.currentTarget as HTMLSelectElement
					).value as WatchExecutionMode)}
			>
				<option value="auto-stage">{$tStore("batchStudio.watch.execAutoStage")}</option>
				<option value="auto-apply">{$tStore("batchStudio.watch.execAutoApply")}</option>
			</select>
		</div>
	</div>

	{#if formError}
		<div class="lumina-watch-error">{formError}</div>
	{/if}

	<div class="lumina-watch-editor__footer">
		<button
			type="button"
			class="mod-cta"
			disabled={isSaving}
			onclick={() => void handleSave()}
		>
			{$tStore("batchStudio.watch.saveRuleBtn")}
		</button>
	</div>
</div>

<style>
	.lumina-watch-editor {
		border: 1px solid var(--interactive-accent);
		border-radius: 8px;
		padding: 14px;
		background: var(--background-secondary);
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.lumina-watch-editor__header,
	.lumina-watch-editor__footer {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.lumina-watch-editor__header h3 {
		margin: 0;
		font-size: 14px;
	}

	.lumina-watch-editor__grid {
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.lumina-watch-field {
		display: flex;
		flex-direction: column;
		gap: 4px;
		flex: 1;
		min-width: 0;
	}

	.lumina-watch-field-row > .lumina-watch-field:not(.is-narrow) {
		flex: 1 1 140px;
		min-width: min(140px, 100%);
	}

	.lumina-watch-field.is-narrow {
		flex: 0 1 88px;
		min-width: 76px;
		max-width: 96px;
	}

	/* 직계 텍스트/숫자 입력칸만 너비를 채우고, 하위 체크박스(.lumina-watch-chip-check input)에는 영향을 주지 않음 */
	.lumina-watch-field > input:not([type="checkbox"]) {
		width: 100%;
		min-width: 0;
		box-sizing: border-box;
	}

	.lumina-watch-field label,
	.lumina-watch-label {
		font-size: 11px;
		font-weight: 600;
		color: var(--text-muted);
	}

	.lumina-watch-field-row,
	.lumina-watch-field-inline,
	.lumina-watch-inline-add {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}

	.lumina-watch-inline-add input {
		flex: 1 1 140px;
		min-width: 140px;
	}

	/* 좁은 화면에서 폴더 선택 콤보박스가 0px 근처로 찌그러지지 않도록 최소 너비 보장 */
	.lumina-watch-inline-add :global(.lumina-folder-select) {
		flex: 1.4 1 160px;
		min-width: 140px;
	}

	.lumina-watch-inline-add > button {
		flex-shrink: 0;
		white-space: nowrap;
	}

	.lumina-watch-checkbox {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		cursor: pointer;
		font-size: 12px;
	}

	.lumina-watch-chip-group,
	.lumina-watch-chip-list {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.lumina-watch-chip-check {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 4px 8px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		font-size: 12px;
		cursor: pointer;
	}

	.lumina-watch-chip {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 2px 8px;
		border-radius: 999px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		font-size: 11px;
	}

	.lumina-watch-chip button {
		border: none;
		background: transparent;
		cursor: pointer;
		padding: 0 2px;
		color: var(--text-muted);
	}

	.lumina-watch-subbox {
		padding: 10px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.lumina-watch-error {
		color: var(--text-error);
		font-size: 12px;
		font-weight: 500;
	}

	.lumina-watch-btn-ghost {
		border: none;
		background: transparent;
		color: var(--text-muted);
		cursor: pointer;
	}

	/* Obsidian 네이티브 select.dropdown의 쉐브론 아이콘(background-image)을 유지하면서 클릭 가능한 드롭다운 외형을 명확히 표시 */
	select.lumina-watch-select {
		box-sizing: border-box;
		width: 100%;
		min-width: 0;
		height: var(--input-height, 30px);
		padding-inline: 8px 28px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background-color: var(--interactive-normal);
		color: var(--text-normal);
		font-size: 12px;
		box-shadow: none;
		text-overflow: ellipsis;
		cursor: pointer;
		transition: border-color 0.15s ease, background-color 0.15s ease;
	}

	select.lumina-watch-select:hover:not(:disabled) {
		border-color: var(--background-modifier-border-hover);
		background-color: var(--interactive-hover);
	}

	select.lumina-watch-select:focus-visible {
		outline: none;
		border-color: var(--interactive-accent);
		box-shadow: 0 0 0 2px color-mix(in srgb, var(--interactive-accent) 20%, transparent);
	}

	select.lumina-watch-select:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.lumina-watch-field-inline > select.lumina-watch-select {
		width: auto;
		max-width: 100%;
		flex: 0 1 auto;
	}

	.lumina-watch-field-row > select.lumina-watch-select {
		width: auto;
		flex: 1 1 140px;
	}

	:global(body.is-mobile) select.lumina-watch-select {
		height: auto;
		min-height: 30px;
		padding-block: 4px;
		padding-inline: 8px 30px;
	}
</style>
