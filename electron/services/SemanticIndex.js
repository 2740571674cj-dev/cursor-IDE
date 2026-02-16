import path from 'path';
import { glob } from 'glob';
import ShadowManager from './ShadowManager.js';

// Lightweight "semantic-ish" search via BM25 over file chunks.
// This is intentionally local and does not require an embeddings endpoint.
class SemanticIndex {
    constructor() {
        // Map<workspacePath, Index>
        this.indexes = new Map();
    }

    _tokenize(text) {
        const s = String(text || '')
            // Split common identifier boundaries to improve matching without embeddings.
            .replace(/([a-z])([A-Z])/g, '$1 $2')
            .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
            .toLowerCase();
        return s
            .split(/[^a-z0-9_]+/g)
            .filter(t => t.length >= 2);
    }

    _getShadowSignature(workspacePath) {
        // Rebuild the index when pending changes set changes.
        // This is coarse but sufficient for a minimal implementation.
        const pending = ShadowManager.getPendingChanges(workspacePath);
        return pending.map(c => c.path).sort().join('|');
    }

    async _buildIndex(workspacePath) {
        const exts = '{ts,tsx,js,jsx,mjs,cjs,py,md,json,txt,css,html,yml,yaml,toml,rs,go,java,kt,cs}';
        const ignore = [
            '**/.git/**',
            '**/node_modules/**',
            '**/dist/**',
            '**/release/**',
            '**/out/**',
            '**/coverage/**',
            '**/.next/**',
        ];

        const files = await glob(`**/*.${exts}`, {
            cwd: workspacePath,
            absolute: true,
            nodir: true,
            dot: false,
            ignore,
        });

        const maxFiles = 1500;

        // Heuristic ranking: prioritize likely entrypoints and source folders.
        const importantNames = new Set([
            'package.json',
            'tsconfig.json',
            'tsconfig.app.json',
            'vite.config.ts',
            'vite.config.js',
            'electron/main.cjs',
            'electron/main.js',
            'README.md',
        ]);

        const scoredFiles = files.map((abs) => {
            const rel = path.relative(workspacePath, abs).replace(/\\/g, '/');
            const base = path.basename(rel);
            let score = 0;
            if (importantNames.has(rel) || importantNames.has(base)) score += 200;
            if (rel.startsWith('src/')) score += 100;
            if (rel.startsWith('electron/')) score += 90;
            if (rel.includes('/packages/') || rel.includes('/apps/')) score += 40;
            if (rel.includes('/test') || rel.includes('__tests__')) score -= 20;
            if (rel.includes('/generated/') || rel.includes('/vendor/')) score -= 30;
            return { abs, rel, score };
        });

        scoredFiles.sort((a, b) => {
            if (b.score !== a.score) return b.score - a.score;
            return a.rel.localeCompare(b.rel);
        });

        const fileList = scoredFiles.slice(0, maxFiles).map(x => x.abs);

        const chunkSize = 80; // lines
        const overlap = 10;   // lines
        const maxCharsPerChunk = 8000;
        const maxChunks = 8000;

        const chunks = [];
        for (const absPath of fileList) {
            let content;
            try {
                content = ShadowManager.readFile(workspacePath, absPath);
            } catch {
                continue;
            }

            if (!content || content.length > 400_000) continue; // skip very large files

            const lines = content.split('\n');
            for (let start = 0; start < lines.length; start += (chunkSize - overlap)) {
                const end = Math.min(lines.length, start + chunkSize);
                const slice = lines.slice(start, end);
                let text = slice.join('\n');
                if (text.length > maxCharsPerChunk) {
                    text = text.slice(0, maxCharsPerChunk) + '\n...(truncated)';
                }

                const relPath = path.relative(workspacePath, absPath);
                // Add some path tokens to help locate the right file in large repos.
                const tokens = [
                    ...this._tokenize(text),
                    ...this._tokenize(relPath.replace(/[\\/]/g, ' ')),
                ];
                chunks.push({
                    relPath,
                    absPath,
                    startLine: start + 1,
                    endLine: end,
                    text,
                    tokens,
                });
                if (chunks.length >= maxChunks) break;
            }
            if (chunks.length >= maxChunks) break;
        }

        // Document frequency for BM25
        const df = new Map();
        let totalLen = 0;

        for (const ch of chunks) {
            totalLen += ch.tokens.length;
            const uniq = new Set(ch.tokens);
            for (const t of uniq) {
                df.set(t, (df.get(t) || 0) + 1);
            }
        }

        const avgLen = chunks.length ? totalLen / chunks.length : 1;
        return { chunks, df, avgLen };
    }

    async ensureIndex(workspacePath) {
        const signature = this._getShadowSignature(workspacePath);
        const existing = this.indexes.get(workspacePath);
        if (existing && existing.signature === signature) return existing;

        const built = await this._buildIndex(workspacePath);
        const idx = { ...built, signature, builtAt: Date.now() };
        this.indexes.set(workspacePath, idx);
        return idx;
    }

    _bm25Score(queryTokens, chunkTokens, df, avgLen, docCount) {
        const k1 = 1.5;
        const b = 0.75;

        const tf = new Map();
        for (const t of chunkTokens) tf.set(t, (tf.get(t) || 0) + 1);

        const dl = chunkTokens.length || 1;
        let score = 0;

        for (const t of queryTokens) {
            const f = tf.get(t) || 0;
            if (f === 0) continue;
            const n = df.get(t) || 0;
            const idf = Math.log(1 + (docCount - n + 0.5) / (n + 0.5));
            const denom = f + k1 * (1 - b + b * (dl / avgLen));
            score += idf * ((f * (k1 + 1)) / denom);
        }
        return score;
    }

    async search({ workspacePath, query, top_k = 5, target_directories = [] }) {
        const idx = await this.ensureIndex(workspacePath);
        const qTokens = this._tokenize(query);
        if (qTokens.length === 0) return [];

        // Optionally restrict to target directories (absolute paths inside workspace).
        const restricted = Array.isArray(target_directories) && target_directories.length > 0;
        const dirRelPrefixes = restricted
            ? target_directories
                .map(abs => path.relative(workspacePath, abs))
                .filter(rel => rel && !rel.startsWith('..'))
                .map(rel => rel.replace(/\\/g, '/') + '/')
            : [];

        const docCount = idx.chunks.length || 1;
        const scored = [];
        for (const ch of idx.chunks) {
            if (restricted) {
                const relNorm = (ch.relPath || '').replace(/\\/g, '/');
                const ok = dirRelPrefixes.some(prefix => relNorm === prefix.slice(0, -1) || relNorm.startsWith(prefix));
                if (!ok) continue;
            }
            const score = this._bm25Score(qTokens, ch.tokens, idx.df, idx.avgLen, docCount);
            if (score > 0) scored.push({ score, ch });
        }

        scored.sort((a, b) => b.score - a.score);
        return scored.slice(0, Math.max(1, Math.min(20, top_k))).map(({ score, ch }) => ({
            score,
            path: ch.relPath,
            start_line: ch.startLine,
            end_line: ch.endLine,
            preview: ch.text,
        }));
    }
}

export default new SemanticIndex();
