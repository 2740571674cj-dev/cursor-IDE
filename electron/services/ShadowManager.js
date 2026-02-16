import fs from 'fs';
import path from 'path';

/**
 * Snapshot configuration (v3.0)
 */
const SNAPSHOT_CONFIG = {
    dirName: '.cursor-ide/snapshots',
    ttlMs: 7 * 24 * 60 * 60 * 1000,   // 7 days
    maxTotalSize: 512 * 1024 * 1024,    // 512 MB
    maxTotalCount: 200,
    maxPerFile: 20,
};

class ShadowManager {
    constructor() {
        // Map<workspacePath, Map<relativePath, ShadowEntry>>
        this.shadows = new Map();
    }

    _getWorkspaceShadows(workspacePath) {
        if (!this.shadows.has(workspacePath)) {
            this.shadows.set(workspacePath, new Map());
        }
        return this.shadows.get(workspacePath);
    }

    deleteFileInWorkspace(workspacePath, absolutePath) {
        const shadows = this._getWorkspaceShadows(workspacePath);
        const relativePath = path.relative(workspacePath, absolutePath);
        shadows.set(relativePath, { op: 'delete' });
    }

    writeFileInWorkspace(workspacePath, absolutePath, content) {
        const shadows = this._getWorkspaceShadows(workspacePath);
        const relativePath = path.relative(workspacePath, absolutePath);
        shadows.set(relativePath, { op: 'write', content });
    }

    readFile(workspacePath, absolutePath) {
        const shadows = this._getWorkspaceShadows(workspacePath);
        const relativePath = path.relative(workspacePath, absolutePath);

        if (shadows.has(relativePath)) {
            const entry = shadows.get(relativePath);
            if (entry && typeof entry === 'object' && entry.op === 'delete') {
                throw new Error(`File deleted in shadow: ${absolutePath}`);
            }
            if (entry && typeof entry === 'object' && entry.op === 'write') {
                return entry.content || '';
            }
            if (typeof entry === 'string') return entry;
            return '';
        }

        if (fs.existsSync(absolutePath)) {
            return fs.readFileSync(absolutePath, 'utf-8');
        }
        throw new Error(`File not found: ${absolutePath}`);
    }

    getPendingChanges(workspacePath) {
        const shadows = this._getWorkspaceShadows(workspacePath);
        const changes = [];
        for (const [relPath, entry] of shadows.entries()) {
            const op = (entry && typeof entry === 'object' && entry.op) ? entry.op : 'write';
            const content = (entry && typeof entry === 'object' && entry.op === 'write') ? (entry.content || '') : (typeof entry === 'string' ? entry : '');
            changes.push({
                path: relPath,
                op,
                content: content,
                absolutePath: path.join(workspacePath, relPath)
            });
        }
        return changes;
    }

    // ── Snapshot: save current file state before overwriting ──

    /**
     * Create a snapshot of the current disk content for all pending changes.
     * Called before auto-commit in semi-auto/full-auto modes.
     */
    async snapshot(workspacePath) {
        const snapDir = path.join(workspacePath, SNAPSHOT_CONFIG.dirName);
        const shadows = this._getWorkspaceShadows(workspacePath);
        const timestamp = Date.now();
        const created = [];

        for (const [relPath] of shadows.entries()) {
            const absPath = path.join(workspacePath, relPath);
            try {
                if (!fs.existsSync(absPath)) continue; // New file, no need to snapshot

                const content = fs.readFileSync(absPath, 'utf-8');
                const safeRel = relPath.replace(/[\\/]/g, '__');
                const snapFileName = `${safeRel}.${timestamp}.snap`;
                const snapPath = path.join(snapDir, snapFileName);

                fs.mkdirSync(snapDir, { recursive: true });
                fs.writeFileSync(snapPath, content, 'utf-8');
                created.push(snapPath);
            } catch {
                // Best-effort: skip files that can't be read
            }
        }

        // Run GC asynchronously after snapshotting
        setImmediate(() => this._gc(workspacePath).catch(() => { }));

        return { count: created.length, timestamp };
    }

    /**
     * Garbage collection for snapshots.
     * Order: expired first (>TTL), then LRU until within limits.
     */
    async _gc(workspacePath) {
        const startTime = Date.now();
        const snapDir = path.join(workspacePath, SNAPSHOT_CONFIG.dirName);
        if (!fs.existsSync(snapDir)) return { deleted: 0, elapsed: 0 };

        let files;
        try {
            files = fs.readdirSync(snapDir)
                .filter(f => f.endsWith('.snap'))
                .map(f => {
                    const full = path.join(snapDir, f);
                    const stat = fs.statSync(full);
                    // Extract source file name from snapshot filename (before last timestamp)
                    const parts = f.replace('.snap', '').split('.');
                    const sourceFile = parts.slice(0, -1).join('.');
                    return { name: f, path: full, size: stat.size, mtime: stat.mtimeMs, sourceFile };
                })
                .sort((a, b) => b.mtime - a.mtime); // newest first
        } catch {
            return { deleted: 0, elapsed: 0 };
        }

        let deleted = 0;
        const now = Date.now();

        // Phase 1: Delete expired (> TTL)
        for (let i = files.length - 1; i >= 0; i--) {
            if (now - files[i].mtime > SNAPSHOT_CONFIG.ttlMs) {
                try { fs.rmSync(files[i].path, { force: true }); } catch { /* */ }
                files.splice(i, 1);
                deleted++;
            }
        }

        // Phase 2: Enforce per-file limit (keep newest N per source file)
        const perFile = new Map();
        for (const f of files) {
            const list = perFile.get(f.sourceFile) || [];
            list.push(f);
            perFile.set(f.sourceFile, list);
        }
        for (const [, list] of perFile) {
            if (list.length > SNAPSHOT_CONFIG.maxPerFile) {
                // list is already sorted newest-first
                const toDel = list.slice(SNAPSHOT_CONFIG.maxPerFile);
                for (const f of toDel) {
                    try { fs.rmSync(f.path, { force: true }); } catch { /* */ }
                    const idx = files.indexOf(f);
                    if (idx >= 0) files.splice(idx, 1);
                    deleted++;
                }
            }
        }

        // Phase 3: Enforce total count limit (LRU – remove oldest)
        while (files.length > SNAPSHOT_CONFIG.maxTotalCount) {
            const oldest = files.pop();
            if (oldest) {
                try { fs.rmSync(oldest.path, { force: true }); } catch { /* */ }
                deleted++;
            }
        }

        // Phase 4: Enforce total size limit (LRU – remove oldest)
        let totalSize = files.reduce((sum, f) => sum + f.size, 0);
        while (totalSize > SNAPSHOT_CONFIG.maxTotalSize && files.length > 0) {
            const oldest = files.pop();
            if (oldest) {
                totalSize -= oldest.size;
                try { fs.rmSync(oldest.path, { force: true }); } catch { /* */ }
                deleted++;
            }
        }

        const elapsed = Date.now() - startTime;
        if (deleted > 0) {
            console.log(`[ShadowManager] GC: deleted ${deleted} snapshots in ${elapsed}ms (remaining: ${files.length}, size: ${(totalSize / 1024 / 1024).toFixed(1)}MB)`);
        }
        return { deleted, elapsed, remaining: files.length, totalSizeMB: totalSize / 1024 / 1024 };
    }

    /**
     * Run GC on startup (called from main.js).
     */
    async gcOnStartup(workspacePath) {
        if (!workspacePath) return;
        return this._gc(workspacePath);
    }

    commit(workspacePath) {
        const shadows = this._getWorkspaceShadows(workspacePath);
        for (const [relPath, entry] of shadows.entries()) {
            const absPath = path.join(workspacePath, relPath);
            if (entry && typeof entry === 'object' && entry.op === 'delete') {
                try {
                    fs.rmSync(absPath, { force: true });
                } catch {
                    // ignore
                }
                continue;
            }

            const content = (entry && typeof entry === 'object' && entry.op === 'write') ? (entry.content || '') : (typeof entry === 'string' ? entry : '');
            fs.mkdirSync(path.dirname(absPath), { recursive: true });
            fs.writeFileSync(absPath, content, 'utf-8');
        }
        shadows.clear();
    }

    /**
     * Auto-commit with snapshot (for semi-auto / full-auto modes).
     * 1. Snapshot current disk state
     * 2. Commit pending changes
     */
    async autoCommit(workspacePath) {
        const snapResult = await this.snapshot(workspacePath);
        this.commit(workspacePath);
        return snapResult;
    }

    discard(workspacePath) {
        const shadows = this._getWorkspaceShadows(workspacePath);
        shadows.clear();
    }
}

export default new ShadowManager();
export { SNAPSHOT_CONFIG };
