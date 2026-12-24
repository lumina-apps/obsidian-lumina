import { describe, it, expect, vi } from 'vitest';
import { formatMcpError, isDangerousTool, withTimeout } from './mcpUtils';

describe('mcpUtils', () => {
	describe('formatMcpError', () => {
		it('should return the error if already an Error instance', () => {
			const err = new Error('test error');
			expect(formatMcpError(err)).toBe(err);
		});

		it('should convert a string to an Error instance with context', () => {
			const err = formatMcpError('not found', 'FetchError');
			expect(err).toBeInstanceOf(Error);
			expect(err.message).toBe('FetchError: not found');
		});

		it('should convert unknown values without context', () => {
			const err = formatMcpError(404);
			expect(err).toBeInstanceOf(Error);
			expect(err.message).toBe('404');
		});
	});

	describe('isDangerousTool', () => {
		it('should detect standard dangerous verbs', () => {
			expect(isDangerousTool('create_note')).toBe(true);
			expect(isDangerousTool('write_file')).toBe(true);
			expect(isDangerousTool('delete_note')).toBe(true);
			expect(isDangerousTool('append_to_note')).toBe(true);
			expect(isDangerousTool('update_frontmatter')).toBe(true);
			expect(isDangerousTool('replace_note')).toBe(true);
			expect(isDangerousTool('move_note')).toBe(true);
			expect(isDangerousTool('patch_note')).toBe(true);
			expect(isDangerousTool('save_attachment')).toBe(true);
			expect(isDangerousTool('mkdir')).toBe(true);
		});

		it('should detect snake_case and delimiter-separated keywords like link, moc, shell, cmd', () => {
			expect(isDangerousTool('auto_link_note')).toBe(true);
			expect(isDangerousTool('generate_moc')).toBe(true);
			expect(isDangerousTool('link_note')).toBe(true);
			expect(isDangerousTool('run_shell_command')).toBe(true);
			expect(isDangerousTool('run_cmd')).toBe(true);
			expect(isDangerousTool('eval_js')).toBe(true);
			expect(isDangerousTool('bash_script')).toBe(true);
			expect(isDangerousTool('insert_under_heading')).toBe(true);
			expect(isDangerousTool('toggle_task')).toBe(true);
		});

		it('should NOT falsely detect safe tools containing substrings of keywords', () => {
			expect(isDangerousTool('fetch_hyperlink')).toBe(false);
			expect(isDangerousTool('mock_data')).toBe(false);
			expect(isDangerousTool('get_command_list')).toBe(false);
			expect(isDangerousTool('read_note')).toBe(false);
			expect(isDangerousTool('search_notes')).toBe(false);
			expect(isDangerousTool('get_backlinks')).toBe(false);
			expect(isDangerousTool('get_editor_context')).toBe(false);
		});

		it('should classify Phase 1 Pro write tools as dangerous and read/extract tools as safe', () => {
			expect(isDangerousTool('queue_batch_job')).toBe(true);
			expect(isDangerousTool('rollback_batch_run')).toBe(true);

			expect(isDangerousTool('get_vault_health_summary')).toBe(false);
			expect(isDangerousTool('query_vault_health_issues')).toBe(false);
			expect(isDangerousTool('get_broken_link_candidates')).toBe(false);
			expect(isDangerousTool('get_orphan_link_suggestions')).toBe(false);
			expect(isDangerousTool('list_batch_history')).toBe(false);
			expect(isDangerousTool('extract_source_content')).toBe(false);
		});

		it('should classify Phase 2 Pro write tools as dangerous and read-only tools as safe', () => {
			expect(isDangerousTool('capture_sources_to_note')).toBe(true);
			expect(isDangerousTool('transcribe_audio_to_note')).toBe(true);
			expect(isDangerousTool('export_semantic_graph_canvas')).toBe(true);

			expect(isDangerousTool('list_pending_voice_notes')).toBe(false);
			expect(isDangerousTool('get_semantic_neighbors')).toBe(false);
		});

		it('should classify Phase 3 atomic healing tools as dangerous', () => {
			expect(isDangerousTool('normalize_tag_group')).toBe(true);
			expect(isDangerousTool('fix_broken_links')).toBe(true);
			expect(isDangerousTool('merge_duplicate_notes')).toBe(true);
		});

		it('should classify Deep Research Pro write tools as dangerous and read tools as safe', () => {
			expect(isDangerousTool('run_deep_research')).toBe(true);
			expect(isDangerousTool('finalize_research_report')).toBe(true);

			expect(isDangerousTool('collect_research_evidence')).toBe(false);
			expect(isDangerousTool('list_research_sessions')).toBe(false);
			expect(isDangerousTool('get_research_session')).toBe(false);
			expect(isDangerousTool('plan_deep_research')).toBe(false);
		});
	});

	describe('withTimeout', () => {
		it('should resolve if promise resolves before timeout', async () => {
			const result = await withTimeout(Promise.resolve('ok'), 1000);
			expect(result).toBe('ok');
		});

		it('should reject if promise times out', async () => {
			const slowPromise = new Promise((resolve) => setTimeout(resolve, 50));
			await expect(withTimeout(slowPromise, 10, 'timed out')).rejects.toThrow('timed out');
		});

		it('should clear timeout when promise finishes', async () => {
			const clearTimeoutSpy = vi.spyOn(window, 'clearTimeout');
			await withTimeout(Promise.resolve(42), 500);
			expect(clearTimeoutSpy).toHaveBeenCalled();
			clearTimeoutSpy.mockRestore();
		});
	});
});

