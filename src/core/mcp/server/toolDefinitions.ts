import { Platform } from 'obsidian';
import { t } from '../../../shared/locales/helpers';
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
			name: 'append_to_daily_note',
			description: t('mcpServerTools.append_to_daily_note.desc'),
			inputSchema: {
				type: 'object',
				properties: {
					content: { type: 'string', description: t('mcpServerTools.append_to_daily_note.argContent') },
					date: { type: 'string', description: 'Optional target date in YYYY-MM-DD format. If omitted, today is used.' },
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
	];

	if (!settings.mcp?.serverEnableShellCommands || !Platform.isDesktop) {
		return tools.filter((t) => t.name !== 'run_shell_command');
	}

	return tools;
}