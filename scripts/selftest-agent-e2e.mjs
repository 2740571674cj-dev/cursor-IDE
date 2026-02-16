import fs from 'fs';
import path from 'path';
import os from 'os';

import SessionRunner from '../electron/services/SessionRunner.js';
import LLMService from '../electron/services/LLMService.js';
import ShadowManager from '../electron/services/ShadowManager.js';
import SessionStore from '../electron/services/SessionStore.js';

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

const toolCall = (name, args, id) => ({
  id,
  type: 'function',
  function: {
    name,
    arguments: JSON.stringify(args ?? {}),
  },
});

const runScenario = async ({ ws, sessionId, mode, readonly, mockResponses }) => {
  process.env.CURSOR_IDE_MOCK_LLM = '1';
  LLMService.configure({
    baseUrl: 'mock',
    apiKey: 'mock',
    mock: { enabled: true, responses: mockResponses },
  });

  const events = [];
  const emit = (channel, payload) => events.push({ channel, payload });

  const session = SessionStore.getOrCreate(sessionId, { workspacePath: ws, mode });
  session.messages = [{ role: 'system', content: 'SYSTEM_PROMPT_FOR_TESTS' }];
  session.promptMode = mode;
  session.mode = mode;
  session.todos = [];

  const ephemeralMessages = [{
    role: 'system',
    content: `[IDE State]\nWorkspace: ${ws}\nActive File: None\nOpen Files: None\nPending Shadow Changes: 0`,
  }];

  await SessionRunner.runLoop({
    requestId: `req-${Date.now()}`,
    session,
    sessionId,
    ephemeralMessages,
    model: 'mock-model',
    mode,
    imageModelName: 'gpt-image-1',
    signal: new AbortController().signal,
    workspacePath: ws,
    emit,
    maxIterations: 12,
    readonly,
  });

  return { events, session };
};

const main = async () => {
  const ws = path.join(os.tmpdir(), `cursor-ide-e2e-${Date.now()}`);
  rmrf(ws);
  fs.mkdirSync(ws, { recursive: true });

  // Scenario A: Agent loop executes Write -> Shell -> Done (no real LLM).
  {
    ShadowManager.discard(ws);
    const sessionId = `e2e-a-${Date.now()}`;

    const mockResponses = [
      { tool_calls: [toolCall('Write', { path: 'hello.txt', contents: 'hello\n' }, 'tc-write-1')] },
      { tool_calls: [toolCall('Shell', { command: 'node -v' }, 'tc-shell-1')] },
      { chunks: ['All set.'] },
    ];

    const { events } = await runScenario({
      ws,
      sessionId,
      mode: 'agent',
      readonly: false,
      mockResponses,
    });

    const toolCalls = events.filter(e => e.channel === 'llm:toolCall');
    assert(toolCalls.some(e => e.payload.toolName === 'Write' && e.payload.toolCallId === 'tc-write-1'), 'Should emit toolCall for Write');
    assert(toolCalls.some(e => e.payload.toolName === 'Shell' && e.payload.toolCallId === 'tc-shell-1'), 'Should emit toolCall for Shell');

    const toolResults = events.filter(e => e.channel === 'llm:toolResult');
    const writeRes = toolResults.find(e => e.payload.toolCallId === 'tc-write-1');
    assert(writeRes, 'Should emit toolResult for Write');
    assert(String(writeRes.payload.result).includes('Successfully wrote'), 'Write toolResult should include success message');

    const shellRes = toolResults.find(e => e.payload.toolCallId === 'tc-shell-1');
    assert(shellRes, 'Should emit toolResult for Shell');
    const shellObj = JSON.parse(String(shellRes.payload.result));
    assert(shellObj.success === true, 'Shell should succeed');
    assert(typeof shellObj.stdout === 'string', 'Shell result should include stdout');
    assert(shellObj.stdout.trim().startsWith('v'), 'node -v should print version');
    assert(typeof shellObj.pid === 'number' && shellObj.pid > 0, 'Shell foreground result should include pid');
    assert(typeof shellObj.terminal_file === 'string' && shellObj.terminal_file.length > 0, 'Shell foreground result should include terminal_file');

    // Shadow changes should exist and be committable (Cursor-like review/apply).
    const pending = ShadowManager.getPendingChanges(ws);
    assert(pending.some(c => c.path.replace(/\\/g, '/') === 'hello.txt'), 'Pending changes should include hello.txt');
    ShadowManager.commit(ws);
    assert(readUtf8(path.join(ws, 'hello.txt')).includes('hello'), 'Commit should persist hello.txt to disk');

    assert(events.some(e => e.channel === 'llm:done'), 'Should emit llm:done at end');
  }

  // Scenario B: Readonly (Plan-like) must block Write even if tool is "hallucinated".
  {
    ShadowManager.discard(ws);
    const sessionId = `e2e-b-${Date.now()}`;

    const mockResponses = [
      { tool_calls: [toolCall('Write', { path: 'blocked.txt', contents: 'nope\n' }, 'tc-write-ro-1')] },
      { chunks: ['done'] },
    ];

    const { events } = await runScenario({
      ws,
      sessionId,
      mode: 'plan',
      readonly: true,
      mockResponses,
    });

    const toolResults = events.filter(e => e.channel === 'llm:toolResult');
    const writeRes = toolResults.find(e => e.payload.toolCallId === 'tc-write-ro-1');
    assert(writeRes, 'Should emit toolResult for readonly Write attempt');
    const obj = JSON.parse(String(writeRes.payload.result));
    assert(obj.success === false, 'Readonly Write should fail');
    assert(String(obj.error || '').toLowerCase().includes('readonly'), 'Readonly error should mention readonly');
    assert(ShadowManager.getPendingChanges(ws).length === 0, 'Readonly mode should not create pending changes');
  }

  // Scenario C: AskQuestion should interrupt loop and emit llm:ask + llm:done.
  {
    const sessionId = `e2e-c-${Date.now()}`;
    const mockResponses = [
      {
        tool_calls: [
          toolCall(
            'AskQuestion',
            {
              questions: [
                {
                  id: 'q1',
                  prompt: 'Pick one',
                  options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
                },
              ],
            },
            'tc-ask-1',
          ),
        ],
      },
      // If loop fails to interrupt, this would be consumed and indicates a regression.
      { tool_calls: [toolCall('Write', { path: 'should-not-write.txt', contents: 'bad\n' }, 'tc-write-after-ask')] },
    ];

    const { events } = await runScenario({
      ws,
      sessionId,
      mode: 'agent',
      readonly: false,
      mockResponses,
    });

    assert(events.some(e => e.channel === 'llm:ask' && e.payload.toolCallId === 'tc-ask-1'), 'Should emit llm:ask');
    assert(events.some(e => e.channel === 'llm:done'), 'Should emit llm:done after ask');
    const wrote = ShadowManager.getPendingChanges(ws).some(c => c.path.replace(/\\/g, '/') === 'should-not-write.txt');
    assert(!wrote, 'Loop should interrupt on AskQuestion and not execute subsequent tool calls');
  }

  // Scenario D: SwitchMode and TodoWrite emit dedicated events.
  {
    const sessionId = `e2e-d-${Date.now()}`;
    const mockResponses = [
      { tool_calls: [toolCall('TodoWrite', { todos: [{ id: 't1', content: 'Do x', status: 'pending' }], merge: false }, 'tc-todo-1')] },
      { tool_calls: [toolCall('SwitchMode', { target_mode_id: 'plan', explanation: 'Need plan first.' }, 'tc-switch-1')] },
      { chunks: ['done'] },
    ];

    const { events } = await runScenario({
      ws,
      sessionId,
      mode: 'agent',
      readonly: false,
      mockResponses,
    });

    assert(events.some(e => e.channel === 'llm:todos'), 'Should emit llm:todos');
    assert(events.some(e => e.channel === 'llm:switchMode' && e.payload.mode === 'plan'), 'Should emit llm:switchMode to plan');
  }

  rmrf(ws);
  console.log('SELFTEST_E2E_OK');
};

main().catch((e) => {
  console.error('SELFTEST_E2E_FAIL', e?.stack || e?.message || String(e));
  process.exitCode = 1;
});
