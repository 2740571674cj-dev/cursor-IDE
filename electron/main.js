import { createRequire } from 'module';
const require = createRequire(import.meta.url);
// Work around Electron/Node ESM->CJS translation bug on some environments:
// use CJS require() for the built-in Electron module instead of ESM import.
// (Direct `import ... from 'electron'` can crash during CJS export preparse.)
const electron = require('electron');
const { app, BrowserWindow, ipcMain, dialog } = electron;
import path from 'path';
import url from 'url';
import fsPromises from 'fs/promises';
import AgentOrchestrator from './services/AgentOrchestrator.js';
import ShadowManager from './services/ShadowManager.js';

const { dirname, join } = path;
const { fileURLToPath } = url;
const { readdir, readFile, stat } = fsPromises;

// Get current directory
const __dirname = dirname(fileURLToPath(import.meta.url));

function createWindow() {
    const isSmoke = process.env.CURSOR_IDE_SMOKE_ELECTRON === '1';
    const win = new BrowserWindow({
        width: 1200,
        height: 800,
        show: !isSmoke,
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false, // For simplicity in this local project
        },
        title: "Cursor IDE Clone",
        autoHideMenuBar: true,
    });

    const isDev = process.env.NODE_ENV === 'development';

    if (isDev) {
        win.loadURL('http://localhost:5173');
        win.webContents.openDevTools();
    } else {
        win.loadFile(join(__dirname, '../dist/index.html'));
    }

    // In smoke mode, show only if needed (we keep it hidden by default).
    if (isSmoke) {
        win.once('ready-to-show', () => {
            // keep hidden
        });
    }
}

// IPC Handlers for File System Access

// 1. Select Directory
ipcMain.handle('workspace:selectDirectory', async () => {
    const result = await dialog.showOpenDialog({
        properties: ['openDirectory'],
    });
    return result.canceled ? null : result.filePaths[0];
});

// 2. Get Directory Tree
const IGNORED_DIRS = ['.git', 'node_modules', 'dist', 'out', 'release', '.DS_Store', 'coverage'];

async function scanDirectory(dirPath, rootPath, depth = 0) {
    if (depth > 5) return []; // Limit recursion depth
    let entries;
    try {
        entries = await readdir(dirPath, { withFileTypes: true });
    } catch (err) {
        console.error('Failed to read dir:', dirPath, err);
        return [];
    }

    const nodes = [];

    // Sort: folders first, then files
    entries.sort((a, b) => {
        if (a.isDirectory() === b.isDirectory()) return a.name.localeCompare(b.name);
        return a.isDirectory() ? -1 : 1;
    });

    for (const entry of entries) {
        if (IGNORED_DIRS.includes(entry.name) || entry.name.startsWith('.')) continue;

        const fullPath = join(dirPath, entry.name);
        // Calculate relative path from the root workspace folder
        // On Windows join might use backslashes, let's normalize if needed or just keep OS path
        // For display we use `name`, for reading we use `relPath` or construct it.
        // Let's store `relPath` relative to the workspace root.
        // However, standard `path.relative` is probably better. 
        // For simplicity: just pass fullPath or relative path. 
        // Let's pass the RELATIVE path so the frontend can display it easily if needed,
        // but frontend will use `name` for display.
        // ACTUALLY, sidebar just needs hierarchal structure. 
        // Let's store `path` as the full absolute path to be safe for `readFile`.

        const node = {
            name: entry.name,
            type: entry.isDirectory() ? 'folder' : 'file',
            path: fullPath,
        };

        if (entry.isDirectory()) {
            node.children = await scanDirectory(fullPath, rootPath, depth + 1);
        }

        nodes.push(node);
    }

    return nodes;
}

ipcMain.handle('workspace:getTree', async (event, workspacePath) => {
    if (!workspacePath) return [];
    try {
        return await scanDirectory(workspacePath, workspacePath);
    } catch (err) {
        console.error('Error scanning workspace:', err);
        return [];
    }
});

// 3. Read File
ipcMain.handle('workspace:readFile', async (event, filePath) => {
    if (!filePath) return '';
    try {
        // Check file stats first
        const stats = await stat(filePath);
        if (stats.size > 1024 * 1024) { // 1MB limit
            return 'File is too large to display ( > 1MB )';
        }
        const content = await readFile(filePath, 'utf-8');
        return content;
    } catch (err) {
        return `Error reading file: ${err.message}`;
    }
});

// 4. LLM Chat
ipcMain.handle('llm:chatStart', async (event, payload) => {
    try {
        return await AgentOrchestrator.start(event, payload);
    } catch (error) {
        console.error('LLM Start Error:', error);
        throw error;
    }
});

ipcMain.handle('llm:abort', async () => {
    AgentOrchestrator.abort();
});

ipcMain.handle('llm:resetSession', async (event, { sessionId }) => {
    // Import dynamically or move import to top (ShadowManager is top, SessionStore needed)
    // I'll add import to top via separate chunk or assume it's there.
    // Actually I need to import SessionStore at top.
    const { default: SessionStore } = await import('./services/SessionStore.js');
    SessionStore.clearSession(sessionId);
    return true;
});

// App lifecycle helpers (used by automated smoke test)
ipcMain.handle('app:quitWithCode', async (event, { code }) => {
    const exitCode = Number.isFinite(code) ? code : 0;
    // exit immediately; avoids hanging on open handles in tests
    app.exit(exitCode);
    return true;
});

// Shadow Workspace IPC
ipcMain.handle('shadow:getPendingChanges', (event, workspacePath) => {
    return ShadowManager.getPendingChanges(workspacePath);
});

ipcMain.handle('shadow:commit', (event, workspacePath) => {
    ShadowManager.commit(workspacePath);
    return true;
});

ipcMain.handle('shadow:discard', (event, workspacePath) => {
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
