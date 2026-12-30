import { Platform } from 'obsidian';
import { t } from '../../../shared/locales/helpers';
import { isProToolAllowed } from './proToolGuard';
import type { ToolName } from './toolTypes';

/** 툴 메타데이터 (ListTools 응답용) */
export interface ToolDefinition {
	name: ToolName;
	description: string;
	inputSchema: {
		type: 'object';
		properties: Record<string, unknown>;
		required?: string[];
	};
}

import type { LuminaSettings } from '../../settings/settings.types';

/**
 * 등록된 모든 툴의 메타데이터 정의를 반환합니다.
 * MCP ListTools 요청 핸들러에서 사용됩니다.
 */
export function getToolDefinitions(settings: LuminaSettings): ToolDefinition[] {
	const tools: ToolDefinition[] = [
		{
			name: 'read_active_note',
			description: t('mcpServerTools.read_active_note.desc'),
			inputSchema: { type: 'object', properties: {} },
		},
		{
			name: 'read_note',
			description: t('mcpServerTools.read_note.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					path: { type: 'string', description: t('mcpServerTools.read_note.argPath') },
					startLine: { type: 'number', description: 'Optional 1-indexed start line number to read from (inclusive).' },
					endLine: { type: 'number', description: 'Optional 1-indexed end line number to read up to (inclusive).' },
					heading: { type: 'string', description: 'Optional markdown heading (e.g. "Tasks", "## Tasks", or "Parent > Child") to read only that section including its subheadings. Cannot be combined with startLine/endLine.' },
					occurrence: { type: 'number', description: 'Optional 1-indexed occurrence when multiple headings share the same name.' },
				},
				required: ['path'],
			},
		},
		{
			name: 'create_note',
			description: t('mcpServerTools.create_note.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					path: { type: 'string', description: t('mcpServerTools.create_note.argPath') },
					content: { type: 'string', description: t('mcpServerTools.create_note.argContent') },
				},
				required: ['path', 'content'],
			},
		},
		{
			name: 'search_notes',
			description: t('mcpServerTools.search_notes.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					query: { type: 'string', description: t('mcpServerTools.search_notes.argQuery') },
					tags: { type: 'array', items: { type: 'string' }, description: 'List of tags to filter by (e.g. ["#idea", "#task"]).' }
				},
				required: [],
			},
		},
		{
			name: 'append_to_note',
			description: t('mcpServerTools.append_to_note.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					path: { type: 'string', description: t('mcpServerTools.append_to_note.argPath') },
					content: { type: 'string', description: t('mcpServerTools.append_to_note.argContent') },
				},
				required: ['path', 'content'],
			},
		},
		{
			name: 'read_daily_note',
			description: t('mcpServerTools.read_daily_note.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					date: { type: 'string', description: 'Optional target date in YYYY-MM-DD format. If omitted, today is used.' },
				},
			},
		},
		{
			name: 'read_daily_notes_range',
			description: 'Reads existing daily notes across an inclusive date range (YYYY-MM-DD). Free users can query up to 7 days; Pro users can query up to 90 days.',
			inputSchema: {
				type: 'object',
				properties: {
					startDate: { type: 'string', description: 'Inclusive start date in YYYY-MM-DD format.' },
					endDate: { type: 'string', description: 'Inclusive end date in YYYY-MM-DD format.' },
					maxCharsPerNote: { type: 'number', description: 'Optional maximum characters returned per daily note (default 4000).' },
				},
				required: ['startDate', 'endDate'],
			},
		},
		{
			name: 'append_to_daily_note',
			description: t('mcpServerTools.append_to_daily_note.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					content: { type: 'string', description: t('mcpServerTools.append_to_note.argContent') },
					date: { type: 'string', description: 'Optional target date in YYYY-MM-DD format. If omitted, today is used.' },
					heading: { type: 'string', description: 'Optional markdown heading (e.g. "Tasks" or "Notes") to insert content under. Created automatically if missing.' },
					position: { type: 'string', enum: ['end', 'start'], description: 'Optional insertion position within the heading section (default "end"). Ignored when heading is omitted.' },
				},
				required: ['content'],
			},
		},
		{
			name: 'list_notes',
			description: t('mcpServerTools.list_notes.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					path: { type: 'string', description: t('mcpServerTools.list_notes.argPath') },
					sortBy: {
						type: 'string',
						enum: ['name', 'mtime', 'ctime', 'recent'],
						description: 'Optional sort field: "name" (default), "mtime" (modified time), "ctime" (created time), or "recent" (recently opened first, falling back to mtime).',
					},
					sortOrder: {
						type: 'string',
						enum: ['asc', 'desc'],
						description: 'Optional sort direction. Defaults to "asc" for "name" and "desc" for "mtime"/"ctime".',
					},
					limit: {
						type: 'number',
						description: 'Optional maximum number of notes to return (1-1000).',
					},
					recursive: {
						type: 'boolean',
						description: 'Whether to include notes in subfolders recursively. (default: true)',
					},
				},
				required: [],
			},
		},
		{
			name: 'rag_search',
			description: t('mcpServerTools.rag_search.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					query: { type: 'string', description: t('mcpServerTools.rag_search.argQuery') },
					top_k: { type: 'number', description: t('mcpServerTools.rag_search.argTopK') },
					min_similarity: { type: 'number', description: t('mcpServerTools.rag_search.argMinSimilarity') },
					folder: {
						type: 'string',
						description: 'Optional vault folder path prefix to restrict search scope (includes subfolders, e.g. "Projects/Alpha").',
					},
					tags: {
						type: 'array',
						items: { type: 'string' },
						description: 'Optional list of tags to filter notes by (AND logic; hierarchical tags match subtags, e.g. "#project" matches "#project/alpha").',
					},
					startDate: {
						type: 'string',
						description: 'Optional inclusive start date filter in YYYY-MM-DD format (local timezone).',
					},
					endDate: {
						type: 'string',
						description: 'Optional inclusive end date filter in YYYY-MM-DD format (local timezone).',
					},
					dateField: {
						type: 'string',
						enum: ['mtime', 'ctime'],
						description: 'Optional file timestamp field for startDate/endDate filtering: "mtime" (modified time, default) or "ctime" (created time).',
					},
				},
				required: ['query'],
			},
		},
		{
			name: 'replace_note',
			description: t('mcpServerTools.replace_note.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					path: { type: 'string', description: 'Path to the note' },
					content: { type: 'string', description: 'New content to replace the old content completely' }
				},
				required: ['path', 'content']
			}
		},
		{
			name: 'patch_note',
			description: t('mcpServerTools.patch_note.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					path: { type: 'string', description: 'Path to the note.' },
					patches: {
						type: 'array',
						description: 'Preferred: list of replacements to apply atomically. All patches are applied in order and shown to the user as a single unified diff. CRITICAL: DO NOT use this tool to add backlinks or auto-link. Use the auto_link_note tool instead.',
						items: {
							type: 'object',
							properties: {
								target: { type: 'string', description: 'Exact string to find. Must match exactly including whitespace.' },
								replacement: { type: 'string', description: 'String to replace the target with.' },
								replaceAll: { type: 'boolean', description: 'Whether to replace all occurrences for this specific patch item. (default: false)' }
							},
							required: ['target', 'replacement']
						}
					},
					target: { type: 'string', description: 'Single patch: exact string to find and replace. Must match exactly including whitespace.' },
					replacement: { type: 'string', description: 'Single patch: string to replace the target with.' },
					replaceAll: { type: 'boolean', description: 'Whether to replace all occurrences of target. If false (default) and target appears multiple times, returns an error.' }
				},
				required: ['path']
			}
		},
		{
			name: 'delete_note',
			description: t('mcpServerTools.delete_note.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					path: { type: 'string', description: 'Path to the note to delete' }
				},
				required: ['path']
			}
		},
		{
			name: 'move_note',
			description: t('mcpServerTools.move_note.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					sourcePath: { type: 'string', description: 'Current path to the note' },
					targetPath: { type: 'string', description: 'New path for the note' }
				},
				required: ['sourcePath', 'targetPath']
			}
		},
		{
			name: 'get_backlinks',
			description: t('mcpServerTools.get_backlinks.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					path: { type: 'string', description: 'Path to the note' }
				},
				required: ['path']
			}
		},
		{
			name: 'update_frontmatter',
			description: t('mcpServerTools.update_frontmatter.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					path: { type: 'string', description: 'Path to the note' },
					updates: {
						type: 'object',
						description: 'Preferred for updating multiple keys in a single approval: key-value map of frontmatter properties (supports strings, numbers, booleans, arrays, objects; pass null to delete a key).',
					},
					key: { type: 'string', description: 'Single-key mode: frontmatter key to update' },
					value: { type: 'string', description: 'Single-key mode: new value for the frontmatter key (supports strings, numbers, booleans, and JSON array strings like ["tag1", "tag2"]). Pass "null" or use deleteKey to delete the key.' },
					deleteKey: { type: 'boolean', description: 'Single-key mode: if true, removes the specified frontmatter key entirely.' }
				},
				required: ['path']
			}
		},
		{
			name: 'get_note_metadata',
			description: t('mcpServerTools.get_note_metadata.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					path: { type: 'string', description: 'Path to the note' }
				},
				required: ['path']
			}
		},
		{
			name: 'list_attachments',
			description: t('mcpServerTools.list_attachments.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					path: { type: 'string', description: 'Optional path to a note to find attachments linked within it. If empty, lists all vault attachments.' }
				},
				required: []
			}
		},
		{
			name: 'save_attachment',
			description: t('mcpServerTools.save_attachment.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					path: { type: 'string', description: 'Path where to save the attachment' },
					base64Data: { type: 'string', description: 'Base64 encoded file data' }
				},
				required: ['path', 'base64Data']
			}
		},
		{
			name: 'run_shell_command',
			description: t('mcpServerTools.run_shell_command.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					command: { type: 'string', description: 'The terminal command to execute' },
					cwd: { type: 'string', description: 'Optional. Working directory for the command (must be within the vault root, relative or absolute). Defaults to vault root.' }
				},
				required: ['command']
			}
		},
		{
			name: 'list_tags',
			description: t('mcpServerTools.list_tags.desc'),
			inputSchema: {
				type: 'object',
				properties: {},
				required: []
			}
		},
		{
			name: 'create_canvas',
			description: t('mcpServerTools.create_canvas.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					path: { type: 'string', description: 'Path to create/modify the canvas file. .canvas extension is appended if missing.' },
					nodes: {
						type: 'array',
						description: 'List of canvas nodes. Each node must have type: "text", "file", or "group". id, x, y, width, height are optional.',
						items: { type: 'object' }
					},
					edges: {
						type: 'array',
						description: 'List of canvas edges connecting nodes. (optional)',
						items: { type: 'object' }
					},
					layout: {
						type: 'string',
						description: 'Layout strategy for unpositioned nodes. ("grid" | "horizontal" | "vertical")',
						enum: ['grid', 'horizontal', 'vertical']
					},
					overwrite: {
						type: 'boolean',
						description: 'Whether to overwrite if the file already exists. (default: false)'
					}
				},
				required: ['path', 'nodes']
			}
		},
		{
			name: 'generate_moc',
			description: t('mcpServerTools.generate_moc.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					title: {
						type: 'string',
						description: 'Title of the MOC note (used as the H1 heading).',
					},
					outputPath: {
						type: 'string',
						description: 'Vault-relative path for the MOC file (e.g. "Project MOC" or "Maps/Project MOC"). .md is appended automatically if missing.',
					},
					folder: {
						type: 'string',
						description: 'Collect notes from this folder path (optional). Can be combined with tags.',
					},
					tags: {
						type: 'array',
						items: { type: 'string' },
						description: 'Collect notes that have ALL of these tags (optional, e.g. ["#project", "#active"]).',
					},
					files: {
						type: 'array',
						items: { type: 'string' },
						description: 'Explicit list of note paths to include. When provided, folder and tags are ignored.',
					},
					groupBy: {
						type: 'string',
						enum: ['folder', 'tag', 'none'],
						description: 'Grouping strategy for MOC sections. "folder" groups by top-level folder, "tag" groups by first tag, "none" is a flat list. (default: "none")',
					},
					overwrite: {
						type: 'boolean',
						description: 'Overwrite the file if it already exists. (default: false)',
					},
				},
				required: ['title', 'outputPath'],
			},
		},
		{
			name: 'auto_link_note',
			description: t('mcpServerTools.auto_link_note.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					path: { type: 'string', description: 'Path to the note to auto-link' }
				},
				required: ['path']
			}
		},
		{
			name: 'query_metadata',
			description: t('mcpServerTools.query_metadata.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					folder: { type: 'string', description: 'Optional folder path to restrict search' },
					tags: { type: 'array', items: { type: 'string' }, description: 'Optional list of tags. Notes must contain ALL these tags.' },
					filters: {
						type: 'array',
						description: "Optional frontmatter filters. e.g. status == 'active'",
						items: {
							type: 'object',
							properties: {
								key: { type: 'string' },
								operator: { type: 'string', enum: ['==', '!=', '>', '<', '>=', '<=', 'contains', 'not_contains'] },
								value: { type: 'string', description: "Value to compare against. Use string 'true'/'false' for booleans." }
							},
							required: ['key', 'operator', 'value']
						}
					},
					sort: {
						type: 'object',
						properties: {
							key: { type: 'string', description: "Frontmatter key to sort by, or 'ctime'/'mtime'/'basename'" },
							dir: { type: 'string', enum: ['asc', 'desc'] }
						}
					},
					returnFields: {
						type: 'array',
						items: { type: 'string' },
						description: "Frontmatter keys to include as columns in the returned markdown table. 'File' is always included."
					},
					limit: { type: 'number', description: 'Max results to return (default: 50)' }
				}
			}
		},
		{
			name: 'show_notice',
			description: t('mcpServerTools.show_notice.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					message: { type: 'string', description: t('mcpServerTools.show_notice.argMessage') },
					duration: { type: 'number', description: t('mcpServerTools.show_notice.argDuration') },
				},
				required: ['message'],
			},
		},
		{
			name: 'open_note',
			description: t('mcpServerTools.open_note.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					path: { type: 'string', description: 'Path to the file to open in editor.' },
					newTab: { type: 'boolean', description: 'Whether to open in a new tab. If false, opens in the active/current leaf. (default: false)' },
				},
				required: ['path'],
			},
		},
		{
			name: 'grep_search',
			description: t('mcpServerTools.grep_search.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					query: { type: 'string', description: 'Text or regex pattern to search for across files.' },
					isRegex: { type: 'boolean', description: 'Whether query should be treated as a regular expression. (default: false)' },
					caseInsensitive: { type: 'boolean', description: 'Whether the search is case-insensitive. (default: true)' },
					path: { type: 'string', description: 'Optional directory path to restrict the search to.' },
					maxResults: { type: 'number', description: 'Maximum number of matching lines to return. (default: 50)' },
				},
				required: ['query'],
			},
		},
		{
			name: 'glob_files',
			description: t('mcpServerTools.glob_files.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					pattern: { type: 'string', description: 'Glob pattern to match file paths against (e.g. "**/*.md", "Projects/**/*.ts").' },
					path: { type: 'string', description: 'Optional base folder to restrict search scope.' },
					maxResults: { type: 'number', description: 'Maximum number of file paths to return. (default: 100)' },
				},
				required: ['pattern'],
			},
		},
		{
			name: 'list_folders',
			description: t('mcpServerTools.list_folders.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					folderPath: { type: 'string', description: 'Optional parent folder path to list subfolders from. If empty, lists top-level vault folders.' },
					recursive: { type: 'boolean', description: 'Whether to list subfolders recursively. (default: false)' },
				},
				required: [],
			},
		},
		{
			name: 'get_outgoing_links',
			description: t('mcpServerTools.get_outgoing_links.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					path: { type: 'string', description: 'Path to the note to get outgoing links and embeds from.' },
				},
				required: ['path'],
			},
		},
		{
			name: 'list_tasks',
			description: t('mcpServerTools.list_tasks.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					path: { type: 'string', description: 'Optional specific note or folder path to gather tasks from. If omitted, searches across the vault.' },
					completed: { type: 'boolean', description: 'Optional filter: true for completed tasks only (- [x]), false for uncompleted tasks only (- [ ]), omitted for both.' },
					maxResults: { type: 'number', description: 'Maximum number of tasks to return. (default: 100)' },
				},
				required: [],
			},
		},
		{
			name: 'insert_under_heading',
			description: t('mcpServerTools.insert_under_heading.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					path: { type: 'string', description: 'Path to the note' },
					heading: { type: 'string', description: 'Target markdown heading (e.g. "Tasks", "## Tasks", or "Parent > Child").' },
					content: { type: 'string', description: 'Markdown content to insert under the heading or replace its body with.' },
					position: {
						type: 'string',
						enum: ['end', 'start', 'replace'],
						description: 'Where to place content relative to the heading section: "end" (default, appends at end of section), "start" (right below heading), or "replace" (replaces section body).',
					},
					occurrence: { type: 'number', description: 'Optional 1-indexed occurrence when multiple headings share the same name.' },
					createIfMissing: { type: 'boolean', description: 'If true and the heading does not exist, appends a new heading section at the end of the note. (default: false)' },
					headingLevel: { type: 'number', description: 'Heading level (1-6, default: 2) when createIfMissing creates a new section.' },
				},
				required: ['path', 'heading', 'content'],
			},
		},
		{
			name: 'toggle_task',
			description: t('mcpServerTools.toggle_task.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					path: { type: 'string', description: 'Path to the note containing the task.' },
					line: { type: 'number', description: '1-indexed line number of the markdown task checkbox (as returned by list_tasks).' },
					completed: { type: 'boolean', description: 'Optional explicit target state: true for [x], false for [ ]. If omitted, toggles the current state.' },
					expectedText: { type: 'string', description: 'Optional substring guard to verify the task line text matches before modifying.' },
				},
				required: ['path', 'line'],
			},
		},
		{
			name: 'get_editor_context',
			description: t('mcpServerTools.get_editor_context.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					includeRecentFiles: { type: 'boolean', description: 'Whether to include recently opened vault files. (default: true)' },
					maxSelectionChars: { type: 'number', description: 'Maximum length of selected text to return (100-20000, default: 4000).' },
				},
				required: [],
			},
		},
		{
			name: 'get_vault_health_summary',
			description: t('mcpServerTools.get_vault_health_summary.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					rescan: {
						type: 'boolean',
						description: 'If true, runs a fresh local vault health scan instead of reading the cached report. (default: false)',
					},
				},
				required: [],
			},
		},
		{
			name: 'query_vault_health_issues',
			description: t('mcpServerTools.query_vault_health_issues.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					category: {
						type: 'string',
						enum: ['broken_links', 'duplicates', 'orphans', 'tag_fragments', 'missing_frontmatter', 'stale_tasks'],
						description: 'Health issue category to query.',
					},
					search: { type: 'string', description: 'Optional case-insensitive substring filter against paths, links, or tags.' },
					folder: { type: 'string', description: 'Optional folder prefix filter.' },
					sortBy: { type: 'string', description: 'Optional sort field (e.g., count, similarity, mtime, size, ageDays, pendingTaskCount, totalOccurrences, targetLink, path).' },
					sortOrder: { type: 'string', enum: ['asc', 'desc'], description: 'Sort direction (default: "desc").' },
					limit: { type: 'number', description: 'Maximum items to return (1-100, default: 20).' },
					offset: { type: 'number', description: 'Zero-based pagination offset (default: 0).' },
				},
				required: ['category'],
			},
		},
		{
			name: 'get_broken_link_candidates',
			description: t('mcpServerTools.get_broken_link_candidates.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					targetLinks: {
						type: 'array',
						items: { type: 'string' },
						description: 'List of broken wikilink target strings to match against vault notes (1-20 items).',
					},
					maxCandidates: { type: 'number', description: 'Maximum replacement candidates per broken link (1-10, default: 3).' },
				},
				required: ['targetLinks'],
			},
		},
		{
			name: 'get_orphan_link_suggestions',
			description: t('mcpServerTools.get_orphan_link_suggestions.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					path: { type: 'string', description: 'Vault-relative path to the orphan note.' },
					topK: { type: 'number', description: 'Maximum number of suggested notes to return (1-20, default: 5).' },
				},
				required: ['path'],
			},
		},
		{
			name: 'queue_batch_job',
			description: t('mcpServerTools.queue_batch_job.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					paths: {
						type: 'array',
						items: { type: 'string' },
						description: 'Vault-relative markdown note paths to queue in Batch Studio (1-500 paths).',
					},
					recipeId: {
						type: 'string',
						enum: ['frontmatter', 'autolink', 'summary-callout', 'custom-prompt', 'folder-move'],
						description: 'Batch Studio recipe to configure.',
					},
					customPrompt: { type: 'string', description: 'Required when recipeId is "custom-prompt".' },
					customOutputMode: {
						type: 'string',
						enum: ['frontmatter-key', 'prepend', 'append', 'replace'],
						description: 'Optional output mode for custom-prompt recipe.',
					},
					customFrontmatterKey: { type: 'string', description: 'Optional frontmatter key when customOutputMode is "frontmatter-key".' },
					openView: { type: 'boolean', description: 'Whether to open/focus Batch Studio view after queueing. (default: true)' },
				},
				required: ['paths', 'recipeId'],
			},
		},
		{
			name: 'list_batch_history',
			description: t('mcpServerTools.list_batch_history.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					limit: { type: 'number', description: 'Maximum history entries to return (1-30, default: 20).' },
					source: {
						type: 'string',
						enum: ['all', 'manual', 'watch', 'orphan', 'health'],
						description: 'Filter history entries by origin (default: "all").',
					},
					includeRolledBack: { type: 'boolean', description: 'Whether to include entries already rolled back. (default: true)' },
				},
				required: [],
			},
		},
		{
			name: 'rollback_batch_run',
			description: t('mcpServerTools.rollback_batch_run.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					historyId: { type: 'string', description: 'History entry ID returned by list_batch_history.' },
					dryRun: { type: 'boolean', description: 'If true, previews restore actions without modifying any files. (default: false)' },
				},
				required: ['historyId'],
			},
		},
		{
			name: 'extract_source_content',
			description: t('mcpServerTools.extract_source_content.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					source: { type: 'string', description: 'HTTP/HTTPS URL (YouTube video, YouTube playlist, or web page) or vault-relative document path (.pdf, .docx, .epub, .pptx).' },
					startPage: { type: 'number', description: 'Optional 1-indexed start page for PDF documents.' },
					endPage: { type: 'number', description: 'Optional 1-indexed end page for PDF documents.' },
					maxChars: { type: 'number', description: 'Maximum characters of extracted text to return (100-80000, default: read limit).' },
					includeTimestamps: { type: 'boolean', description: 'For YouTube transcripts, whether to include [MM:SS] timestamps. (default: true)' },
				},
				required: ['source'],
			},
		},
		{
			name: 'capture_sources_to_note',
			description: t('mcpServerTools.capture_sources_to_note.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					sources: {
						type: 'array',
						items: { type: 'string' },
						description: 'List of 1-10 HTTP/HTTPS URLs (YouTube videos or web pages) and/or vault document paths (.pdf, .docx, .epub, .pptx).',
					},
					templateId: {
						type: 'string',
						enum: ['clipping', 'summary', 'lecture', 'paper', 'comparison', 'action-items', 'atomic', 'custom'],
						description: 'Output note template preset (default: user preference or "summary").',
					},
					customTemplatePath: { type: 'string', description: 'Vault-relative markdown template path (used when templateId is "custom").' },
					targetFolder: { type: 'string', description: 'Vault folder path to save the synthesized note into.' },
					title: { type: 'string', description: 'Optional explicit title override for the generated note.' },
					instruction: { type: 'string', description: 'Optional focus or synthesis instruction (max 2000 chars).' },
					autoWikiLink: { type: 'boolean', description: 'Whether to apply deterministic wikilinks and related note links. (default: user preference)' },
					dryRun: { type: 'boolean', description: 'If true, returns synthesized frontmatter and markdown without creating a file. (default: false)' },
				},
				required: ['sources'],
			},
		},
		{
			name: 'transcribe_audio_to_note',
			description: t('mcpServerTools.transcribe_audio_to_note.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					audioPath: { type: 'string', description: 'Vault-relative path to an audio file (.m4a, .mp3, .wav, .ogg, .webm, .mp4, .flac, .aac).' },
					outputMode: {
						type: 'string',
						enum: ['formatted_note', 'raw_transcript'],
						description: '"formatted_note" (default) formats transcript with template + auto-wikilinks and saves a note; "raw_transcript" returns raw STT text/segments only.',
					},
					templateId: {
						type: 'string',
						enum: ['clean', 'daily-journal', 'meeting', 'verbatim', 'custom'],
						description: 'Voice note formatting template (default: user preference or "clean").',
					},
					targetFolder: { type: 'string', description: 'Optional vault folder path for the created note (when outputMode is "formatted_note").' },
					title: { type: 'string', description: 'Optional title for the created note (defaults to audio filename).' },
					dryRun: { type: 'boolean', description: 'If true, returns the generated markdown without creating a file. (default: false)' },
				},
				required: ['audioPath'],
			},
		},
		{
			name: 'list_pending_voice_notes',
			description: t('mcpServerTools.list_pending_voice_notes.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					folder: { type: 'string', description: 'Optional folder prefix to restrict note scanning.' },
					status: {
						type: 'string',
						enum: ['all', 'ready', 'waiting-audio'],
						description: 'Filter by audio availability status (default: "all").',
					},
					limit: { type: 'number', description: 'Maximum pending voice items to return (1-100, default: 50).' },
				},
				required: [],
			},
		},
		{
			name: 'get_semantic_neighbors',
			description: t('mcpServerTools.get_semantic_neighbors.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					path: { type: 'string', description: 'Vault-relative path to the source markdown note.' },
					topK: { type: 'number', description: 'Maximum neighbors to return (1-50, default: 10).' },
					minSimilarity: { type: 'number', description: 'Minimum cosine similarity threshold 0-1 (default: 0.35).' },
					onlyUnlinked: { type: 'boolean', description: 'If true, returns only semantically similar notes that have no direct wikilink in either direction. (default: false)' },
					includeSnippets: { type: 'boolean', description: 'Whether to include brief content snippets. (default: true)' },
				},
				required: ['path'],
			},
		},
		{
			name: 'export_semantic_graph_canvas',
			description: t('mcpServerTools.export_semantic_graph_canvas.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					outputPath: { type: 'string', description: 'Vault-relative path for the .canvas file (.canvas extension appended if missing).' },
					mode: {
						type: 'string',
						enum: ['local', 'global'],
						description: 'Graph scope: "local" (default, centered on focusPath) or "global" (entire indexed vault).',
					},
					focusPath: { type: 'string', description: 'Vault-relative note path required when mode is "local".' },
					localDepth: { type: 'number', description: 'Hop depth for local graph (1-3, default: 2).' },
					minSimilarity: { type: 'number', description: 'Minimum cosine similarity for edges (0.1-0.99, default: 0.5).' },
					maxK: { type: 'number', description: 'Maximum edges per node (1-15, default: 5).' },
					showSimilarityLabel: { type: 'boolean', description: 'Whether to display similarity labels on canvas edges. (default: true)' },
					showGroups: { type: 'boolean', description: 'Whether to group nodes by top-level folder. (default: false)' },
					overwrite: { type: 'boolean', description: 'Whether to overwrite an existing .canvas file. (default: false)' },
					dryRun: { type: 'boolean', description: 'If true, computes graph and returns node/edge counts without writing a file. (default: false)' },
				},
				required: ['outputPath'],
			},
		},
		{
			name: 'normalize_tag_group',
			description: t('mcpServerTools.normalize_tag_group.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					mode: {
						type: 'string',
						enum: ['preview', 'apply'],
						description: '2-step workflow: "preview" (default) computes diffs and returns a proposalId; "apply" requests user modal approval and writes changes with rollback snapshot.',
					},
					proposalId: { type: 'string', description: 'Required when mode is "apply": proposal ID returned by preview.' },
					canonicalKey: { type: 'string', description: 'For preview: canonicalKey from query_vault_health_issues(tag_fragments).' },
					targetTag: { type: 'string', description: 'Target canonical tag name (without or with #). Optional with canonicalKey; required with variantTags.' },
					variantTags: {
						type: 'array',
						items: { type: 'string' },
						description: 'Explicit mode (when canonicalKey is omitted): list of tag variants to normalize.',
					},
					paths: {
						type: 'array',
						items: { type: 'string' },
						description: 'Explicit mode (when canonicalKey is omitted): vault note paths to update (1-200).',
					},
				},
				required: [],
			},
		},
		{
			name: 'fix_broken_links',
			description: t('mcpServerTools.fix_broken_links.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					mode: {
						type: 'string',
						enum: ['preview', 'apply'],
						description: '2-step workflow: "preview" (default) computes diffs and returns a proposalId; "apply" requests user modal approval and writes changes with rollback snapshot.',
					},
					proposalId: { type: 'string', description: 'Required when mode is "apply": proposal ID returned by preview.' },
					fixes: {
						type: 'array',
						description: 'Required when mode is "preview": 1-30 broken link replacement mappings.',
						items: {
							type: 'object',
							properties: {
								targetLink: { type: 'string', description: 'Broken wikilink target string to replace.' },
								replacementPath: { type: 'string', description: 'Vault-relative path to the existing replacement note.' },
								sourcePaths: {
									type: 'array',
									items: { type: 'string' },
									description: 'Optional source note paths containing the broken link (falls back to cached health report if omitted).',
								},
							},
							required: ['targetLink', 'replacementPath'],
						},
					},
				},
				required: [],
			},
		},
		{
			name: 'merge_duplicate_notes',
			description: t('mcpServerTools.merge_duplicate_notes.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					mode: {
						type: 'string',
						enum: ['preview', 'apply'],
						description: '2-step workflow: "preview" (default) proposes merged content & backlink impact and returns a proposalId; "apply" requests user modal approval and executes the atomic 3-step merge.',
					},
					proposalId: { type: 'string', description: 'Required when mode is "apply": proposal ID returned by preview.' },
					keepPath: { type: 'string', description: 'Required when mode is "preview": vault path of the note to keep.' },
					archivePath: { type: 'string', description: 'Required when mode is "preview": vault path of the duplicate note to absorb and archive/trash.' },
					cleanupMode: {
						type: 'string',
						enum: ['archive', 'trash'],
						description: 'How to handle archivePath after merge: "archive" (default) moves to archiveFolder; "trash" moves to Obsidian Trash.',
					},
					archiveFolder: { type: 'string', description: 'Optional archive folder when cleanupMode is "archive" (default: "Archive/Duplicates").' },
					preserveContextAlias: { type: 'boolean', description: 'Whether to preserve absorbed note context as alias during backlink redirection. (default: false)' },
				},
				required: [],
			},
		},
		{
			name: 'collect_research_evidence',
			description: t('mcpServerTools.collect_research_evidence.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					topic: { type: 'string', description: 'Research topic or question (max 1000 chars).' },
					scope: {
						type: 'string',
						enum: ['vault', 'vault-web', 'web'],
						description: 'Evidence source scope (default: user preference or "vault").',
					},
					subQuestions: {
						type: 'array',
						items: { type: 'string' },
						description: 'Optional sub-questions (1-8). When provided, skips the planner LLM call (0-LLM retrieval when rounds=1 and gapAnalysis=false).',
					},
					rounds: { type: 'number', description: 'Number of collection rounds (1-3, default: 1).' },
					gapAnalysis: { type: 'boolean', description: 'Whether to run LLM gap analysis after collection (default: true when rounds > 1, otherwise false).' },
					depth: {
						type: 'string',
						enum: ['quick', 'standard', 'deep'],
						description: 'Source budget preset for vault/web caps and full web extraction (default: "standard").',
					},
					templateId: {
						type: 'string',
						enum: ['briefing', 'comprehensive', 'comparison', 'literature-review', 'decision-memo', 'custom'],
						description: 'Optional template used to guide planning and gap analysis.',
					},
					customTemplatePath: { type: 'string', description: 'Vault-relative markdown template path (when templateId is "custom").' },
					customInstructions: { type: 'string', description: 'Optional focus/constraint instructions (max 2000 chars).' },
					folderPath: { type: 'string', description: 'Optional vault folder prefix to restrict vault evidence search.' },
					allowedPaths: {
						type: 'array',
						items: { type: 'string' },
						description: 'Optional explicit allowlist of vault-relative paths for vault evidence search.',
					},
					includeContent: {
						type: 'string',
						enum: ['snippet', 'full'],
						description: 'Whether to return short snippets only or truncated full evidence text (default: "snippet").',
					},
					maxChars: { type: 'number', description: 'Maximum total characters for evidence content (1000-80000, default: read limit).' },
					maxDurationMs: { type: 'number', description: 'Optional time budget in ms (10000-600000; defaults to 45000 on remote MCP connections).' },
				},
				required: ['topic'],
			},
		},
		{
			name: 'finalize_research_report',
			description: t('mcpServerTools.finalize_research_report.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					sessionId: { type: 'string', description: 'Research session ID from collect_research_evidence or list_research_sessions.' },
					draftMarkdown: { type: 'string', description: 'Report draft markdown using exact inline [E1], [E2] citations matching the session evidence IDs.' },
					title: { type: 'string', description: 'Optional report title override.' },
					templateId: {
						type: 'string',
						enum: ['briefing', 'comprehensive', 'comparison', 'literature-review', 'decision-memo', 'custom'],
						description: 'Optional template override (defaults to the session template).',
					},
					customTemplatePath: { type: 'string', description: 'Vault-relative markdown template path (when templateId is "custom").' },
					targetFolder: { type: 'string', description: 'Vault folder path to save the verified report note into.' },
					selectedEvidenceIds: {
						type: 'array',
						items: { type: 'string' },
						description: 'Optional subset of evidence IDs allowed for citation verification.',
					},
					conflicts: {
						type: 'array',
						description: 'Optional conflict callout items ({ claimA, sourceA, claimB, sourceB, summary }).',
						items: {
							type: 'object',
							properties: {
								claimA: { type: 'string' },
								sourceA: { type: 'string' },
								claimB: { type: 'string' },
								sourceB: { type: 'string' },
								summary: { type: 'string' },
							},
							required: ['claimA', 'sourceA', 'claimB', 'sourceB', 'summary'],
						},
					},
					knowledgeGaps: {
						type: 'array',
						items: { type: 'string' },
						description: 'Optional list of remaining knowledge gaps to render as a callout.',
					},
					dryRun: { type: 'boolean', description: 'If true, returns verified markdown without saving a file. (default: false)' },
				},
				required: ['sessionId', 'draftMarkdown'],
			},
		},
		{
			name: 'run_deep_research',
			description: t('mcpServerTools.run_deep_research.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					topic: { type: 'string', description: 'Research topic or question (max 1000 chars).' },
					scope: {
						type: 'string',
						enum: ['vault', 'vault-web', 'web'],
						description: 'Evidence source scope (default: user preference or "vault").',
					},
					depth: {
						type: 'string',
						enum: ['quick', 'standard', 'deep'],
						description: 'Research depth preset. Defaults to "quick" on remote MCP clients (timeout-safe) and "standard" in local built-in chat.',
					},
					templateId: {
						type: 'string',
						enum: ['briefing', 'comprehensive', 'comparison', 'literature-review', 'decision-memo', 'custom'],
						description: 'Report template preset (default: user preference or "briefing").',
					},
					customTemplatePath: { type: 'string', description: 'Vault-relative markdown template path (when templateId is "custom").' },
					customInstructions: { type: 'string', description: 'Optional focus/audience/length instructions (max 2000 chars).' },
					targetFolder: { type: 'string', description: 'Vault folder path to save the report note into.' },
					folderPath: { type: 'string', description: 'Optional vault folder prefix to restrict vault evidence search.' },
					allowedPaths: {
						type: 'array',
						items: { type: 'string' },
						description: 'Optional explicit allowlist of vault-relative paths for vault evidence search.',
					},
					maxDurationMs: { type: 'number', description: 'Optional time budget in ms (10000-600000). Defaults to 45000 on remote MCP clients; when reached, stops collecting and partially synthesizes with partial=true.' },
					dryRun: { type: 'boolean', description: 'If true, returns verified markdown without saving a file. (default: false)' },
				},
				required: ['topic'],
			},
		},
		{
			name: 'list_research_sessions',
			description: t('mcpServerTools.list_research_sessions.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					origin: {
						type: 'string',
						enum: ['all', 'ui', 'mcp'],
						description: 'Filter sessions by origin (default: "all").',
					},
					limit: { type: 'number', description: 'Maximum sessions to return (1-20, default: 10).' },
				},
				required: [],
			},
		},
		{
			name: 'get_research_session',
			description: t('mcpServerTools.get_research_session.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					sessionId: { type: 'string', description: 'Research session ID returned by list_research_sessions, collect_research_evidence, or run_deep_research.' },
					includeContent: {
						type: 'string',
						enum: ['snippet', 'full'],
						description: 'Whether to return short snippets or truncated full evidence text (default: "snippet").',
					},
					maxChars: { type: 'number', description: 'Maximum characters for evidence/draft text (1000-80000, default: read limit).' },
					includeDraftMarkdown: { type: 'boolean', description: 'Whether to include the full draft markdown (truncated by maxChars). (default: false)' },
				},
				required: ['sessionId'],
			},
		},
		{
			name: 'plan_deep_research',
			description: t('mcpServerTools.plan_deep_research.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					topic: { type: 'string', description: 'Research topic or question (max 1000 chars).' },
					scope: {
						type: 'string',
						enum: ['vault', 'vault-web', 'web'],
						description: 'Evidence source scope (default: user preference or "vault").',
					},
					depth: {
						type: 'string',
						enum: ['quick', 'standard', 'deep'],
						description: 'Research depth preset used for sub-question limit and call estimates (default: "standard").',
					},
					templateId: {
						type: 'string',
						enum: ['briefing', 'comprehensive', 'comparison', 'literature-review', 'decision-memo', 'custom'],
						description: 'Report template preset (default: user preference or "briefing").',
					},
					customTemplatePath: { type: 'string', description: 'Vault-relative markdown template path (when templateId is "custom").' },
					customInstructions: { type: 'string', description: 'Optional focus/constraint instructions (max 2000 chars).' },
					folderPath: { type: 'string', description: 'Optional vault folder prefix for vault preflight check.' },
					allowedPaths: {
						type: 'array',
						items: { type: 'string' },
						description: 'Optional explicit allowlist of vault-relative paths for vault preflight check.',
					},
					openView: { type: 'boolean', description: 'If true and Deep Research Studio is idle, loads the plan into Studio and opens the tab. (default: false)' },
				},
				required: ['topic'],
			},
		},
		{
			name: 'run_daily_briefing',
			description: 'Generates an AI Morning Briefing or Evening Wrap-up from recent daily notes, tasks, optional long-term memory, and recently modified vault notes. (Pro only)',
			inputSchema: {
				type: 'object',
				properties: {
					mode: { type: 'string', enum: ['morning', 'evening'], description: 'Briefing mode: "morning" or "evening" (default: "morning").' },
					date: { type: 'string', description: 'Optional target date in YYYY-MM-DD format. Defaults to today.' },
					applyToNote: { type: 'boolean', description: 'If true, proposes inserting the briefing into the daily note via HITL approval (default: false).' },
				},
				required: ['mode'],
			},
		},
		{
			name: 'run_periodic_rollup',
			description: 'Generates a structured weekly/monthly AI retrospective with [[wikilink]] citations and optional AI Memory candidates across a date range. (Pro only)',
			inputSchema: {
				type: 'object',
				properties: {
					startDate: { type: 'string', description: 'Inclusive start date in YYYY-MM-DD format.' },
					endDate: { type: 'string', description: 'Inclusive end date in YYYY-MM-DD format.' },
					period: {
						type: 'string',
						enum: ['weekly', 'monthly', 'custom'],
						description: 'Optional rollup period type ("weekly", "monthly", or "custom") for note title and Periodic Notes folder fallback. Auto-inferred from the date range if omitted.',
					},
					saveToVault: { type: 'boolean', description: 'If true, proposes saving the generated rollup note via HITL approval (default: false).' },
				},
				required: ['startDate', 'endDate'],
			},
		},
	];

	const shellEnabled = Boolean(settings.mcp?.serverEnableShellCommands) && Platform.isDesktop;

	return tools.filter((tool) => {
		if (!shellEnabled && tool.name === 'run_shell_command') {
			return false;
		}
		return isProToolAllowed(tool.name);
	});
}