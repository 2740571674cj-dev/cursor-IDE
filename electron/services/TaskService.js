import SessionRunner from './SessionRunner.js';
import SessionStore from './SessionStore.js';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

class TaskService {
    getPromptPath(filename) {
        const packaged = process.resourcesPath && fs.existsSync(path.join(process.resourcesPath, filename));
        if (packaged) {
            return path.join(process.resourcesPath, filename);
        }
        const here = path.dirname(fileURLToPath(import.meta.url));
        return path.join(here, '..', 'resources', filename);
    }
    
    async runTask({ description, prompt, subagent_type, model, readonly, resume, attachments }, context) {
        const { workspacePath, imageModelName } = context;
        // Generate a task session ID
        const taskId = resume || `task-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
        const safeId = String(taskId).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
        const tasksDir = workspacePath ? path.join(workspacePath, '.cursor-ide', 'tasks') : null;
        const artifactPath = (workspacePath && tasksDir) ? path.join(tasksDir, `${safeId}.md`) : null;
        
        // Inherit parent session? No, tasks are independent sessions usually.
        // We create a new session in SessionStore.
        const session = SessionStore.getOrCreate(taskId, { workspacePath, mode: 'agent' }); // Default to agent mode
        
        // If new session, init prompt
        if (session.messages.length === 0) {
            const promptFile = readonly ? 'cursor_system_prompt_plan_mode.txt' : 'cursor_system_prompt_dump.txt';
            let systemPrompt = '';
            try {
                const promptPath = this.getPromptPath(promptFile);
                systemPrompt = fs.readFileSync(promptPath, 'utf-8');
            } catch (e) {
                systemPrompt = 'You are a helpful AI assistant.';
            }
            systemPrompt = systemPrompt.replace('d:\\cursor agent', workspacePath || 'No workspace open');
            systemPrompt += `

[Subagent Instructions]
You are running as a subagent spawned via the Task tool.
Return a concise final summary with:
- Summary
- Key findings (file paths, symbols)
- Next actions (suggested tool calls or edits)
`.trim();
            session.messages.push({ role: 'system', content: systemPrompt });

            const userPrompt = `
[Task]
Description: ${description || ''}
Type: ${subagent_type || 'generalPurpose'}
Readonly: ${!!readonly}

Prompt:
${prompt || ''}

Attachments:
${(attachments || []).join('\n')}
`.trim();
            session.messages.push({ role: 'user', content: userPrompt });
        } else {
            // Resuming: Add prompt as user message?
            session.messages.push({ role: 'user', content: `Continuing task: ${description}\n\n${prompt}` });
        }

        // Ensure artifact directory exists (best-effort).
        if (tasksDir) {
            try {
                fs.mkdirSync(tasksDir, { recursive: true });
            } catch {
                // ignore
            }
        }

        // Ephemeral context (simplified for subagent)
        const ephemeralMessages = [];
        
        // Run Loop
        // We need to capture the output to return it
        let finalResult = '';
        const abortController = new AbortController(); // Task-specific controller?
        
        // We need to wait for the loop to finish.
        // SessionRunner is async.
        
        return new Promise((resolve, reject) => {
            SessionRunner.runLoop({
                requestId: taskId,
                session,
                sessionId: taskId,
                ephemeralMessages,
                model: model || 'claude-3-5-sonnet-20240620', // Default model
                imageModelName,
                mode: 'agent', // Always agent mode unless readonly overrides tools
                signal: abortController.signal,
                workspacePath,
                emit: (event, payload) => {
                    // Logic to capture "result" or stream it?
                    // For Phase C, we just want the final answer.
                    // We can log tool calls or just ignore them.
                    // Ideally we should stream this to the UI via a special channel if UI supported it.
                    // For now, we collect the assistant's text.
                    
                    if (event === 'llm:chunk') {
                       // accumulate?
                    }
                    // We rely on the session messages to get the full content
                },
                maxIterations: 8, // Shorter for subtasks
                readonly: readonly
            }).then(() => {
                // Task done. Extract last assistant message as result.
                const lastMsg = session.messages[session.messages.length - 1];
                let result = 'Task completed.';
                if (lastMsg && lastMsg.role === 'assistant') {
                    result = lastMsg.content || 'No content returned.';
                }

                const text = String(result || '').trim();
                const lines = text.split('\n');

                // Best-effort extraction helpers (keeps things deterministic and cheap).
                const uniq = (arr) => {
                    const out = [];
                    const seen = new Set();
                    for (const x of arr) {
                        const k = String(x || '').trim();
                        if (!k || seen.has(k)) continue;
                        seen.add(k);
                        out.push(k);
                    }
                    return out;
                };

                // Extract file-ish paths mentioned by the agent.
                const pathRegex = /\b([A-Za-z]:\\[^\s"'<>]+|(?:\.\.?[\\/])?[^\s"'<>]+\.(?:ts|tsx|js|jsx|json|md|py|css|html|ipynb|txt))\b/g;
                const fileHits = [];
                for (const m of text.matchAll(pathRegex)) fileHits.push(m[1]);

                // Next actions: try to capture bullet-like lines near the end.
                const actionHits = [];
                for (const l of lines.slice(-80)) {
                    const s = l.trim();
                    if (/^[-*]\s+/.test(s)) actionHits.push(s.replace(/^[-*]\s+/, ''));
                    if (/^\d+\.\s+/.test(s)) actionHits.push(s.replace(/^\d+\.\s+/, ''));
                }

                const summary = lines.slice(0, 40).join('\n').trim();

                const output = {
                    task_id: taskId,
                    resume: taskId,
                    description: description || '',
                    subagent_type: subagent_type || 'generalPurpose',
                    model: model || 'claude-3-5-sonnet-20240620',
                    readonly: !!readonly,
                    summary,
                    key_findings: uniq(fileHits).slice(0, 30),
                    next_actions: uniq(actionHits).slice(0, 20),
                    raw_result: text,
                    artifact_path: artifactPath,
                };

                // Write report (best-effort). This matches the "terminal file" style of traceability.
                if (artifactPath) {
                    try {
                        const header = `---
task_id: ${safeId}
readonly: ${!!readonly}
subagent_type: ${subagent_type || 'generalPurpose'}
model: ${model || 'claude-3-5-sonnet-20240620'}
---
`;
                        const md = [
                            header,
                            `# Task Report: ${description || safeId}`,
                            ``,
                            `## Summary`,
                            output.summary || '(empty)',
                            ``,
                            `## Key Findings`,
                            ...(output.key_findings.length ? output.key_findings.map(f => `- ${f}`) : ['(none)']),
                            ``,
                            `## Next Actions`,
                            ...(output.next_actions.length ? output.next_actions.map(a => `- ${a}`) : ['(none)']),
                            ``,
                            `## Raw Result`,
                            '```',
                            (output.raw_result || '').slice(0, 120000),
                            '```',
                            ``,
                        ].join('\n');
                        fs.writeFileSync(artifactPath, md, 'utf-8');
                    } catch {
                        // ignore
                    }
                }

                resolve(output);
            }).catch(reject);
        });
    }
}

export default new TaskService();
