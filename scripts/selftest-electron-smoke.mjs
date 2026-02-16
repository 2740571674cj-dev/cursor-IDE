import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';

const fail = (msg) => {
  throw new Error(msg);
};

const rmrf = (p) => {
  try {
    fs.rmSync(p, { recursive: true, force: true });
  } catch {
    // ignore
  }
};

const run = (cmd, args, opts = {}) => new Promise((resolve) => {
  const child = spawn(cmd, args, {
    ...opts,
    stdio: 'inherit',
    shell: opts.shell ?? false,
  });
  child.on('close', (code) => resolve({ code: code ?? 0 }));
});

const runNpm = async (npmArgs, opts = {}) => {
  if (process.platform === 'win32') {
    // Avoid spawning .cmd directly (can throw EINVAL). Use cmd.exe.
    const cmdLine = `npm ${npmArgs.map(a => String(a)).join(' ')}`;
    return await run('cmd.exe', ['/d', '/s', '/c', cmdLine], { ...opts, shell: false });
  }
  return await run('npm', npmArgs.map(a => String(a)), { ...opts, shell: false });
};

const main = async () => {
  const repo = process.cwd();

  // Ensure dist exists; smoke runs the packaged-like path (load dist/index.html).
  if (!fs.existsSync(path.join(repo, 'dist', 'index.html'))) {
    const r = await runNpm(['run', 'build'], { cwd: repo });
    if (r.code !== 0) fail(`npm run build failed: ${r.code}`);
  }

  const ws = path.join(os.tmpdir(), `cursor-ide-electron-smoke-${Date.now()}`);
  rmrf(ws);
  fs.mkdirSync(ws, { recursive: true });
  fs.writeFileSync(path.join(ws, 'seed.txt'), 'seed\n', 'utf-8');

  const env = {
    ...process.env,
    CURSOR_IDE_SMOKE_ELECTRON: '1',
    CURSOR_IDE_MOCK_LLM: '1',
    CURSOR_IDE_SMOKE_WS: ws,
    CURSOR_IDE_SMOKE_TIMEOUT_MS: String(process.env.CURSOR_IDE_SMOKE_TIMEOUT_MS || 90000),
  };
  // Ensure Electron runs as Electron even if the host environment has ELECTRON_RUN_AS_NODE set.
  delete env.ELECTRON_RUN_AS_NODE;

  // Reuse the repo's launcher to avoid Windows quoting pitfalls.
  const r = await runNpm(['run', 'electron:dev'], { cwd: repo, env });
  rmrf(ws);

  if (r.code !== 0) {
    process.exitCode = r.code;
    return;
  }

  console.log('SELFTEST_ELECTRON_SMOKE_OK');
};

main().catch((e) => {
  console.error('SELFTEST_ELECTRON_SMOKE_FAIL', e?.stack || e?.message || String(e));
  process.exitCode = 1;
});
