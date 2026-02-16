import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import LLMService from './LLMService.js';
import SessionStore from './SessionStore.js';
import ShadowManager from './ShadowManager.js';
import SessionRunner from './SessionRunner.js';
import ShellService from './ShellService.js';
import SemanticIndex from './SemanticIndex.js';

class AgentOrchestrator {
    constructor() {
        this.activeRequest = null;
        this.abortController = null;
    }

    getPromptPath(filename) {
        // Packaged: prompt files are placed under process.resourcesPath
        const packaged = process.resourcesPath && fs.existsSync(path.join(process.resourcesPath, filename));
        if (packaged) {
            return path.join(process.resourcesPath, filename);
        }
        // Dev: resolve relative to this file (electron/services -> electron/resources)
        const here = path.dirname(fileURLToPath(import.meta.url));
        return path.join(here, '..', 'resources', filename);
    }

    _assertInsideWorkspace(resolvedPath, workspacePath) {
        if (!workspacePath) return false;
        if (!resolvedPath) return false;
        const normalizedResolved = path.resolve(resolvedPath);
        const normalizedWorkspace = path.resolve(workspacePath);

        const resolvedCmp = process.platform === 'win32' ? normalizedResolved.toLowerCase() : normalizedResolved;
        const workspaceCmp = process.platform === 'win32' ? normalizedWorkspace.toLowerCase() : normalizedWorkspace;

        if (!resolvedCmp.startsWith(workspaceCmp + path.sep) && resolvedCmp !== workspaceCmp) {
            return false;
        }
        return true;
    }

    async start(event, payload) {
        const {
            model, mode, messages: userMessages,
            workspacePath, openFiles, activeFile,
            referencedFiles,
            imageModelName,
            apiUrl, apiKey,
            mockResponses,
            requestId: payloadRequestId,
            sessionId: payloadSessionId,
            executionMode: payloadExecutionMode
        } = payload;

        if (this.abortController) this.abort();
        this.abortController = new AbortController();
        const signal = this.abortController.signal;

        const requestId = payloadRequestId || Date.now().toString();
        const sessionId = payloadSessionId || 'default-session';
        this.activeRequest = requestId;

        const llmCfg = { baseUrl: apiUrl, apiKey };
        // Deterministic mock LLM for automated smoke tests only.
        if (process.env.CURSOR_IDE_MOCK_LLM === '1' && Array.isArray(mockResponses)) {
            llmCfg.mock = { enabled: true, responses: mockResponses };
        }

        // Validate API URL early to avoid opaque "Invalid URL" errors from the SDK.
        // In mock mode, baseUrl can be a placeholder.
        if (!(llmCfg.mock && llmCfg.mock.enabled)) {
            try {
                const u = new URL(String(apiUrl || '').trim());
                if (!/^https?:$/i.test(u.protocol)) {
                    throw new Error(`Unsupported protocol: ${u.protocol}`);
                }
            } catch (e) {
                event.sender.send('llm:error', {
                    requestId,
                    message: `Invalid API URL: "${apiUrl}". Please set a valid http(s) base_url (e.g. http://127.0.0.1:8045/v1).`
                });
                return requestId;
            }
        }
        LLMService.configure(llmCfg);

        const session = SessionStore.getOrCreate(sessionId, { workspacePath, mode });

        if (session.messages.length === 0 || session.promptMode !== mode) {
            console.log(`[Session] Switching mode from ${session.promptMode} to ${mode}. Reloading prompt.`);
            session.messages = [];
            session.mode = mode;
            session.promptMode = mode;

            const promptFile = mode === 'plan' ? 'cursor_system_prompt_plan_mode.txt' : 'cursor_system_prompt_dump.txt';
            let systemPrompt = '';
            try {
                const promptPath = this.getPromptPath(promptFile);
                systemPrompt = fs.readFileSync(promptPath, 'utf-8');
            } catch (e) {
                console.error(`Failed to read prompt file: ${promptFile}`, e);
                systemPrompt = 'You are a helpful AI assistant.';
            }
            systemPrompt = systemPrompt.replace('d:\\cursor agent', workspacePath || 'No workspace open');
            session.messages.push({ role: 'system', content: systemPrompt });
        } else {
            session.mode = mode;
        }

        const ephemeralMessages = [];
        const pendingList = workspacePath ? ShadowManager.getPendingChanges(workspacePath) : [];
        const pendingChanges = pendingList.length;
        const pendingFiles = pendingList
            .slice(0, 20)
            .map(c => String(c.path || '').replace(/\\/g, '/'))
            .filter(Boolean);

        const stateSnapshot = `
[IDE State]
Workspace: ${workspacePath || 'None'}
Active File: ${activeFile || 'None'}
Open Files: ${openFiles ? openFiles.join(', ') : 'None'}
Pending Shadow Changes: ${pendingChanges}
${pendingFiles.length ? `Pending Files: ${pendingFiles.join(', ')}` : ''}
`.trim();
        ephemeralMessages.push({ role: 'system', content: stateSnapshot });

        // Tool constraints and operational hints (helps models avoid dead loops).
        ephemeralMessages.push({
            role: 'system',
            content: `
[Operational Notes]
- Shell allowlist: npm, pnpm, yarn, node, python, py, git, rg, tsc, vite
- Do not use "dir" or "ls" in Shell. To list files, use the Glob tool or run: rg --files
- If the workspace appears empty or missing project files (e.g. package.json), ask the user to select a different folder or confirm creating a new project.
`.trim()
        });

        if (referencedFiles && referencedFiles.length > 0) {
            let refContent = '<referenced_files>\n';
            for (const file of referencedFiles) {
                try {
                    if (!workspacePath) {
                        refContent += `FILE: ${file}\n[Access denied (no workspace selected)]\n\n`;
                        continue;
                    }
                    const absPath = path.isAbsolute(file) ? file : path.resolve(workspacePath, file);
                    if (!this._assertInsideWorkspace(absPath, workspacePath)) {
                        refContent += `FILE: ${file}\n[Access denied (outside workspace)]\n\n`;
                        continue;
                    }
                    let content = '';
                    try {
                        content = ShadowManager.readFile(workspacePath, absPath);
                    } catch (e) {
                        content = `[Error reading file: ${e.message}]`;
                    }
                    if (content.length > 10000) {
                        content = content.substring(0, 10000) + '\n...(truncated)';
                    }
                    const lines = content.split('\n');
                    const numbered = lines.map((l, i) => `${i + 1}|${l}`).join('\n');
                    refContent += `FILE: ${file}\n${numbered}\n\n`;
                } catch (err) {
                    refContent += `FILE: ${file}\n[Failed to resolve: ${err.message}]\n\n`;
                }
            }
            refContent += '</referenced_files>';
            ephemeralMessages.push({ role: 'system', content: refContent });
        }

        // ── Project context injection (Module 2 enhancement) ──
        // Auto-inject project metadata on first interaction to help LLM understand workspace.
        if (workspacePath && session.messages.length <= 2) {
            try {
                let projectInfo = '';
                const pkgPath = path.join(workspacePath, 'package.json');
                if (fs.existsSync(pkgPath)) {
                    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
                    projectInfo += `Project: ${pkg.name || 'unknown'} v${pkg.version || '0.0.0'}\n`;
                    if (pkg.dependencies) projectInfo += `Dependencies: ${Object.keys(pkg.dependencies).slice(0, 20).join(', ')}\n`;
                    if (pkg.devDependencies) projectInfo += `DevDeps: ${Object.keys(pkg.devDependencies).slice(0, 15).join(', ')}\n`;
                    if (pkg.scripts) projectInfo += `Scripts: ${Object.keys(pkg.scripts).join(', ')}\n`;
                }
                const readmePath = path.join(workspacePath, 'README.md');
                if (fs.existsSync(readmePath)) {
                    const readme = fs.readFileSync(readmePath, 'utf-8');
                    projectInfo += `\nREADME (excerpt):\n${readme.slice(0, 500)}\n`;
                }
                if (projectInfo) {
                    ephemeralMessages.push({
                        role: 'system',
                        content: `<project_context>\n${projectInfo}</project_context>`
                    });
                }
            } catch {
                // Non-critical; ignore.
            }
        }

        const lastMsg = userMessages[userMessages.length - 1];
        if (lastMsg && lastMsg.role === 'user') {
            session.messages.push({ role: 'user', content: lastMsg.content });
        }

        // Lightweight retrieval for large workspaces: add a small "retrieved context" block
        // to help the model navigate big repos without manual Grep calls every time.
        try {
            const query = String(lastMsg?.content || '').trim();
            const now = Date.now();
            const cooldownMs = 15_000;
            const last = Number(session.lastRetrievalAt || 0);
            const shouldCooldown = (now - last) < cooldownMs;

            const qLower = query.toLowerCase();
            const shouldRetrieve =
                !!workspacePath &&
                mode !== 'ask' &&
                (
                    query.length >= 80 ||
                    /(refactor|bug|error|exception|stack|trace|build|tsc|typescript|electron|vite|webpack|eslint|lint|test|ci|failing)/i.test(query) ||
                    /全局|整个项目|架构|依赖|入口|怎么实现|在哪里|为什么|报错|编译|构建|打包|性能|卡顿/.test(query)
                );

            if (workspacePath && query && shouldRetrieve && !shouldCooldown) {
                session.lastRetrievalAt = now;

                const targetDirs = [];
                const pushDir = (p) => {
                    try {
                        if (!p) return;
                        const d = path.dirname(p);
                        if (this._assertInsideWorkspace(d, workspacePath)) targetDirs.push(d);
                    } catch {
                        // ignore
                    }
                };
                if (activeFile) pushDir(activeFile);
                if (Array.isArray(openFiles)) {
                    for (const f of openFiles.slice(0, 3)) pushDir(f);
                }

                const results = await SemanticIndex.search({
                    workspacePath,
                    query,
                    top_k: 8,
                    target_directories: targetDirs
                });

                if (Array.isArray(results) && results.length > 0) {
                    let block = '<retrieved_context>\n';
                    let remaining = 14000; // char budget for retrieved context

                    for (const r of results) {
                        if (remaining <= 500) break;
                        const rel = String(r.path || '').replace(/\\/g, '/');
                        const start = Number(r.start_line || 1);
                        const end = Number(r.end_line || start);
                        const score = typeof r.score === 'number' ? r.score.toFixed(2) : String(r.score || '');

                        const header = `FILE: ${rel} (lines ${start}-${end}, score ${score})\n`;
                        if (header.length > remaining) break;
                        block += header;
                        remaining -= header.length;

                        const preview = String(r.preview || '');
                        const lines = preview.split('\n').slice(0, 80);
                        for (let i = 0; i < lines.length; i++) {
                            const line = `${start + i}|${lines[i]}\n`;
                            if (line.length > remaining) { remaining = 0; break; }
                            block += line;
                            remaining -= line.length;
                        }
                        block += '\n';
                        remaining -= 1;
                    }
                    block += '</retrieved_context>';
                    ephemeralMessages.push({ role: 'system', content: block });
                }
            }
        } catch (e) {
            // Retrieval must never break the main loop.
            console.warn('[Retrieval] failed:', e?.message || String(e));
        }

        // Use SessionRunner
        SessionRunner.runLoop({
            requestId,
            session,
            sessionId,
            ephemeralMessages,
            model,
            imageModelName,
            mode,
            signal,
            workspacePath,
            emit: (channel, data) => event.sender.send(channel, data),
            readonly: mode === 'plan',
            executionMode: payloadExecutionMode || 'semi-auto',
            openFiles: openFiles || []
        }).catch(err => {
            console.error('Agent Loop Error:', err);
            event.sender.send('llm:error', { requestId, message: err.message });
        });

        return requestId;
    }

    abort() {
        if (this.abortController) {
            this.abortController.abort();
            this.abortController = null;
        }
        ShellService.killAll();
    }
}

export default new AgentOrchestrator();
