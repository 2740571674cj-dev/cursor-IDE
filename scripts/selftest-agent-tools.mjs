import fs from 'fs';
import path from 'path';
import os from 'os';

import ToolRegistry from '../electron/services/ToolRegistry.js';
import ShadowManager from '../electron/services/ShadowManager.js';

const fail = (msg) => {
  throw new Error(msg);
};

const assert = (cond, msg) => {
  if (!cond) fail(msg);
};

const rmrf = (p) => {
  try {
    fs.rmSync(p, { recursive: true, force: true });
  } catch {
    // ignore
  }
};

const readUtf8 = (p) => fs.readFileSync(p, 'utf-8');

const main = async () => {
  const ws = path.join(os.tmpdir(), `cursor-ide-selftest-${Date.now()}`);
  rmrf(ws);
  fs.mkdirSync(ws, { recursive: true });

  const ctx = { workspacePath: ws, readonly: false, sessionId: 'selftest-session' };

  // Write -> Read (shadow) -> Commit -> Read (disk)
  {
    const r1 = await ToolRegistry.execute('Write', { path: 'a.txt', contents: 'hello\nworld\n' }, ctx);
    assert(r1?.success === true, 'Write should succeed');

    const r2 = await ToolRegistry.execute('Read', { path: 'a.txt', offset: 1, limit: 3 }, ctx);
    assert(r2?.success === true, 'Read should succeed');
    assert(String(r2.output).includes('1|hello'), 'Read should include shadow content');

    const pending = ShadowManager.getPendingChanges(ws);
    assert(pending.some(c => c.path.replace(/\\/g, '/') === 'a.txt'), 'Pending changes should include a.txt');

    ShadowManager.commit(ws);
    assert(fs.existsSync(path.join(ws, 'a.txt')), 'Commit should write a.txt to disk');
    assert(readUtf8(path.join(ws, 'a.txt')).includes('hello'), 'Disk content should match');
  }

  // StrReplace -> shadow -> commit
  {
    const r = await ToolRegistry.execute('StrReplace', {
      path: 'a.txt',
      old_string: 'world',
      new_string: 'cursor',
      replace_all: false,
    }, ctx);
    assert(r?.success === true, 'StrReplace should succeed');

    const rr = await ToolRegistry.execute('Read', { path: 'a.txt', offset: 1, limit: 5 }, ctx);
    assert(String(rr.output).includes('cursor'), 'Shadow should contain replaced text');

    ShadowManager.commit(ws);
    assert(readUtf8(path.join(ws, 'a.txt')).includes('cursor'), 'Commit should persist StrReplace');
  }

  // Delete -> shadow delete -> commit delete
  {
    const r = await ToolRegistry.execute('Delete', { path: 'a.txt' }, ctx);
    assert(r?.success === true, 'Delete should succeed');

    const pending = ShadowManager.getPendingChanges(ws);
    const del = pending.find(c => c.path.replace(/\\/g, '/') === 'a.txt');
    assert(del && del.op === 'delete', 'Pending change should mark delete op');

    ShadowManager.commit(ws);
    assert(!fs.existsSync(path.join(ws, 'a.txt')), 'Commit should remove file from disk');
  }

  // Glob
  {
    fs.writeFileSync(path.join(ws, 'x.ts'), 'export const x = 1;\n', 'utf-8');
    fs.mkdirSync(path.join(ws, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'sub', 'y.ts'), 'export const y = 2;\n', 'utf-8');

    const r = await ToolRegistry.execute('Glob', { glob_pattern: '**/*.ts' }, ctx);
    assert(r?.success === true, 'Glob should succeed');
    const out = String(r.output || '');
    assert(out.includes('x.ts') && out.includes('y.ts'), 'Glob should list ts files');
  }

  // Grep (rg-backed)
  {
    fs.writeFileSync(path.join(ws, 'grep.txt'), 'hello world\nbye\n', 'utf-8');
    const r = await ToolRegistry.execute('Grep', { pattern: 'hello', path: ws, output_mode: 'content' }, ctx);
    assert(r?.success === true, 'Grep should succeed');
    assert(r.output_mode === 'content', 'Grep output_mode should be content');
    assert(Array.isArray(r.results), 'Grep results should be array');
  }

  // SemanticSearch (BM25)
  {
    fs.writeFileSync(path.join(ws, 'sem.ts'), 'export function add(a:number,b:number){return a+b}\n', 'utf-8');
    const r = await ToolRegistry.execute('SemanticSearch', { query: 'add numbers', target_directories: [], num_results: 3 }, ctx);
    assert(r?.success === true, 'SemanticSearch should succeed');
    assert(r.output && Array.isArray(r.output.results), 'SemanticSearch output.results should be array');
  }

  // MCP (workspace server)
  {
    const r1 = await ToolRegistry.execute('ListMcpResources', {}, { ...ctx, openFiles: [], activeFile: null });
    const arr = JSON.parse(String(r1));
    assert(Array.isArray(arr), 'ListMcpResources should return JSON array');

    const r2 = await ToolRegistry.execute('FetchMcpResource', { server: 'workspace', uri: 'workspace://structure' }, { ...ctx, openFiles: [], activeFile: null });
    assert(typeof r2 === 'string' && r2.length > 0, 'FetchMcpResource should return text');
  }

  // EditNotebook (ipynb)
  {
    const nbPath = path.join(ws, 'nb.ipynb');
    const nb = {
      cells: [
        {
          cell_type: 'code',
          metadata: {},
          execution_count: null,
          outputs: [],
          source: ['print("hello")\n'],
        },
      ],
      metadata: {},
      nbformat: 4,
      nbformat_minor: 5,
    };
    fs.writeFileSync(nbPath, JSON.stringify(nb, null, 2), 'utf-8');

    const r = await ToolRegistry.execute('EditNotebook', {
      target_notebook: 'nb.ipynb',
      cell_idx: 0,
      is_new_cell: false,
      cell_language: 'python',
      old_string: 'print("hello")',
      new_string: 'print("cursor")',
    }, ctx);
    assert(r?.success === true, 'EditNotebook edit should succeed');

    // Shadow view should include cursor
    const shadowRaw = ShadowManager.readFile(ws, nbPath);
    assert(shadowRaw.includes('cursor'), 'Notebook shadow content should include replacement');
    ShadowManager.commit(ws);
    assert(readUtf8(nbPath).includes('cursor'), 'Notebook commit should persist');
  }

  // PDF path: ensure errors are contained (no crash) if invalid
  {
    const p = path.join(ws, 'bad.pdf');
    fs.writeFileSync(p, 'not a real pdf', 'utf-8');
    const r = await ToolRegistry.execute('Read', { path: 'bad.pdf', offset: 1, limit: 50 }, ctx);
    assert(r?.success === false, 'Invalid PDF should return success:false');
  }

  rmrf(ws);
  console.log('SELFTEST_OK');
};

main().catch((e) => {
  console.error('SELFTEST_FAIL', e?.stack || e?.message || String(e));
  process.exitCode = 1;
});

