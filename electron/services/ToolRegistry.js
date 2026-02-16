import path from 'path';
import fs from 'fs';
import { glob, globSync } from 'glob';
import ShadowManager from './ShadowManager.js';
import SemanticIndex from './SemanticIndex.js';
import ShellService from './ShellService.js';
import McpService from './McpService.js';
import WebSearchService from './WebSearchService.js';
import PermissionService from './PermissionService.js';
import LintService from './LintService.js';
import SessionStore from './SessionStore.js';
import { spawn } from 'child_process';
import PdfService from './PdfService.js';
import LLMService from './LLMService.js';
import { rgPath as vscodeRgPath } from '@vscode/ripgrep';

class ToolRegistry {
    constructor() {
        this.tools = {};
        this.registerCoreTools();
    }

    _assertInsideWorkspace(resolvedPath, workspacePath) {
        if (!workspacePath) throw new Error('No workspace selected. Please open a folder first.');
        if (!resolvedPath) throw new Error('Invalid path.');

        const normalizedResolved = path.resolve(resolvedPath);
        const normalizedWorkspace = path.resolve(workspacePath);
        const sep = path.sep;

        // Windows filesystems are case-insensitive; normalize for prefix checks.
        const resolvedCmp = process.platform === 'win32' ? normalizedResolved.toLowerCase() : normalizedResolved;
        const workspaceCmp = process.platform === 'win32' ? normalizedWorkspace.toLowerCase() : normalizedWorkspace;

        // Must start with workspace path + separator OR be exactly the workspace path
        if (!resolvedCmp.startsWith(workspaceCmp + sep) && resolvedCmp !== workspaceCmp) {
            throw new Error(`Path "${resolvedPath}" is outside workspace "${workspacePath}". Access denied.`);
        }
        return normalizedResolved;
    }

    registerCoreTools() {
        // --- 0. CreatePlan (internal, used by Plan mode UI) ---
        this.register('CreatePlan', {
            description: 'Create a structured plan.',
            sideEffect: false,
            parameters: {
                type: 'object',
                properties: {
                    title: { type: 'string' },
                    steps: { type: 'array', items: { type: 'string' } }
                },
                required: ['title', 'steps']
            },
            handler: async ({ title, steps }) => {
                // Return __INTERRUPT__ to pause the Agent loop and wait for user approval.
                // Similar to AskQuestion, the loop will emit llm:plan and llm:done,
                // then halt until the user sends Approve/Reject.
                return { __INTERRUPT__: true, output: { title, steps } };
            }
        });

        // --- 1. Read ---
        this.register('Read', {
            description: 'Reads a file from the local filesystem. Supports text, images (jpeg/png/gif/webp), and PDF.',
            sideEffect: false,
            parameters: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: 'Absolute path to the file' },
                    offset: { type: 'number', description: 'Line number to start from (1-indexed, negative = from end)' },
                    limit: { type: 'number', description: 'Number of lines to read' }
                },
                required: ['path']
            },
            handler: async ({ path: filePath, offset = 1, limit }, context) => {
                try {
                    const ws = context?.workspacePath;
                    if (!ws) return { success: false, error: 'Error: No workspace selected. Please open a folder first.' };
                    let resolvedPath = path.isAbsolute(filePath) ? filePath : path.resolve(ws, filePath);
                    resolvedPath = this._assertInsideWorkspace(resolvedPath, ws);

                    // Check if image
                    const ext = path.extname(resolvedPath).toLowerCase();
                    if (['.png', '.jpg', '.jpeg', '.gif', '.webp'].includes(ext)) {
                        const size = fs.statSync(resolvedPath).size;
                        // Best-effort width/height without extra deps.
                        const buf = fs.readFileSync(resolvedPath);
                        const metadata = { width: 'unknown', height: 'unknown', format: ext.substring(1), bytes: size };
                        try {
                            // PNG: IHDR at offset 16
                            if (ext === '.png' && buf.length >= 24 && buf.toString('ascii', 12, 16) === 'IHDR') {
                                metadata.width = buf.readUInt32BE(16);
                                metadata.height = buf.readUInt32BE(20);
                            }
                            // JPEG: scan for SOF0/SOF2
                            if ((ext === '.jpg' || ext === '.jpeg') && buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
                                let i = 2;
                                while (i + 9 < buf.length) {
                                    if (buf[i] !== 0xff) { i++; continue; }
                                    const marker = buf[i + 1];
                                    // SOF0(0xC0), SOF2(0xC2)
                                    if (marker === 0xc0 || marker === 0xc2) {
                                        metadata.height = buf.readUInt16BE(i + 5);
                                        metadata.width = buf.readUInt16BE(i + 7);
                                        break;
                                    }
                                    const len = buf.readUInt16BE(i + 2);
                                    if (len < 2) break;
                                    i += 2 + len;
                                }
                            }
                        } catch {
                            // ignore
                        }

                        return {
                            success: true,
                            output: {
                                metadata,
                            },
                            previewPath: resolvedPath
                        };
                    }

                    // Check if PDF
                    if (ext === '.pdf') {
                        const extracted = await PdfService.extractText({ absPath: resolvedPath, maxChars: 30000 });
                        const lines = (extracted.text || '').split('\n');

                        let start = offset > 0 ? offset - 1 : Math.max(0, lines.length + offset);
                        let end = limit ? start + limit : lines.length;
                        const selectedLines = lines.slice(start, end);
                        const numbered = selectedLines.map((line, idx) => `${start + idx + 1}|${line}`).join('\n');

                        return {
                            success: true,
                            output: {
                                pages: extracted.pages,
                                text: numbered
                            }
                        };
                    }

                    const content = ShadowManager.readFile(ws, resolvedPath);
                    const lines = content.split('\n');

                    let start = offset > 0 ? offset - 1 : Math.max(0, lines.length + offset);
                    let end = limit ? start + limit : lines.length;

                    const selectedLines = lines.slice(start, end);
                    return { success: true, output: selectedLines.map((line, idx) => `${start + idx + 1}|${line}`).join('\n') };
                } catch (e) {
                    return { success: false, error: `Error reading file ${filePath}: ${e.message}` };
                }
            }
        });

        // --- 2. Write ---
        this.register('Write', {
            description: 'Writes a file to the local filesystem (overwrites existing).',
            sideEffect: true,
            parameters: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: 'Absolute path to the file' },
                    contents: { type: 'string', description: 'The contents to write' }
                },
                required: ['path', 'contents']
            },
            handler: async ({ path: filePath, contents }, context) => {
                try {
                    const ws = context?.workspacePath;
                    if (!ws) return { success: false, error: 'Error: No workspace selected. Please open a folder first.' };
                    let resolvedPath = path.isAbsolute(filePath) ? filePath : path.resolve(ws, filePath);
                    resolvedPath = this._assertInsideWorkspace(resolvedPath, ws);

                    ShadowManager.writeFileInWorkspace(ws, resolvedPath, contents);
                    return { success: true, message: `Successfully wrote to ${resolvedPath} (Shadow)` };
                } catch (e) {
                    return { success: false, error: `Error writing file: ${e.message}` };
                }
            }
        });

        // --- 3. StrReplace ---
        this.register('StrReplace', {
            description: 'Performs exact string replacements in files.',
            sideEffect: true,
            parameters: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: 'Absolute path to the file' },
                    old_string: { type: 'string', description: 'The text to replace' },
                    new_string: { type: 'string', description: 'The replacement text (must differ from old_string)' },
                    replace_all: { type: 'boolean', description: 'Replace all occurrences (default false)' }
                },
                required: ['path', 'old_string', 'new_string']
            },
            handler: async ({ path: filePath, old_string, new_string, replace_all }, context) => {
                try {
                    const ws = context?.workspacePath;
                    if (!ws) return { success: false, error: 'Error: No workspace selected. Please open a folder first.' };
                    let resolvedPath = path.isAbsolute(filePath) ? filePath : path.resolve(ws, filePath);
                    resolvedPath = this._assertInsideWorkspace(resolvedPath, ws);

                    const content = ShadowManager.readFile(ws, resolvedPath);

                    const countOccurrences = (str, subStr) => str.split(subStr).length - 1;
                    const normalize = (s) => s.replace(/\r\n/g, '\n');

                    const contentLF = normalize(content);
                    const oldLF = normalize(old_string);
                    const newLF = normalize(new_string);
                    const isCRLF = content.includes('\r\n');

                    let matchCount = countOccurrences(content, old_string);
                    let useNormalized = false;

                    if (matchCount === 0) {
                        matchCount = countOccurrences(contentLF, oldLF);
                        if (matchCount > 0) useNormalized = true;
                    }

                    if (matchCount === 0) {
                        return { success: false, error: `Error: search string '${old_string}' not found in ${resolvedPath}` };
                    }

                    if (!replace_all && matchCount > 1) {
                        return { success: false, error: `Error: search string found ${matchCount} times. Please provide more context or set replace_all: true.` };
                    }

                    let newContent;
                    if (useNormalized) {
                        newContent = replace_all ? contentLF.replaceAll(oldLF, newLF) : contentLF.replace(oldLF, newLF);
                        if (isCRLF) newContent = newContent.replace(/\n/g, '\r\n');
                    } else {
                        newContent = replace_all ? content.replaceAll(old_string, new_string) : content.replace(old_string, new_string);
                    }

                    ShadowManager.writeFileInWorkspace(ws, resolvedPath, newContent);
                    return { success: true, message: `Successfully replaced content in ${resolvedPath} (Shadow)` };
                } catch (e) {
                    return { success: false, error: `Error replacing in file: ${e.message}` };
                }
            }
        });

        // --- 4. Delete ---
        this.register('Delete', {
            description: 'Deletes a file at the specified path. Fails gracefully if not found or protected.',
            sideEffect: true,
            parameters: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: 'Absolute path of the file to delete' }
                },
                required: ['path']
            },
            handler: async ({ path: filePath }, context) => {
                try {
                    const ws = context?.workspacePath;
                    if (!ws) return { success: false, error: 'Error: No workspace selected. Please open a folder first.' };
                    let resolvedPath = path.isAbsolute(filePath) ? filePath : path.resolve(ws, filePath);
                    resolvedPath = this._assertInsideWorkspace(resolvedPath, ws);

                    ShadowManager.deleteFileInWorkspace(ws, resolvedPath);
                    return { success: true, message: `File ${resolvedPath} marked for deletion (Shadow)` };
                } catch (e) {
                    return { success: false, error: `Error deleting file: ${e.message}` };
                }
            }
        });

        // --- 5. Glob ---
        this.register('Glob', {
            description: 'Search for files matching a glob pattern. Returns paths sorted by modification time.',
            sideEffect: false,
            parameters: {
                type: 'object',
                properties: {
                    glob_pattern: { type: 'string', description: 'Glob pattern (auto-prepends **/ if needed)' },
                    target_directory: { type: 'string', description: 'Absolute path to search directory' }
                },
                required: ['glob_pattern']
            },
            handler: async ({ glob_pattern, target_directory }, context) => {
                try {
                    const ws = context?.workspacePath;
                    if (!ws) return { success: false, error: 'Error: No workspace selected. Please open a folder first.' };
                    const cwd = target_directory ? (path.isAbsolute(target_directory) ? target_directory : path.resolve(ws, target_directory)) : ws;
                    this._assertInsideWorkspace(cwd, ws);

                    const files = await glob(glob_pattern, { cwd, absolute: true, nodir: true });
                    // Filter out shadow-deleted files
                    const deleted = new Set(
                        ShadowManager.getPendingChanges(ws)
                            .filter(c => c.op === 'delete')
                            .map(c => path.resolve(ws, c.path))
                    );
                    const filtered = files.filter(f => !deleted.has(f));
                    const rel = filtered
                        .map(f => path.relative(ws, f))
                        .map(p => p.replace(/\\/g, '/'));

                    let workspaceIsEmpty = false;
                    try {
                        // Best-effort hint for common failure mode: empty workspace.
                        if (path.resolve(cwd) === path.resolve(ws)) {
                            const top = fs.readdirSync(ws, { withFileTypes: true })
                                .filter(d => d.name !== '.cursor-ide');
                            workspaceIsEmpty = top.length === 0;
                        }
                    } catch {
                        // ignore
                    }

                    return {
                        success: true,
                        output: {
                            count: rel.length,
                            files: rel,
                            glob_pattern,
                            target_directory: cwd,
                            workspace_empty: workspaceIsEmpty,
                            message: rel.length > 0 ? 'ok' : 'no matches'
                        }
                    };
                } catch (e) {
                    return { success: false, error: `Error globbing: ${e.message}` };
                }
            }
        });

        // --- 6. Grep ---
        this.register('Grep', {
            description: 'Powerful search built on ripgrep. Supports full regex, file type filtering, multiline.',
            sideEffect: false,
            parameters: {
                type: 'object',
                properties: {
                    pattern: { type: 'string', description: 'Regex pattern to search' },
                    path: { type: 'string', description: 'File or directory to search in' },
                    glob: { type: 'string', description: 'Glob filter (e.g., "*.js")' },
                    type: { type: 'string', description: 'File type (e.g., "js", "py")' },
                    output_mode: { type: 'string', enum: ['content', 'files_with_matches', 'count'] },
                    '-i': { type: 'boolean', description: 'Case insensitive' },
                    '-A': { type: 'number', description: 'Lines after match' },
                    '-B': { type: 'number', description: 'Lines before match' },
                    '-C': { type: 'number', description: 'Lines around match' },
                    multiline: { type: 'boolean', description: 'Enable multiline mode' },
                    head_limit: { type: 'number', description: 'Limit output size' },
                    offset: { type: 'number', description: 'Skip first N entries' }
                },
                required: ['pattern']
            },
            handler: async (args, context) => {
                const { pattern, path: searchPath, glob: globPattern, type, output_mode, multiline, head_limit, offset } = args;
                const ignoreCase = args['-i'];
                const A = args['-A'];
                const B = args['-B'];
                const C = args['-C'];

                try {
                    const ws = context?.workspacePath;
                    if (!ws) return { success: false, error: 'Error: No workspace selected. Please open a folder first.' };
                    const effectivePath = searchPath ? (path.isAbsolute(searchPath) ? searchPath : path.resolve(ws, searchPath)) : ws;
                    this._assertInsideWorkspace(effectivePath, ws);

                    // Exclude shadow-deleted files from results.
                    const deletedAbs = new Set(
                        ShadowManager.getPendingChanges(ws)
                            .filter(c => c.op === 'delete')
                            .map(c => path.resolve(ws, c.path))
                    );

                    const mode = output_mode || 'content';
                    if (mode === 'files_with_matches') {
                        const out = await this._runRgSimple({
                            ws,
                            effectivePath,
                            pattern,
                            globPattern,
                            type,
                            ignoreCase,
                            args: ['-l'],
                        });
                        const files = out.split('\n').map(s => s.trim()).filter(Boolean).filter(f => !deletedAbs.has(path.resolve(f)));
                        return { success: true, output_mode: mode, results: files };
                    }

                    if (mode === 'count') {
                        const out = await this._runRgSimple({
                            ws,
                            effectivePath,
                            pattern,
                            globPattern,
                            type,
                            ignoreCase,
                            args: ['--count'],
                        });
                        const rows = out.split('\n').map(s => s.trim()).filter(Boolean);
                        const counts = [];
                        let total = 0;
                        for (const r of rows) {
                            const idx = r.lastIndexOf(':');
                            if (idx <= 0) continue;
                            const file = r.slice(0, idx);
                            const cnt = Number(r.slice(idx + 1));
                            if (!Number.isFinite(cnt)) continue;
                            if (deletedAbs.has(path.resolve(file))) continue;
                            counts.push({ file, count: cnt });
                            total += cnt;
                        }
                        return { success: true, output_mode: mode, total_matches: total, results: counts };
                    }

                    // content mode: rg --json for structured matches
                    const res = await this._runRgJson({
                        ws,
                        effectivePath,
                        pattern,
                        globPattern,
                        type,
                        ignoreCase,
                        multiline,
                        A,
                        B,
                        C,
                        head_limit,
                        offset,
                        deletedAbs,
                    });
                    return res;
                } catch (e) {
                    return { success: false, error: `Error grepping: ${e.message}` };
                }
            }
        });

        // --- 7. SemanticSearch ---
        this.register('SemanticSearch', {
            description: 'Semantic search that finds code by meaning, not exact text.',
            sideEffect: false,
            parameters: {
                type: 'object',
                properties: {
                    query: { type: 'string', description: 'A complete question (not keywords)' },
                    target_directories: { type: 'array', items: { type: 'string' }, description: 'Single directory path or [] for whole repo' },
                    num_results: { type: 'integer', minimum: 1, maximum: 15 }
                },
                required: ['query', 'target_directories']
            },
            handler: async ({ query, target_directories, num_results = 5 }, context) => {
                const ws = context?.workspacePath;
                if (!ws) return { success: false, error: 'Error: No workspace selected. Please open a folder first.' };
                const dirs = Array.isArray(target_directories) ? target_directories : [];
                const resolvedDirs = dirs.map(d => {
                    const abs = path.isAbsolute(d) ? d : path.resolve(ws, d);
                    return this._assertInsideWorkspace(abs, ws);
                });
                const results = await SemanticIndex.search({ workspacePath: ws, query, top_k: num_results, target_directories: resolvedDirs });
                return { success: true, output: { results }, total_candidates: null, returned: results.length, truncated: false };
            }
        });

        // --- 8. ReadLints ---
        this.register('ReadLints', {
            description: 'Read linter errors from the current workspace.',
            sideEffect: false,
            parameters: {
                type: 'object',
                properties: {
                    paths: { type: 'array', items: { type: 'string' }, description: 'Files/dirs to check' }
                }
            },
            handler: async ({ paths }, context) => {
                const lints = await LintService.readLints(paths, context);
                return { success: true, output: { lints } };
            }
        });

        // --- 9. EditNotebook ---
        this.register('EditNotebook', {
            description: 'Edit a Jupyter notebook cell. ONLY tool for notebook edits.',
            sideEffect: true,
            parameters: {
                type: 'object',
                properties: {
                    target_notebook: { type: 'string' },
                    cell_idx: { type: 'number' },
                    is_new_cell: { type: 'boolean' },
                    cell_language: { type: 'string' },
                    old_string: { type: 'string' },
                    new_string: { type: 'string' }
                },
                required: ['target_notebook', 'cell_idx', 'is_new_cell', 'cell_language', 'old_string', 'new_string']
            },
            handler: async (args, context) => {
                try {
                    const ws = context?.workspacePath;
                    if (!ws) return { success: false, error: 'Error: No workspace selected. Please open a folder first.' };
                    if (context?.readonly) return { success: false, error: 'EditNotebook is not allowed in readonly mode.' };

                    const {
                        target_notebook,
                        cell_idx,
                        is_new_cell,
                        cell_language,
                        old_string,
                        new_string
                    } = args || {};

                    if (!target_notebook) return { success: false, error: 'target_notebook is required.' };
                    if (typeof cell_idx !== 'number') return { success: false, error: 'cell_idx must be a number.' };

                    const absPath = path.isAbsolute(target_notebook) ? target_notebook : path.resolve(ws, target_notebook);
                    const resolvedPath = this._assertInsideWorkspace(absPath, ws);

                    const raw = ShadowManager.readFile(ws, resolvedPath);
                    let nb;
                    try {
                        nb = JSON.parse(raw);
                    } catch (e) {
                        return { success: false, error: `Notebook JSON parse failed: ${e.message}` };
                    }

                    if (!nb || !Array.isArray(nb.cells)) {
                        return { success: false, error: 'Invalid notebook: missing cells array.' };
                    }

                    const clampIndex = (i, len) => Math.max(0, Math.min(len, i));
                    const idx = clampIndex(cell_idx, nb.cells.length);

                    const sourceToString = (src) => {
                        if (Array.isArray(src)) return src.join('');
                        if (typeof src === 'string') return src;
                        return '';
                    };
                    const stringToSourceArray = (s) => {
                        // Preserve newlines as Jupyter expects (list of lines). Keep trailing newline if present.
                        const lines = (s || '').split('\n');
                        const out = [];
                        for (let i = 0; i < lines.length; i++) {
                            const line = lines[i];
                            const isLast = i === lines.length - 1;
                            out.push(isLast ? line : line + '\n');
                        }
                        return out;
                    };

                    const normalizeLF = (s) => String(s || '').replace(/\r\n/g, '\n');

                    if (is_new_cell) {
                        const cellType = (cell_language || '').toLowerCase() === 'markdown' ? 'markdown' : 'code';
                        const newCell = cellType === 'markdown'
                            ? {
                                cell_type: 'markdown',
                                metadata: {},
                                source: stringToSourceArray(String(new_string || ''))
                            }
                            : {
                                cell_type: 'code',
                                metadata: {},
                                execution_count: null,
                                outputs: [],
                                source: stringToSourceArray(String(new_string || ''))
                            };

                        nb.cells.splice(idx, 0, newCell);
                        ShadowManager.writeFileInWorkspace(ws, resolvedPath, JSON.stringify(nb, null, 2));
                        return { success: true, message: `Inserted new cell at index ${idx} in ${resolvedPath}` };
                    }

                    if (idx < 0 || idx >= nb.cells.length) {
                        return { success: false, error: `cell_idx out of range: ${idx}` };
                    }

                    const cell = nb.cells[idx];
                    const current = sourceToString(cell.source);

                    const currentLF = normalizeLF(current);
                    const oldLF = normalizeLF(old_string);
                    const newLF = normalizeLF(new_string);

                    if (!oldLF) return { success: false, error: 'old_string must be non-empty for existing cell edits.' };
                    if (!currentLF.includes(oldLF)) {
                        return { success: false, error: 'old_string not found in target cell (optimistic lock failed). Re-read and retry with exact content.' };
                    }

                    const replaced = currentLF.replace(oldLF, newLF);
                    // Preserve original CRLF style if present in current
                    const useCRLF = /\r\n/.test(current);
                    const finalText = useCRLF ? replaced.replace(/\n/g, '\r\n') : replaced;

                    cell.source = stringToSourceArray(finalText);
                    // If caller indicates cell_language, align cell_type best-effort
                    if (cell_language) {
                        const lang = String(cell_language).toLowerCase();
                        if (lang === 'markdown') {
                            cell.cell_type = 'markdown';
                            delete cell.outputs;
                            delete cell.execution_count;
                        } else {
                            cell.cell_type = 'code';
                            if (!('outputs' in cell)) cell.outputs = [];
                            if (!('execution_count' in cell)) cell.execution_count = null;
                        }
                    }

                    ShadowManager.writeFileInWorkspace(ws, resolvedPath, JSON.stringify(nb, null, 2));
                    return { success: true, message: `Edited cell ${idx} in ${resolvedPath}` };
                } catch (e) {
                    return { success: false, error: `EditNotebook failed: ${e.message}` };
                }
            }
        });

        // --- 10. TodoWrite ---
        this.register('TodoWrite', {
            description: 'Create and manage structured task lists for complex multi-step tasks.',
            sideEffect: true,
            parameters: {
                type: 'object',
                properties: {
                    todos: {
                        type: 'array',
                        items: {
                            type: 'object',
                            properties: {
                                id: { type: 'string' },
                                content: { type: 'string' },
                                status: { type: 'string', enum: ['pending', 'in_progress', 'completed', 'cancelled'] }
                            },
                            required: ['id', 'content', 'status']
                        }
                    },
                    merge: { type: 'boolean' }
                },
                required: ['todos', 'merge']
            },
            handler: async ({ todos, merge }, context) => {
                const sessionId = context?.sessionId;
                if (!sessionId) {
                    return { success: false, error: 'No sessionId in context (TodoWrite requires session scope).' };
                }
                const session = SessionStore.getOrCreate(sessionId, {});
                const existing = Array.isArray(session.todos) ? session.todos : [];

                let next;
                if (merge) {
                    const byId = new Map(existing.map(t => [t.id, t]));
                    for (const t of todos) byId.set(t.id, t);
                    next = Array.from(byId.values());
                } else {
                    next = todos;
                }

                session.todos = next;
                return { success: true, message: `Updated ${todos.length} todos (merge=${merge})`, todos: next };
            }
        });

        // --- 11. Task ---
        this.register('Task', {
            description: 'Launch a new subagent to handle complex, multi-step tasks autonomously.',
            sideEffect: false,
            parameters: {
                type: 'object',
                properties: {
                    description: { type: 'string' },
                    prompt: { type: 'string' },
                    subagent_type: { type: 'string', enum: ['generalPurpose', 'explore', 'browser-use'] },
                    model: { type: 'string' },
                    readonly: { type: 'boolean' },
                    resume: { type: 'string' },
                    attachments: { type: 'array', items: { type: 'string' } }
                },
                required: ['description', 'prompt']
            },
            handler: async (args, context) => {
                const effectiveArgs = { ...(args || {}) };
                if (context?.readonly) {
                    effectiveArgs.readonly = true;
                }
                // Lazy import: avoids Electron module import quirks in non-Electron test contexts.
                const { default: TaskService } = await import('./TaskService.js');
                const result = await TaskService.runTask(effectiveArgs, context);
                return { success: true, output: result };
            }
        });

        // --- 12. AskQuestion ---
        this.register('AskQuestion', {
            description: 'Collect structured multiple-choice answers from the user.',
            sideEffect: false,
            parameters: {
                type: 'object',
                properties: {
                    title: { type: 'string' },
                    questions: {
                        type: 'array',
                        items: {
                            type: 'object',
                            properties: {
                                id: { type: 'string' },
                                prompt: { type: 'string' },
                                options: {
                                    type: 'array',
                                    items: {
                                        type: 'object',
                                        properties: { id: { type: 'string' }, label: { type: 'string' } },
                                        required: ['id', 'label']
                                    }
                                },
                                allow_multiple: { type: 'boolean' }
                            },
                            required: ['id', 'prompt', 'options']
                        }
                    }
                },
                required: ['questions']
            },
            handler: async (args) => {
                return '__INTERRUPT__'; // UI will handle
            }
        });

        // --- 13. SwitchMode ---
        this.register('SwitchMode', {
            description: 'Switch the interaction mode to better match the current task.',
            sideEffect: false,
            parameters: {
                type: 'object',
                properties: {
                    target_mode_id: { type: 'string', enum: ['plan'] },
                    explanation: { type: 'string' }
                },
                required: ['target_mode_id']
            },
            handler: async ({ target_mode_id, explanation }) => {
                return { success: true, action: 'SWITCH_MODE', mode: target_mode_id, message: explanation };
            }
        });

        // --- 14. GenerateImage ---
        this.register('GenerateImage', {
            description: 'Generate an image file from a text description.',
            sideEffect: true,
            parameters: {
                type: 'object',
                properties: {
                    description: { type: 'string' },
                    filename: { type: 'string' },
                    reference_image_paths: { type: 'array', items: { type: 'string' } }
                },
                required: ['description']
            },
            handler: async (args, context) => {
                try {
                    const ws = context?.workspacePath;
                    if (!ws) return { success: false, error: 'Error: No workspace selected. Please open a folder first.' };
                    if (context?.readonly) return { success: false, error: 'GenerateImage is not allowed in readonly mode.' };

                    const description = String(args?.description || '').trim();
                    if (!description) return { success: false, error: 'description must be non-empty.' };

                    const ref = Array.isArray(args?.reference_image_paths) ? args.reference_image_paths : [];
                    const refAbs = ref.map((p) => {
                        const abs = path.isAbsolute(p) ? p : path.resolve(ws, p);
                        return this._assertInsideWorkspace(abs, ws);
                    });

                    // Save under workspace so it is visible to the user immediately (not shadow).
                    const outDir = path.join(ws, '.cursor-ide', 'images');
                    if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

                    const safeBaseName = (name) => {
                        const base = path.basename(String(name || '').trim() || '');
                        // Basic sanitization: remove path separators and suspicious chars.
                        return base.replace(/[<>:\"/\\\\|?*]+/g, '_');
                    };

                    let filename = safeBaseName(args?.filename) || `generated-${Date.now()}.png`;
                    if (!path.extname(filename)) filename += '.png';
                    const absPath = this._assertInsideWorkspace(path.join(outDir, filename), ws);

                    // Use OpenAI-compatible image generation.
                    // Model is provider-specific; default to gpt-image-1, configurable via Settings.imageModelName.
                    const imageModel = (context?.imageModelName || '').trim() || 'gpt-image-1';

                    const res = refAbs.length > 0
                        ? await LLMService.editImage({ prompt: description, model: imageModel, imagePaths: refAbs })
                        : await LLMService.generateImage({ prompt: description, model: imageModel });
                    const first = res?.data?.[0];
                    const b64 = first?.b64_json;
                    const url = first?.url;

                    if (b64) {
                        const buf = Buffer.from(b64, 'base64');
                        fs.writeFileSync(absPath, buf);
                        return {
                            success: true,
                            message: `Image saved to ${absPath}`,
                            output: { file_path: absPath, bytes: buf.length, model: imageModel, reference_images: refAbs },
                            previewPath: absPath
                        };
                    }

                    if (url) {
                        // Fallback: download the image URL.
                        const r = await fetch(url);
                        if (!r.ok) throw new Error(`Failed to download image URL: HTTP ${r.status}`);
                        const arr = new Uint8Array(await r.arrayBuffer());
                        fs.writeFileSync(absPath, arr);
                        return {
                            success: true,
                            message: `Image saved to ${absPath}`,
                            output: { file_path: absPath, bytes: arr.byteLength, model: imageModel, source_url: url, reference_images: refAbs },
                            previewPath: absPath
                        };
                    }

                    return { success: false, error: 'Image generation returned no b64_json/url.' };
                } catch (e) {
                    return { success: false, error: `GenerateImage failed: ${e.message}` };
                }
            }
        });

        // --- 15. WebSearch ---
        this.register('WebSearch', {
            description: 'Search the web for real-time information.',
            sideEffect: false,
            parameters: {
                type: 'object',
                properties: {
                    search_term: { type: 'string' },
                    explanation: { type: 'string' }
                },
                required: ['search_term']
            },
            handler: async ({ search_term }, context) => {
                const res = await WebSearchService.search({ query: search_term });
                return { success: !res.error, ...res };
            }
        });

        // --- 16. WebFetch ---
        this.register('WebFetch', {
            description: 'Fetch content from a URL and return as readable markdown.',
            sideEffect: false,
            parameters: {
                type: 'object',
                properties: {
                    url: { type: 'string' }
                },
                required: ['url']
            },
            handler: async ({ url }, context) => {
                const result = await WebSearchService.fetch({ url });
                return { success: true, ...result };
            }
        });

        // --- 17. ListMcpResources ---
        this.register('ListMcpResources', {
            description: 'List available resources from configured MCP servers.',
            sideEffect: false,
            parameters: {
                type: 'object',
                properties: {
                    server: { type: 'string' }
                }
            },
            handler: async ({ server }, context) => {
                const resources = McpService.listResources(server, context);
                return JSON.stringify(resources, null, 2);
            }
        });

        // --- 18. FetchMcpResource ---
        this.register('FetchMcpResource', {
            description: 'Read a specific resource from an MCP server.',
            sideEffect: false,
            parameters: {
                type: 'object',
                properties: {
                    server: { type: 'string' },
                    uri: { type: 'string' },
                    downloadPath: { type: 'string' }
                },
                required: ['server', 'uri']
            },
            handler: async ({ server, uri, downloadPath }, context) => {
                const ws = context?.workspacePath;
                const content = await McpService.fetchResource(server, uri, null, context);

                if (downloadPath) {
                    if (context?.readonly) {
                        return { success: false, error: 'downloadPath is not allowed in readonly mode.' };
                    }
                    const abs = path.isAbsolute(downloadPath) ? downloadPath : path.resolve(ws, downloadPath);
                    const resolved = this._assertInsideWorkspace(abs, ws);
                    ShadowManager.writeFileInWorkspace(ws, resolved, String(content));
                    return { success: true, output: content, savedTo: resolved };
                }

                return content;
            }
        });

        // --- 19. Shell ---
        this.register('Shell', {
            description: 'Executes a given command in a shell session with optional foreground timeout.',
            sideEffect: true,
            parameters: {
                type: 'object',
                properties: {
                    command: { type: 'string', description: 'The command to execute' },
                    working_directory: { type: 'string', description: 'Absolute path to working directory' },
                    block_until_ms: { type: 'number', description: 'Timeout before backgrounding (default 30000ms)' },
                    description: { type: 'string', description: 'Clear, concise description in 5-10 words' }
                },
                required: ['command']
            },
            handler: async (args, context) => {
                // Phase B: This will return structured data
                return await ShellService.execute(args, context);
            }
        });

        // --- Think (Extended Thinking, Module 6) ---
        // Inspired by Claude Code: lets the model pause and reason between tool calls.
        // No side effects; the thought is appended to conversation as a tool result.
        this.register('Think', {
            description: 'Use this tool to think through complex problems step-by-step. ' +
                'It does not obtain new information or change any state — it just records your reasoning. ' +
                'Use it when you need to analyze multiple approaches, plan a sequence of changes, ' +
                'or reason about edge cases before acting.',
            sideEffect: false,
            parameters: {
                type: 'object',
                properties: {
                    thought: {
                        type: 'string',
                        description: 'Your step-by-step reasoning or analysis'
                    }
                },
                required: ['thought']
            },
            handler: async ({ thought }) => ({
                success: true,
                output: thought
            })
        });
    }

    _runRgSimple({ ws, effectivePath, pattern, globPattern, type, ignoreCase, args = [] }) {
        return new Promise((resolve, reject) => {
            const rgArgs = ['--color', 'never', ...args];
            if (ignoreCase) rgArgs.push('-i');
            if (globPattern) rgArgs.push('--glob', String(globPattern));
            if (type) rgArgs.push('--type', String(type));
            rgArgs.push(String(pattern));
            rgArgs.push(String(effectivePath));

            let out = '';
            let err = '';
            const rgBin = vscodeRgPath || 'rg';
            const child = spawn(rgBin, rgArgs, { cwd: ws, shell: false });
            const timer = setTimeout(() => {
                try { child.kill(); } catch { /* ignore */ }
            }, 30000);

            child.stdout.on('data', (d) => {
                if (out.length < 200000) out += d.toString();
            });
            child.stderr.on('data', (d) => {
                if (err.length < 200000) err += d.toString();
            });
            child.on('error', (e) => {
                clearTimeout(timer);
                reject(e);
            });
            child.on('close', (code) => {
                clearTimeout(timer);
                // rg returns exit code 1 when no matches; treat as empty output, not error.
                if (code === 0 || code === 1) return resolve(out.trim());
                reject(new Error(err.trim() || `rg failed with exit code ${code}`));
            });
        });
    }

    _runRgJson({ ws, effectivePath, pattern, globPattern, type, ignoreCase, multiline, A, B, C, head_limit, offset, deletedAbs }) {
        return new Promise((resolve) => {
            const rgArgs = ['--json', '--color', 'never'];
            if (ignoreCase) rgArgs.push('-i');
            if (multiline) rgArgs.push('--multiline');
            if (globPattern) rgArgs.push('--glob', String(globPattern));
            if (type) rgArgs.push('--type', String(type));
            if (typeof C === 'number') rgArgs.push('-C', String(C));
            else {
                if (typeof A === 'number') rgArgs.push('-A', String(A));
                if (typeof B === 'number') rgArgs.push('-B', String(B));
            }
            rgArgs.push(String(pattern));
            rgArgs.push(String(effectivePath));

            const maxMatches = Math.max(1, Math.min(2000, Number.isFinite(head_limit) ? head_limit : 200));
            const skipMatches = Math.max(0, Number.isFinite(offset) ? offset : 0);

            const files = new Map(); // file -> { file, matches: [] }
            let totalMatchEvents = 0;
            let truncated = false;
            let buf = '';
            let finished = false;

            const rgBin = vscodeRgPath || 'rg';
            const child = spawn(rgBin, rgArgs, { cwd: ws, shell: false });
            const timer = setTimeout(() => {
                try { child.kill(); } catch { /* ignore */ }
            }, 30000);

            const finish = (payload) => {
                if (finished) return;
                finished = true;
                clearTimeout(timer);
                resolve(payload);
            };

            const pushLine = (file, item) => {
                if (!files.has(file)) files.set(file, { file, matches: [] });
                files.get(file).matches.push(item);
            };

            const maybeTruncate = () => {
                if (totalMatchEvents >= (skipMatches + maxMatches) && !truncated) {
                    truncated = true;
                    try { child.kill(); } catch { /* ignore */ }
                }
            };

            child.on('error', (e) => {
                // Fallback to a minimal JS grep over shadow/disk if rg isn't available.
                if (e && (e.code === 'ENOENT' || e.message?.includes('ENOENT'))) {
                    try {
                        const wsPath = ws;
                        const contentResults = [];
                        const targets = fs.statSync(effectivePath).isDirectory()
                            ? globPattern
                                ? globSync(String(globPattern), { cwd: effectivePath, absolute: true, nodir: true })
                                : globSync('**/*', { cwd: effectivePath, absolute: true, nodir: true })
                            : [effectivePath];

                        const flags = ignoreCase ? 'i' : '';
                        const re = new RegExp(String(pattern), flags);
                        for (const f of targets.slice(0, 500)) {
                            const abs = path.resolve(f);
                            if (deletedAbs && deletedAbs.has(abs)) continue;
                            let txt = '';
                            try { txt = ShadowManager.readFile(wsPath, abs); } catch { continue; }
                            const lines = txt.split('\n');
                            for (let i = 0; i < lines.length; i++) {
                                if (re.test(lines[i])) {
                                    contentResults.push({ file: abs, matches: [{ line_number: i + 1, line_content: lines[i], is_match: true }] });
                                    break;
                                }
                            }
                        }
                        return finish({ success: true, output_mode: 'content', results: contentResults, truncated: true, warning: 'rg not found; fallback JS grep used.' });
                    } catch {
                        return finish({ success: false, error: 'rg not found and fallback grep failed.' });
                    }
                }
                return finish({ success: false, error: `rg failed to start: ${e.message}` });
            });

            child.stdout.on('data', (d) => {
                if (finished) return;
                buf += d.toString();
                while (true) {
                    const idx = buf.indexOf('\n');
                    if (idx === -1) break;
                    const line = buf.slice(0, idx);
                    buf = buf.slice(idx + 1);
                    if (!line.trim()) continue;
                    let obj;
                    try { obj = JSON.parse(line); } catch { continue; }
                    const type = obj?.type;
                    const data = obj?.data;
                    if (!type || !data) continue;

                    if (type === 'match' || type === 'context') {
                        const file = data?.path?.text;
                        if (!file) continue;
                        const abs = path.isAbsolute(file) ? path.resolve(file) : path.resolve(ws, file);
                        if (deletedAbs && deletedAbs.has(abs)) continue;

                        const lineNum = data?.line_number;
                        const text = (data?.lines?.text || '').replace(/\r?\n$/, '');

                        if (type === 'match') {
                            totalMatchEvents++;
                            if (totalMatchEvents <= skipMatches) continue;
                            if (totalMatchEvents > skipMatches + maxMatches) { maybeTruncate(); continue; }
                            pushLine(abs, { line_number: lineNum, line_content: text, is_match: true });
                            maybeTruncate();
                        } else {
                            // context
                            pushLine(abs, { line_number: lineNum, line_content: text, is_match: false, context_type: data?.kind || 'context' });
                        }
                    }
                }
            });

            let err = '';
            child.stderr.on('data', (d) => {
                if (err.length < 200000) err += d.toString();
            });
            child.on('close', (code) => {
                if (finished) return;
                clearTimeout(timer);
                // code 0 matches; code 1 no matches; code 2 error.
                if (code === 2) {
                    return finish({ success: false, error: err.trim() || 'rg error' });
                }

                const results = Array.from(files.values());
                const totalFiles = results.length;
                let totalMatches = 0;
                for (const r of results) {
                    totalMatches += r.matches.filter(m => m.is_match).length;
                }

                finish({
                    success: true,
                    output_mode: 'content',
                    results,
                    total_matches: totalMatches,
                    total_files: totalFiles,
                    truncated
                });
            });
        });
    }

    register(name, definition) {
        this.tools[name] = definition;
    }

    /**
     * Returns true if the tool has no side effects and is safe to run in parallel.
     */
    isSideEffectFree(name) {
        const def = this.tools[name];
        if (!def) return false;
        // Default to true (has side effect) if not explicitly declared.
        return def.sideEffect === false;
    }

    getDefinitions(mode = 'agent') {
        // Plan mode allowlist (readonly)
        const all = Object.keys(this.tools).filter(n => n !== 'CreatePlan'); // CreatePlan is plan-only
        const allowed = mode === 'plan'
            ? ['Read', 'Glob', 'Grep', 'SemanticSearch', 'AskQuestion', 'CreatePlan', 'TodoWrite', 'Task', 'WebSearch', 'WebFetch', 'ListMcpResources', 'FetchMcpResource', 'ReadLints']
            : all;

        return allowed.map(name => ({
            type: 'function',
            function: {
                name,
                description: this.tools[name].description,
                parameters: this.tools[name].parameters
            }
        }));
    }

    async execute(name, args, context) {
        const t0 = Date.now();

        if (!this.tools[name]) throw new Error(`Tool ${name} not found`);

        // Permission check (replaces old hardcoded readonly set).
        // Uses PermissionService for granular read/write/execute/external control.
        const def = this.tools[name];
        const permCheck = PermissionService.check(name, def, context);
        if (!permCheck.allowed) {
            return this._wrapResult(name, t0, {
                success: false,
                error: permCheck.reason || `Tool "${name}" is not allowed.`,
                permission_denied: true
            });
        }

        // Basic argument validation (Cursor-like robustness): enforce required fields.
        // (def already declared above in permission check)
        const required = Array.isArray(def?.parameters?.required) ? def.parameters.required : [];
        const provided = (args && typeof args === 'object') ? Object.keys(args) : [];

        if (args == null || typeof args !== 'object' || Array.isArray(args)) {
            return this._wrapResult(name, t0, {
                success: false,
                error: `Invalid arguments for tool "${name}": expected a JSON object.`,
                required,
                provided
            });
        }

        if (required.length > 0) {
            const missing = required.filter(k => args[k] == null);
            if (missing.length > 0) {
                return this._wrapResult(name, t0, {
                    success: false,
                    error: `Missing required arguments for tool "${name}": ${missing.join(', ')}.`,
                    required,
                    provided
                });
            }
        }

        const raw = await def.handler(args, context);
        return this._wrapResult(name, t0, raw);
    }

    /**
     * Wraps raw handler result into a standardized envelope:
     * { success, data, error?, meta: { tool, category, permission_level, execution_time_ms } }
     *
     * Special sentinel values (e.g. '__INTERRUPT__') pass through unchanged.
     */
    _wrapResult(toolName, startMs, raw) {
        // Special sentinels must pass through untouched.
        if (raw === '__INTERRUPT__') return raw;
        // Object-form interrupt (e.g. from CreatePlan: { __INTERRUPT__: true, output: ... })
        if (raw && typeof raw === 'object' && raw.__INTERRUPT__) return raw;

        const elapsed = Date.now() - startMs;
        const toolDef = this.tools[toolName];
        const permLevel = PermissionService.levelForTool(toolName, toolDef);
        const meta = {
            tool: toolName,
            category: permLevel,
            permission_level: permLevel,
            execution_time_ms: elapsed
        };

        // Already a well-formed object with 'success'.
        if (raw && typeof raw === 'object' && typeof raw.success === 'boolean') {
            // Attach meta without clobbering existing fields.
            return { ...raw, meta: { ...meta, ...(raw.meta || {}) } };
        }

        // Plain string or other primitive — treat as success data.
        return { success: true, data: raw, meta };
    }

    /**
     * Batch execute multiple tool calls (inspired by AgentFlow /execute/batch).
     * Side-effect-free tools run in parallel; side-effectful tools run serially.
     * @param {Array<{name: string, args: object}>} calls
     * @param {object} context
     * @returns {Array<object>} Results in the same order as input calls.
     */
    async executeBatch(calls, context) {
        if (!Array.isArray(calls) || calls.length === 0) return [];

        const readCalls = [];
        const writeCalls = [];

        calls.forEach((c, i) => {
            const def = this.tools[c.name];
            const isSafe = def && !def.sideEffect;
            (isSafe ? readCalls : writeCalls).push({ ...c, _origIdx: i });
        });

        const results = new Array(calls.length);

        // Parallel execution for read-only tools.
        if (readCalls.length > 0) {
            const readResults = await Promise.all(
                readCalls.map(c => this.execute(c.name, c.args, context))
            );
            readCalls.forEach((c, j) => { results[c._origIdx] = readResults[j]; });
        }

        // Serial execution for side-effectful tools.
        for (const c of writeCalls) {
            results[c._origIdx] = await this.execute(c.name, c.args, context);
        }

        return results;
    }
}

export default new ToolRegistry();
