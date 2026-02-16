const electron = require('electron');
const { app, BrowserWindow, ipcMain, dialog } = electron;

const path = require('path');
const { join } = path;
const { readdir, readFile, stat } = require('fs/promises');

if (!app || !ipcMain || !BrowserWindow) {
  console.error(
    '[FATAL] Electron main APIs are unavailable. ' +
    'If you have ELECTRON_RUN_AS_NODE set in your environment, unset it and try again.'
  );
  process.exit(1);
}

// Lazy-load ESM services from the CJS entrypoint to avoid ESM import issues with the Electron built-in module
// in some environments.
const AgentOrchestratorP = import('./services/AgentOrchestrator.js').then((m) => m.default);
const ShadowManagerP = import('./services/ShadowManager.js').then((m) => m.default);
const PreflightServiceP = import('./services/PreflightService.js').then((m) => m.default);
const ProxyManagerP = import('./services/ProxyManager.js').then((m) => m.default);

function createWindow() {
  const isSmoke = process.env.CURSOR_IDE_SMOKE_ELECTRON === '1';
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    show: !isSmoke,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
    title: 'Cursor IDE Clone',
    autoHideMenuBar: true,
  });

  const isDev = process.env.NODE_ENV === 'development';
  if (isDev) {
    win.loadURL('http://localhost:5173');
    win.webContents.openDevTools();
  } else {
    win.loadFile(join(__dirname, '../dist/index.html'));
  }

  if (isSmoke) {
    win.once('ready-to-show', () => {
      // keep hidden
    });
  }
}

// IPC Handlers for File System Access
ipcMain.handle('workspace:selectDirectory', async () => {
  const result = await dialog.showOpenDialog({ properties: ['openDirectory'] });
  return result.canceled ? null : result.filePaths[0];
});

const IGNORED_DIRS = ['.git', 'node_modules', 'dist', 'out', 'release', '.DS_Store', 'coverage'];

async function scanDirectory(dirPath, depth = 0, showHidden = false) {
  if (depth > 5) return [];
  let entries;
  try {
    entries = await readdir(dirPath, { withFileTypes: true });
  } catch (err) {
    console.error('Failed to read dir:', dirPath, err);
    return [];
  }

  const nodes = [];
  entries.sort((a, b) => {
    if (a.isDirectory() === b.isDirectory()) return a.name.localeCompare(b.name);
    return a.isDirectory() ? -1 : 1;
  });

  for (const entry of entries) {
    if (IGNORED_DIRS.includes(entry.name)) continue;
    if (!showHidden && entry.name.startsWith('.')) continue;
    const fullPath = join(dirPath, entry.name);
    const node = { name: entry.name, type: entry.isDirectory() ? 'folder' : 'file', path: fullPath };
    if (entry.isDirectory()) node.children = await scanDirectory(fullPath, depth + 1, showHidden);
    nodes.push(node);
  }

  return nodes;
}

ipcMain.handle('workspace:getTree', async (_event, arg) => {
  // Backward compatible:
  // - invoke('workspace:getTree', 'C:\\path')
  // - invoke('workspace:getTree', { workspacePath: 'C:\\path', showHidden: true })
  const workspacePath = typeof arg === 'string' ? arg : (arg && typeof arg === 'object' ? arg.workspacePath : '');
  const showHidden = !!(arg && typeof arg === 'object' && arg.showHidden);
  if (!workspacePath) return [];
  try {
    return await scanDirectory(workspacePath, 0, showHidden);
  } catch (err) {
    console.error('Error scanning workspace:', err);
    return [];
  }
});

// Best-effort filesystem watcher to keep the explorer tree fresh.
// Windows supports recursive fs.watch; other platforms may not.
const fs = require('fs');
const workspaceWatchers = new Map(); // workspacePath -> { watcher, debounceTimer }

ipcMain.handle('workspace:watch', async (_event, workspacePath) => {
  if (!workspacePath) return false;
  if (workspaceWatchers.has(workspacePath)) return true;

  try {
    let debounceTimer = null;
    const watcher = fs.watch(workspacePath, { recursive: process.platform === 'win32' }, (_eventType, filename) => {
      // Avoid spamming rescans on high-churn internal logs.
      const fn = String(filename || '');
      if (/^\.cursor-ide[\\/](terminals|logs)[\\/]/i.test(fn) || fn.startsWith('.cursor-ide\\terminals') || fn.startsWith('.cursor-ide/terminals')) {
        return;
      }
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        for (const w of BrowserWindow.getAllWindows()) {
          w.webContents.send('workspace:changed', { workspacePath, filename: filename || null });
        }
      }, 150);
    });
    workspaceWatchers.set(workspacePath, { watcher, debounceTimer });
    return true;
  } catch (e) {
    console.error('Failed to watch workspace:', workspacePath, e);
    return false;
  }
});

ipcMain.handle('workspace:unwatch', async (_event, workspacePath) => {
  const item = workspaceWatchers.get(workspacePath);
  if (!item) return true;
  try {
    if (item.debounceTimer) clearTimeout(item.debounceTimer);
    item.watcher.close();
  } catch {
    // ignore
  }
  workspaceWatchers.delete(workspacePath);
  return true;
});

ipcMain.handle('workspace:readFile', async (_event, filePath) => {
  if (!filePath) return '';
  try {
    const stats = await stat(filePath);
    if (stats.size > 1024 * 1024) return 'File is too large to display ( > 1MB )';
    return await readFile(filePath, 'utf-8');
  } catch (err) {
    return `Error reading file: ${err.message}`;
  }
});

ipcMain.handle('llm:chatStart', async (event, payload) => {
  const AgentOrchestrator = await AgentOrchestratorP;
  return await AgentOrchestrator.start(event, payload);
});

ipcMain.handle('llm:abort', async () => {
  const AgentOrchestrator = await AgentOrchestratorP;
  AgentOrchestrator.abort();
});

ipcMain.handle('llm:preflight', async (_event, payload) => {
  const PreflightService = await PreflightServiceP;
  return await PreflightService.preflight(payload);
});

ipcMain.handle('proxy:status', async () => {
  const ProxyManager = await ProxyManagerP;
  return await ProxyManager.status();
});

ipcMain.handle('proxy:start', async (_event, opts) => {
  const ProxyManager = await ProxyManagerP;
  return await ProxyManager.start(opts || {});
});

ipcMain.handle('proxy:stop', async () => {
  const ProxyManager = await ProxyManagerP;
  return ProxyManager.stop();
});

ipcMain.handle('proxy:ensureStarted', async (_event, opts) => {
  const ProxyManager = await ProxyManagerP;
  return await ProxyManager.ensureStarted(opts || {});
});

// ── Workspace: Clone Repo ──
ipcMain.handle('workspace:cloneRepo', async (_event, { url }) => {
  if (!url) return { ok: false, error: 'URL is required' };
  try {
    // Ask the user where to clone
    const result = await dialog.showOpenDialog({ properties: ['openDirectory'], title: 'Select clone destination' });
    if (result.canceled || !result.filePaths[0]) return { ok: false, error: 'Cancelled' };
    const dest = result.filePaths[0];
    const { exec } = require('child_process');
    return await new Promise((resolve) => {
      exec(`git clone ${url}`, { cwd: dest, timeout: 120_000 }, (err, _stdout, stderr) => {
        if (err) {
          resolve({ ok: false, error: stderr || err.message });
        } else {
          // Determine cloned folder name from URL
          const repoName = url.replace(/\.git$/, '').split('/').pop() || 'repo';
          resolve({ ok: true, path: join(dest, repoName) });
        }
      });
    });
  } catch (e) {
    return { ok: false, error: String(e) };
  }
});

// ── Workspace: SSH Connect (placeholder) ──
ipcMain.handle('workspace:sshConnect', async (_event, { host }) => {
  console.log('[SSH] Connect requested for:', host);
  // Placeholder – SSH remote workspace support is not yet implemented.
  return { ok: false, error: 'SSH 远程连接功能尚在开发中' };
});

ipcMain.handle('llm:resetSession', async (_event, { sessionId }) => {
  const { default: SessionStore } = await import('./services/SessionStore.js');
  SessionStore.clearSession(sessionId);
  return true;
});

ipcMain.handle('app:quitWithCode', async (_event, { code }) => {
  const exitCode = Number.isFinite(code) ? code : 0;
  app.exit(exitCode);
  return true;
});

ipcMain.handle('shadow:getPendingChanges', async (_event, workspacePath) => {
  const ShadowManager = await ShadowManagerP;
  return ShadowManager.getPendingChanges(workspacePath);
});

ipcMain.handle('shadow:commit', async (_event, workspacePath) => {
  const ShadowManager = await ShadowManagerP;
  ShadowManager.commit(workspacePath);
  return true;
});

ipcMain.handle('shadow:discard', async (_event, workspacePath) => {
  const ShadowManager = await ShadowManagerP;
  ShadowManager.discard(workspacePath);
  return true;
});

app.whenReady().then(() => {
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
