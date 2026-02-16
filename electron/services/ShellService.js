import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs';
import { rgPath as vscodeRgPath } from '@vscode/ripgrep';

class ShellService {
    constructor() {
        this.activeProcesses = new Map(); // pid -> { child, terminalFile }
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

    async execute({ command, working_directory, block_until_ms = 30000 }, context) {
        const workspacePath = context?.workspacePath;
        if (!workspacePath) {
            return { success: false, error: 'Error: No workspace selected. Please open a folder first.' };
        }

        // 1. Resolve & Validate working_directory
        const cwd = working_directory 
            ? (path.isAbsolute(working_directory) ? working_directory : path.resolve(workspacePath, working_directory))
            : workspacePath;

        if (!this._assertInsideWorkspace(cwd, workspacePath)) {
            return { success: false, error: `Error: Working directory "${cwd}" is outside workspace. Access denied.` };
        }

        // 2. Validate Command
        // Note: We intentionally keep a tight allowlist. For basic "list files" operations,
        // some models try `ls`/`dir`. We map those to `rg --files` (still within allowlist).
        const ALLOWED_COMMANDS = ['npm', 'pnpm', 'yarn', 'node', 'python', 'py', 'git', 'rg', 'tsc', 'vite'];
        const FORBIDDEN_CHARS = ['|', '>', '<', ';', '&']; 

        let commandToRun = String(command || '').trim();
        const tokens = commandToRun.split(/\s+/);
        if (tokens.length === 0) return { success: false, error: 'Error: Empty command.' };
        
        const cmdName = tokens[0];
        const cmdLower = cmdName.toLowerCase();

        // Friendly alias: directory listing
        // Do NOT depend on ripgrep being installed globally.
        // Use node (allowlisted) to list files/directories.
        let aliasApplied = false;
        if (cmdLower === 'ls' || cmdLower === 'dir') {
            const js = [
                "const fs=require('fs');",
                "const path=require('path');",
                "const root=process.cwd();",
                "const maxDepth=4;",
                "const skip=new Set(['node_modules','.git','dist','out','release']);",
                "const walk=(d,depth)=>{",
                "  let ents=[]; try{ents=fs.readdirSync(d,{withFileTypes:true});}catch{return;}",
                "  for(const e of ents){",
                "    if(skip.has(e.name)) continue;",
                "    const p=path.join(d,e.name);",
                "    console.log(p);",
                "    if(e.isDirectory() && depth<maxDepth) walk(p,depth+1);",
                "  }",
                "};",
                "walk(root,0);"
            ].join('');
            commandToRun = `node -e "${js.replace(/\"/g, '\\\\\"')}"`;
            aliasApplied = true;
        }

        // If the original command was rg, rewrite to the bundled ripgrep binary so it works out of the box.
        if (cmdLower === 'rg' && vscodeRgPath) {
            const rest = tokens.slice(1).join(' ');
            commandToRun = `"${vscodeRgPath}"${rest ? ` ${rest}` : ''}`;
            aliasApplied = true;
        }

        const runTokens = commandToRun.trim().split(/\s+/);
        const runCmdName = runTokens[0] || '';

        // Allowlist check is based on the original command name, not the rewritten path.
        const effectiveName = aliasApplied ? (cmdLower === 'rg' ? 'rg' : runCmdName.toLowerCase()) : cmdLower;
        const isAllowed = ALLOWED_COMMANDS.includes(effectiveName);
        
        if (!isAllowed) {
            return {
                success: false,
                error:
                    `Error: Command "${cmdName}" is not allowed. Allowed: ${ALLOWED_COMMANDS.join(', ')}. ` +
                    `Tip: To list files, use the Glob tool, or run "rg --files" (allowed).`
            };
        }

        for (const char of FORBIDDEN_CHARS) {
            if (commandToRun.includes(char)) {
                return { success: false, error: `Error: Command contains forbidden character "${char}". Chaining/Redirection is disabled.` };
            }
        }

        // 3. Prepare Terminal File
        const terminalsDir = path.join(workspacePath, '.cursor-ide', 'terminals');
        if (!fs.existsSync(terminalsDir)) {
            fs.mkdirSync(terminalsDir, { recursive: true });
        }

        // 4. Execution
        return new Promise((resolve) => {
            const start = Date.now();
            const child = spawn(commandToRun, {
                cwd,
                shell: true,
                env: { ...process.env, PATH: process.env.PATH }
            });

            const pid = child.pid;
            const terminalFile = path.join(terminalsDir, `${pid}.txt`);
            
            // Header
            const header = `---
pid: ${pid}
cwd: ${cwd}
last_command: ${commandToRun}
original_command: ${command}
alias_applied: ${aliasApplied}
running_for_seconds: 0
---\n`;
            fs.writeFileSync(terminalFile, header);

            this.activeProcesses.set(pid, { child, terminalFile });

            let stdoutAcc = '';
            let stderrAcc = '';
            let completed = false;

            const appendToFile = (data) => {
                try {
                    fs.appendFileSync(terminalFile, data);
                } catch (e) {
                    console.error('Failed to write to terminal file', e);
                }
            };

            child.stdout.on('data', (data) => {
                const str = data.toString();
                stdoutAcc += str;
                appendToFile(str);
            });

            child.stderr.on('data', (data) => {
                const str = data.toString();
                stderrAcc += str;
                appendToFile(str);
            });

            child.on('error', (err) => {
                if (completed) return;
                completed = true;
                this.activeProcesses.delete(pid);
                appendToFile(`\n[Error: ${err.message}]\n`);
                resolve({ 
                    success: false, 
                    error: `Failed to start command: ${err.message}`,
                    pid,
                    terminal_file: terminalFile,
                    exit_code: -1
                });
            });

            child.on('close', (code) => {
                if (completed) return; // Already resolved (timeout or block satisfied)
                completed = true;
                this.activeProcesses.delete(pid);
                
                const elapsed = Date.now() - start;
                const footer = `\n---\nexit_code: ${code}\nelapsed_ms: ${elapsed}\n---`;
                appendToFile(footer);

                const ok = (code === 0);
                resolve({
                    success: ok,
                    pid,
                    terminal_file: terminalFile,
                    exit_code: code,
                    stdout: stdoutAcc,
                    stderr: stderrAcc,
                    elapsed_ms: elapsed,
                    command: commandToRun,
                    original_command: command,
                    alias_applied: aliasApplied,
                    working_directory: cwd,
                    backgrounded: false,
                    ...(ok ? {} : { error: (stderrAcc || `Command failed with exit code ${code}`) })
                });
            });

            // Block Logic
            setTimeout(() => {
                if (!completed) {
                    // Timeout reached, process still running -> Background it
                    completed = true; // Stop waiting for close event to resolve THIS promise
                    
                    // We DO NOT delete from activeProcesses here, it keeps running
                    // We just return early
                    resolve({
                        success: true,
                        backgrounded: true,
                        terminal_file: terminalFile,
                        pid: pid,
                        command: commandToRun,
                        original_command: command,
                        alias_applied: aliasApplied,
                        working_directory: cwd,
                        elapsed_ms: Date.now() - start,
                        message: `Command moved to background. Output tracking in ${terminalFile}`
                    });
                    
                    // Allow the process to continue running and writing to file
                    // The 'close' listener will still fire eventually to clean up map and write footer
                    child.removeAllListeners('close'); // Remove the resolution listener
                    child.on('close', (code) => {
                        this.activeProcesses.delete(pid);
                        const elapsed = Date.now() - start;
                        const footer = `\n---\nexit_code: ${code}\nelapsed_ms: ${elapsed}\n---`;
                        appendToFile(footer);
                    });
                }
            }, block_until_ms);
        });
    }

    killAll() {
        for (const [pid, { child }] of this.activeProcesses) {
            try {
                if (process.platform === 'win32') {
                    spawn('taskkill', ['/pid', pid, '/f', '/t']);
                } else {
                    child.kill();
                }
            } catch (e) {
                console.error(`Failed to kill process ${pid}`, e);
            }
        }
        this.activeProcesses.clear();
    }
}

export default new ShellService();
