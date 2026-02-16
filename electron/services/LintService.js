import ShellService from './ShellService.js';
import path from 'path';
import fs from 'fs';

class LintService {
    async readLints(paths, context) {
        const ws = context?.workspacePath;
        if (!ws) return [];

        // 1. Try to detect project type
        const packageJsonPath = path.join(ws, 'package.json');
        let hasPackageJson = fs.existsSync(packageJsonPath);
        
        let cmd = '';
        if (hasPackageJson) {
            try {
                const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'));
                if (pkg.scripts && pkg.scripts.lint) {
                    cmd = 'npm run lint';
                }
            } catch (e) {
                // ignore
            }
        }

        if (!cmd) {
            // Fallback to tsc for TS projects
            const tsConfigPath = path.join(ws, 'tsconfig.json');
            if (fs.existsSync(tsConfigPath)) {
                // Use "tsc" directly (ShellService allowlist blocks "npx").
                cmd = 'tsc --noEmit --pretty false';
            }
        }

        if (!cmd) {
            return [{
                file: 'General',
                message: 'No lint script found (npm run lint) and no tsconfig.json found.',
                line: 0,
                col: 0
            }];
        }

        // 2. Execute
        // We use ShellService but need to capture output carefully
        // Linter usually exits with non-zero if there are errors, so we ignore exit code
        const result = await ShellService.execute({ 
            command: cmd, 
            working_directory: ws, 
            block_until_ms: 30000 
        }, { workspacePath: ws });

        // 3. Parse Output (Basic parsers)
        const output = (result.stdout || '') + '\n' + (result.stderr || '');
        return this._parseOutput(output, ws);
    }

    _parseOutput(output, ws) {
        const lints = [];
        const lines = output.split('\n');
        
        // TS Format: file.ts(1,2): error TS1234: Message
        const tsRegex = /^([^(]+)\((\d+),(\d+)\): (.*)$/;
        
        // ESLint compact: file.ts: line 1, col 2, Error - Message
        // ESLint unix: file.ts:1:2: Message
        const unixRegex = /^([^:]+):(\d+):(\d+): (.*)$/;

        for (const line of lines) {
            const cleanLine = line.trim();
            if (!cleanLine) continue;

            let match = tsRegex.exec(cleanLine);
            if (match) {
                lints.push({
                    file: match[1],
                    line: parseInt(match[2]),
                    col: parseInt(match[3]),
                    message: match[4]
                });
                continue;
            }

            match = unixRegex.exec(cleanLine);
            if (match) {
                lints.push({
                    file: match[1],
                    line: parseInt(match[2]),
                    col: parseInt(match[3]),
                    message: match[4]
                });
                continue;
            }
        }
        
        // If no structured lints found but there is output, return generic
        if (lints.length === 0 && output.length > 0 && output.length < 2000) {
             // Maybe return raw output if it's short?
        }
        
        return lints.slice(0, 50); // Limit
    }
}

export default new LintService();
