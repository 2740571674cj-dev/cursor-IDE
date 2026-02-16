/**
 * ProxyManager — 管理 codex-proapi 代理子进程的生命周期
 *
 * 能力：start / stop / status / ensureStarted
 * Windows 优先兼容 (PowerShell/cmd)
 */

import { spawn } from 'child_process';
import { existsSync } from 'fs';
import { join } from 'path';
import { BrowserWindow } from 'electron';

const DEFAULT_PORT = 1455;
const DEFAULT_TIMEOUT = 15_000;
const HEALTH_POLL_INTERVAL = 800;

/** @type {{ proc: import('child_process').ChildProcess | null, pid: number | null, port: number, startedAt: number | null, lastError: string, startMethod: string }} */
const state = {
    proc: null,
    pid: null,
    port: DEFAULT_PORT,
    startedAt: null,
    lastError: '',
    startMethod: '',
};

// ── helpers ─────────────────────────────────────────────

function broadcast(channel, data) {
    for (const w of BrowserWindow.getAllWindows()) {
        try { w.webContents.send(channel, data); } catch { /* window may be destroyed */ }
    }
}

function log(level, summary, details) {
    broadcast('activity:log', {
        type: level,
        summary,
        details,
        timestamp: Date.now(),
    });
}

async function healthCheck(port, timeoutMs = 4000) {
    const url = `http://localhost:${port}/health`;
    try {
        const resp = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
        return resp.ok;
    } catch {
        return false;
    }
}

function killProc() {
    if (!state.proc) return;
    try {
        // On Windows, killing the spawned process with `taskkill /T /F` ensures child trees die too.
        if (process.platform === 'win32' && state.pid) {
            spawn('taskkill', ['/T', '/F', '/PID', String(state.pid)], { stdio: 'ignore', shell: true });
        } else {
            state.proc.kill('SIGTERM');
        }
    } catch { /* already dead */ }
    state.proc = null;
    state.pid = null;
    state.startedAt = null;
}

// ── resolve start strategy ──────────────────────────────

function resolveStrategy(localDir) {
    const strategies = [];

    // 1. Global codex-proapi binary
    strategies.push({
        label: 'codex-proapi (global)',
        cmd: 'codex-proapi',
        args: [],
        cwd: undefined,
        shell: true,
    });

    // 2. npx codex-proapi
    strategies.push({
        label: 'npx codex-proapi',
        cmd: process.platform === 'win32' ? 'npx.cmd' : 'npx',
        args: ['-y', 'codex-proapi'],
        cwd: undefined,
        shell: true,
    });

    // 3. Local dir with package.json
    if (localDir && existsSync(join(localDir, 'package.json'))) {
        strategies.push({
            label: `npm start (${localDir})`,
            cmd: process.platform === 'win32' ? 'npm.cmd' : 'npm',
            args: ['start'],
            cwd: localDir,
            shell: true,
        });
    }

    return strategies;
}

// ── core API ────────────────────────────────────────────

async function start({ port = DEFAULT_PORT, localDir } = {}) {
    if (state.proc && state.pid) {
        // Already running — check health
        const ok = await healthCheck(port);
        if (ok) return { ok: true, pid: state.pid, port, method: state.startMethod };
        // Process exists but not healthy — kill and retry
        killProc();
    }

    state.port = port;
    state.lastError = '';

    const strategies = resolveStrategy(localDir);
    let lastErr = '';

    for (const s of strategies) {
        log('info', `尝试启动代理：${s.label}`, { cmd: s.cmd, args: s.args, cwd: s.cwd });
        try {
            const proc = spawn(s.cmd, s.args, {
                cwd: s.cwd,
                shell: s.shell,
                stdio: ['ignore', 'pipe', 'pipe'],
                detached: false,
                windowsHide: true,
                env: { ...process.env, PORT: String(port) },
            });

            let stderr = '';
            proc.stderr?.on('data', (d) => { stderr += d.toString().slice(-2000); });
            proc.stdout?.on('data', () => { /* drain */ });

            // Wait a bit for crash detection
            const crashed = await new Promise((resolve) => {
                const timer = setTimeout(() => resolve(false), 2000);
                proc.once('error', (err) => {
                    clearTimeout(timer);
                    lastErr = `${s.label}: ${err.message}`;
                    resolve(true);
                });
                proc.once('exit', (code) => {
                    if (code !== null && code !== 0) {
                        clearTimeout(timer);
                        lastErr = `${s.label}: 退出码 ${code}${stderr ? ' — ' + stderr.trim().slice(0, 200) : ''}`;
                        resolve(true);
                    }
                });
            });

            if (crashed) {
                try { proc.kill(); } catch { /* */ }
                continue;
            }

            // Process survived 2s — now poll health
            state.proc = proc;
            state.pid = proc.pid ?? null;
            state.startMethod = s.label;
            state.startedAt = Date.now();

            proc.on('exit', (code) => {
                log('warn', `代理进程退出 (${s.label}, PID ${state.pid}, code=${code})`, {});
                state.proc = null;
                state.pid = null;
                state.startedAt = null;
                broadcast('proxy:statusChanged', statusSync());
            });

            log('info', `代理进程已启动 (PID ${state.pid})，等待 /health …`, { pid: state.pid, method: s.label });
            return { ok: true, pid: state.pid, port, method: s.label };

        } catch (err) {
            lastErr = `${s.label}: ${err.message}`;
        }
    }

    state.lastError = lastErr || '所有启动方式均失败';
    log('error', `代理启动失败`, { error: state.lastError });
    return { ok: false, error: state.lastError };
}

function stop() {
    if (!state.proc) return { ok: true, wasRunning: false };
    const pid = state.pid;
    killProc();
    state.lastError = '';
    log('info', `已停止代理 (PID ${pid})`, {});
    broadcast('proxy:statusChanged', statusSync());
    return { ok: true, wasRunning: true, pid };
}

function statusSync() {
    return {
        running: !!(state.proc && state.pid),
        pid: state.pid,
        port: state.port,
        lastError: state.lastError,
        startMethod: state.startMethod,
        startedAt: state.startedAt,
    };
}

async function status() {
    const s = statusSync();
    if (s.running) {
        s.healthOk = await healthCheck(s.port);
    } else {
        // Check if something else is listening on the port
        s.healthOk = await healthCheck(s.port);
        if (s.healthOk) s.running = true; // External process
    }
    return s;
}

async function ensureStarted({ port = DEFAULT_PORT, localDir, timeoutMs = DEFAULT_TIMEOUT } = {}) {
    // Quick check: already healthy?
    if (await healthCheck(port)) {
        return { ok: true, alreadyRunning: true, port, latencyMs: 0 };
    }

    const t0 = Date.now();
    const startResult = await start({ port, localDir });
    if (!startResult.ok) {
        return { ok: false, error: startResult.error, latencyMs: Date.now() - t0 };
    }

    // Poll health until timeout
    const deadline = t0 + timeoutMs;
    while (Date.now() < deadline) {
        if (await healthCheck(port, 2000)) {
            const latency = Date.now() - t0;
            log('info', `代理健康检查通过 (${latency}ms)`, { port, pid: state.pid });
            broadcast('proxy:statusChanged', statusSync());
            return { ok: true, alreadyRunning: false, port, pid: state.pid, latencyMs: latency, method: startResult.method };
        }
        await new Promise(r => setTimeout(r, HEALTH_POLL_INTERVAL));

        // Check if process died
        if (!state.proc || state.proc.exitCode !== null) {
            state.lastError = '代理进程已退出';
            return { ok: false, error: state.lastError, latencyMs: Date.now() - t0 };
        }
    }

    state.lastError = `健康检查超时 (${timeoutMs}ms)`;
    log('error', state.lastError, { port, pid: state.pid });
    return { ok: false, error: state.lastError, latencyMs: Date.now() - t0 };
}

export default { start, stop, status, ensureStarted };
