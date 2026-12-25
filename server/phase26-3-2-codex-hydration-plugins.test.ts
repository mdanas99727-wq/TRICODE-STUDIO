import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { spawn, spawnSync } from 'node:child_process';
import test from 'node:test';
import { BRIDGE_VERSION, generateCompanionBridgeScript } from '../src/lib/companionTemplate';
import {
  codexFetchPlugins,
  codexListAllThreadItems,
  codexListThreadTurns,
  codexReadThread,
  createDynamicCodexCapabilities,
} from '../src/lib/codexClient';
import {
  buildDynamicCapabilityMatrix,
  restoreItemsFromList,
  unwrapThreadItemEntry,
} from './codexAdvanced';
import { CodexAppServerClient, type CodexSpawnFn } from './codexAppServer';

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (addr && typeof addr === 'object') {
        const port = addr.port;
        srv.close(() => resolve(port));
      } else {
        srv.close(() => reject(new Error('Could not determine free port')));
      }
    });
    srv.on('error', reject);
  });
}

function createMockSpawn(
  onRpc: (msg: Record<string, unknown>, write: (obj: Record<string, unknown>) => void) => void
): CodexSpawnFn {
  return (cmd: string, args: string[]) => {
    const emitter = new EventEmitter();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let buf = '';
    const write = (obj: Record<string, unknown>) => {
      stdout.write(`${JSON.stringify(obj)}\n`);
    };
    if (args[0] === '--version') {
      queueMicrotask(() => {
        stdout.write('codex 0.118.0\n');
        stdout.end();
        emitter.emit('exit', 0, null);
      });
    } else if (args[0] === 'app-server' && args[1] === '--help') {
      queueMicrotask(() => {
        stdout.write('Usage: codex app-server --listen stdio://\n');
        stdout.end();
        emitter.emit('exit', 0, null);
      });
    } else {
      stdin.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let idx = buf.indexOf('\n');
        while (idx !== -1) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (line) onRpc(JSON.parse(line), write);
          idx = buf.indexOf('\n');
        }
      });
    }
    const fakeChild = Object.assign(emitter, {
      stdin,
      stdout,
      stderr,
      pid: 99998,
      exitCode: null as number | null,
      killed: false,
      kill: () => {
        fakeChild.killed = true;
        fakeChild.exitCode = 0;
        emitter.emit('exit', 0, 'SIGTERM');
        stdout.end();
        stderr.end();
        return true;
      },
    });
    assert.ok(cmd);
    return fakeChild as unknown as ReturnType<CodexSpawnFn>;
  };
}

function entry(
  turnId: string,
  item: Record<string, unknown>,
  startedAtMs?: number,
  completedAtMs?: number
): Record<string, unknown> {
  return {
    turnId,
    item,
    ...(startedAtMs !== undefined ? { startedAtMs } : {}),
    ...(completedAtMs !== undefined ? { completedAtMs } : {}),
  };
}

test('P26.3.2 [Wrapper Parsing]: unwrapThreadItemEntry & restoreItemsFromList strictly unwrap ThreadItemEntry, preserve timestamps/metadata, redact secrets & ignore malformed entries', () => {
  // Wrapper strictness on thread/items/list
  assert.equal(unwrapThreadItemEntry({ id: 'bare1', type: 'agentMessage', text: 'hi' }, 't0', true), null);
  assert.equal(unwrapThreadItemEntry({ turnId: 't0', item: null }, 't0', true), null);
  assert.equal(unwrapThreadItemEntry({ turnId: 't0', item: 'not-an-object' }, 't0', true), null);
  assert.equal(unwrapThreadItemEntry({ turnId: 't0', item: [] }, 't0', true), null);
  assert.equal(unwrapThreadItemEntry({ turnId: 't0', item: { id: 'missing-type' } }, 't0', true), null);
  assert.equal(unwrapThreadItemEntry(null, 't0', true), null);

  // Wrapper turnId overrides fallback turnId when present
  const unwrapped = unwrapThreadItemEntry(
    entry('turn_wrapper', { id: 'u_wrap', type: 'userMessage', content: [{ type: 'text', text: 'hello' }] }, 1000, 1050),
    'turn_fallback',
    true
  );
  assert.ok(unwrapped);
  assert.equal(unwrapped.turnId, 'turn_wrapper');
  assert.equal(unwrapped.startedAtMs, 1000);
  assert.equal(unwrapped.completedAtMs, 1050);

  const rawEntries: unknown[] = [
    // Bare object must be rejected on thread/items/list
    { id: 'bare_rejected', type: 'agentMessage', text: 'should be ignored' },
    // Malformed entries must be ignored without crashing
    { turnId: 't1', item: null },
    { turnId: 't1', item: { id: 'no_type' } },
    { turnId: 't1', item: 42 },
    // Valid wrapped userMessage (with no timestamps — must NOT fabricate)
    entry('t1', {
      id: 'u1',
      type: 'userMessage',
      content: [
        { type: 'text', text: 'Inspect repo' },
        { type: 'image', url: 'data:image/png;base64,abc' },
      ],
    }),
    // Duplicate ID should be deduplicated
    entry('t1', {
      id: 'u1',
      type: 'userMessage',
      content: [{ type: 'text', text: 'Duplicate should be skipped' }],
    }),
    // Valid wrapped commandExecution with secret in command & output
    entry(
      't1',
      {
        id: 'c1',
        type: 'commandExecution',
        command: 'echo OPENAI_API_KEY=sk-1234567890abcdefghijklmnop',
        cwd: '/workspace/app',
        aggregatedOutput: 'Authorization: Bearer secret_token_value_1234567890',
        status: 'failed',
        exitCode: 1,
      },
      2000,
      2450
    ),
    // Valid wrapped fileChange with string kind and { type } kind + secret in diff
    entry(
      't1',
      {
        id: 'f1',
        type: 'fileChange',
        status: 'completed',
        changes: [
          { path: 'src/a.ts', kind: 'update', diff: '+const key = "sk-abcdefghijklmnopqrstuvwxyz123456";' },
          { path: 'src/b.ts', kind: { type: 'create' }, diff: '+export const ok = true;' },
        ],
      },
      3000,
      3200
    ),
    // Valid wrapped webSearch
    entry(
      't1',
      {
        id: 'w1',
        type: 'webSearch',
        query: 'codex app-server ThreadItemEntry',
        status: 'completed',
        results: [{ title: 'Docs', url: 'https://developers.openai.com/codex/app-server' }],
      },
      4000,
      4300
    ),
    // Valid wrapped collabAgentToolCall
    entry(
      't1',
      {
        id: 's1',
        type: 'collabAgentToolCall',
        tool: 'spawnAgent',
        receiverThreadIds: ['child_42'],
        prompt: 'audit tests',
        status: 'completed',
      },
      5000,
      5600
    ),
    // Valid wrapped agentMessage preserving wrapper turnId and status
    entry(
      't_override',
      {
        id: 'a1',
        type: 'agentMessage',
        text: 'Finished review.',
        status: 'interrupted',
      },
      6000,
      6100
    ),
  ];

  const items = restoreItemsFromList(
    rawEntries,
    { threadId: 'thr_1', turnId: 't1', turnStatus: 'completed' },
    { sortDirection: 'asc' }
  );

  assert.equal(items.length, 6);
  assert.deepEqual(
    items.map((i) => i.id),
    ['u1', 'c1', 'f1', 'w1', 's1', 'a1']
  );

  // No fabricated timestamps for u1
  assert.equal(items[0].timestamp, undefined);
  assert.equal(items[0].startedAtMs, undefined);
  assert.equal(items[0].completedAtMs, undefined);
  assert.equal(items[0].text, 'Inspect repo\n[image attachment]');

  // commandExecution redacted & timestamps preserved
  assert.equal(items[1].startedAtMs, 2000);
  assert.equal(items[1].completedAtMs, 2450);
  assert.equal(items[1].timestamp, 2000);
  assert.equal(items[1].status, 'failed');
  assert.equal(items[1].command?.exitCode, 1);
  assert.equal(items[1].command?.command.includes('sk-1234567890abcdefghijklmnop'), false);
  assert.equal(items[1].command?.output.includes('secret_token_value_1234567890'), false);

  // fileChange kinds & diff redaction
  assert.equal(items[2].changes?.[0].kind, 'update');
  assert.equal(items[2].changes?.[1].kind, 'create');
  assert.equal(items[2].changes?.[0].diff?.includes('sk-abcdefghijklmnopqrstuvwxyz123456'), false);

  // webSearch & subagent preserved
  assert.equal(items[3].webSearch?.query, 'codex app-server ThreadItemEntry');
  assert.equal(items[3].startedAtMs, 4000);
  assert.equal(items[4].subagent?.action, 'spawnAgent');
  assert.deepEqual(items[4].subagent?.receiverThreadIds, ['child_42']);

  // wrapper turnId override & item status preserved
  assert.equal(items[5].turnId, 't_override');
  assert.equal(items[5].status, 'interrupted');
  assert.equal(items[5].startedAtMs, 6000);
  assert.equal(items[5].completedAtMs, 6100);
});

test('P26.3.2 [Server Multi-Page]: listAllThreadItems loads 3+ pages in asc & desc order, deduplicates, handles empty pages, interrupted status, repeated cursor, page limit, unsupported -32601 & page-2 workspace deletion', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tricode-p2632-srv-'));
  const wsDir = path.join(tmpRoot, 'workspace');
  fs.mkdirSync(wsDir, { recursive: true });
  const wsReal = fs.realpathSync.native(wsDir);

  let mode:
    | 'asc_3pages'
    | 'desc_3pages'
    | 'repeated_cursor'
    | 'unsupported'
    | 'delete_ws_on_p2' = 'asc_3pages';

  const spawnFn = createMockSpawn((msg, write) => {
    const id = msg.id;
    const method = String(msg.method || '');
    const params = (msg.params && typeof msg.params === 'object' ? msg.params : {}) as Record<string, unknown>;

    if (method === 'initialize') {
      assert.equal((params.capabilities as Record<string, unknown>)?.experimentalApi, false);
      write({ jsonrpc: '2.0', id, result: { protocolVersion: '2025-11' } });
    } else if (method === 'account/read') {
      write({ jsonrpc: '2.0', id, result: { account: { type: 'chatgpt' } } });
    } else if (method === 'thread/start') {
      write({ jsonrpc: '2.0', id, result: { thread: { id: 'thr_mp', cwd: wsReal } } });
    } else if (method === 'thread/items/list') {
      const cursor = params.cursor ?? null;
      if (mode === 'asc_3pages') {
        if (cursor === null) {
          write({
            jsonrpc: '2.0',
            id,
            result: {
              data: [
                entry('t1', { id: 'm1', type: 'userMessage', content: [{ type: 'text', text: 'one' }] }, 100, 110),
                entry('t1', { id: 'm2', type: 'agentMessage', text: 'two' }, 120, 130),
              ],
              nextCursor: 'p2',
              hasMore: true,
            },
          });
        } else if (cursor === 'p2') {
          // Empty intermediate page with nextCursor must keep paginating
          write({
            jsonrpc: '2.0',
            id,
            result: { data: [], nextCursor: 'p3', hasMore: true },
          });
        } else if (cursor === 'p3') {
          // Duplicate m2 across page boundary + m3
          write({
            jsonrpc: '2.0',
            id,
            result: {
              data: [
                entry('t1', { id: 'm2', type: 'agentMessage', text: 'two-dup' }, 120, 130),
                entry('t1', { id: 'm3', type: 'agentMessage', text: 'three' }, 140, 150),
              ],
              nextCursor: 'p4',
              hasMore: true,
            },
          });
        } else {
          // Empty final page
          write({ jsonrpc: '2.0', id, result: { data: [], nextCursor: null, hasMore: false } });
        }
      } else if (mode === 'desc_3pages') {
        if (cursor === null) {
          // Newest page first, items newest-to-oldest within page
          write({
            jsonrpc: '2.0',
            id,
            result: {
              data: [
                entry('t1', { id: 'd4', type: 'agentMessage', text: 'four' }, 400, 410),
                entry('t1', { id: 'd3', type: 'agentMessage', text: 'three' }, 300, 310),
              ],
              nextCursor: 'dp2',
              hasMore: true,
            },
          });
        } else if (cursor === 'dp2') {
          write({
            jsonrpc: '2.0',
            id,
            result: {
              data: [
                entry('t1', { id: 'd3', type: 'agentMessage', text: 'three-dup' }, 300, 310),
                entry('t1', { id: 'd2', type: 'agentMessage', text: 'two' }, 200, 210),
              ],
              nextCursor: 'dp3',
              hasMore: true,
            },
          });
        } else {
          write({
            jsonrpc: '2.0',
            id,
            result: {
              data: [entry('t1', { id: 'd1', type: 'userMessage', content: [{ type: 'text', text: 'one' }] }, 100, 110)],
              nextCursor: null,
              hasMore: false,
            },
          });
        }
      } else if (mode === 'repeated_cursor') {
        write({
          jsonrpc: '2.0',
          id,
          result: {
            data: cursor === null ? [entry('t1', { id: 'r1', type: 'agentMessage', text: 'loop' })] : [],
            nextCursor: 'same_cursor',
            hasMore: true,
          },
        });
      } else if (mode === 'unsupported') {
        write({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: thread/items/list' } });
      } else if (mode === 'delete_ws_on_p2') {
        if (cursor === null) {
          // Delete workspace directory after page 1 returns so page 2 revalidation must reject
          fs.rmSync(wsReal, { recursive: true, force: true });
          write({
            jsonrpc: '2.0',
            id,
            result: {
              data: [entry('t1', { id: 'w1', type: 'agentMessage', text: 'page1' })],
              nextCursor: 'wp2',
              hasMore: true,
            },
          });
        } else {
          throw new Error('Should not call RPC for page 2 after workspace deletion');
        }
      }
    } else if (method === 'plugin/list') {
      throw new Error('plugin/list must never be forwarded in production');
    } else {
      write({ jsonrpc: '2.0', id, result: {} });
    }
  });

  const client = new CodexAppServerClient({
    cwd: wsReal,
    approvedRoots: [wsReal],
    spawnFn,
  });

  try {
    await client.start({ cwd: wsReal, approvedRoots: [wsReal] });
    const started = await client.startThread({
      cwd: wsReal,
      security: { sandboxMode: 'read-only', approvalPolicy: 'on-request' },
    });
    const threadId = started.id;

    // 1. ASC 4 pages including empty intermediate, dup across boundary & empty final
    mode = 'asc_3pages';
    const asc = await client.listAllThreadItems({ threadId, turnId: 't1', sortDirection: 'asc', turnStatus: 'interrupted' });
    assert.equal(asc.stopReason, 'complete');
    assert.equal(asc.incomplete, false);
    assert.equal(asc.hasMore, false);
    assert.equal(asc.pagesLoaded, 4);
    assert.deepEqual(asc.items.map((i) => i.id), ['m1', 'm2', 'm3']);
    assert.deepEqual(asc.interruptedTurnIds, ['t1']);
    assert.equal(asc.items[1].status, 'interrupted');

    // 2. DESC 3 pages ordered chronologically oldest -> newest with dedup
    mode = 'desc_3pages';
    const desc = await client.listAllThreadItems({ threadId, turnId: 't1', sortDirection: 'desc' });
    assert.equal(desc.stopReason, 'complete');
    assert.equal(desc.incomplete, false);
    assert.equal(desc.pagesLoaded, 3);
    assert.deepEqual(desc.items.map((i) => i.id), ['d1', 'd2', 'd3', 'd4']);

    // 3. maxPages truncation honesty
    mode = 'desc_3pages';
    const capped = await client.listAllThreadItems({ threadId, turnId: 't1', sortDirection: 'desc', maxPages: 2 });
    assert.equal(capped.stopReason, 'page_limit');
    assert.equal(capped.incomplete, true);
    assert.equal(capped.hasMore, true);
    assert.equal(capped.pagesLoaded, 2);
    assert.ok(capped.warning && /2-page safety limit/i.test(capped.warning));

    // 4. Repeated cursor loop guard
    mode = 'repeated_cursor';
    const loop = await client.listAllThreadItems({ threadId, turnId: 't1', sortDirection: 'asc' });
    assert.equal(loop.stopReason, 'repeated_cursor');
    assert.equal(loop.incomplete, true);
    assert.equal(loop.hasMore, true);
    assert.deepEqual(loop.items.map((i) => i.id), ['r1']);

    // 5. Unsupported -32601 handled honestly
    mode = 'unsupported';
    const unsup = await client.listAllThreadItems({ threadId, turnId: 't1' });
    assert.equal(unsup.stopReason, 'unsupported');
    assert.equal(unsup.incomplete, true);
    assert.ok(unsup.warning);

    // 6. Client listPlugins never calls plugin/list
    const plugins = await client.listPlugins();
    assert.equal(plugins.supported, false);
    assert.deepEqual(plugins.plugins, []);
    assert.ok(plugins.error && /not available for production use/i.test(plugins.error));

    // 7. Workspace deletion between page 1 and page 2 MUST reject immediately (never swallowed)
    mode = 'delete_ws_on_p2';
    await assert.rejects(
      () => client.listAllThreadItems({ threadId, turnId: 't1' }),
      /workspace|no longer exists|cannot be resolved|approved/i
    );
  } finally {
    await client.stop();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('P26.3.2 [Client Hydration]: codexListAllThreadItems & codexListThreadTurns preserve summary items on empty/failed/incomplete hydration, enforce repeated-cursor guard, propagate 403 & keep Load older history working', async () => {
  const originalFetch = globalThis.fetch;
  const bridge = {
    enabled: true,
    url: 'http://127.0.0.1:45999',
    token: 'bridge-secret-tok-123456',
    cwd: '/ws/demo',
    connected: true,
  };
  let itemBehavior: 'multi_page' | 'empty' | 'error' | 'repeated_cursor' | 'unsupported' | 'forbidden_403' = 'multi_page';
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];

  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body || '{}')) as { method: string; params: Record<string, unknown> };
    calls.push(body);
    const { method, params } = body;

    if (method === 'thread/read') {
      return new Response(
        JSON.stringify({ ok: true, result: { thread: { id: params.threadId, title: 'Hydrated Thread', cwd: '/ws/demo' } } }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    if (method === 'thread/turns/list') {
      if (params.cursor === null) {
        return new Response(
          JSON.stringify({
            ok: true,
            result: {
              data: [
                {
                  id: 'turn_new',
                  status: 'interrupted',
                  hasMoreItems: true,
                  items: [
                    { id: 'sum_1', type: 'agentMessage', text: 'summary fallback text' },
                  ],
                },
              ],
              nextCursor: 'turn_cursor_2',
              hasMore: true,
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          ok: true,
          result: {
            data: [
              {
                id: 'turn_old',
                status: 'completed',
                items: [
                  { id: 'old_u', type: 'userMessage', content: [{ type: 'text', text: 'older prompt' }] },
                ],
              },
            ],
            nextCursor: null,
            hasMore: false,
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    if (method === 'thread/items/list') {
      if (itemBehavior === 'forbidden_403') {
        return new Response(JSON.stringify({ ok: false, error: 'HTTP 403: Workspace mapping denied' }), {
          status: 403,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (itemBehavior === 'unsupported') {
        return new Response(JSON.stringify({ ok: false, error: 'Method not found (-32601)' }), {
          status: 501,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (itemBehavior === 'error') {
        return new Response(JSON.stringify({ ok: false, error: 'Transient stream timeout' }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (itemBehavior === 'empty') {
        return new Response(JSON.stringify({ ok: true, result: { data: [], nextCursor: null, hasMore: false } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (itemBehavior === 'repeated_cursor') {
        return new Response(
          JSON.stringify({
            ok: true,
            result: {
              data: params.cursor === null ? [entry('turn_new', { id: 'rc1', type: 'agentMessage', text: 'partial' }, 900, 910)] : [],
              nextCursor: 'dup_cur',
              hasMore: true,
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      // multi_page
      if (params.cursor === null) {
        return new Response(
          JSON.stringify({
            ok: true,
            result: {
              data: [
                entry('turn_new', { id: 'h1', type: 'userMessage', content: [{ type: 'text', text: 'full prompt' }] }, 1000, 1020),
                entry('turn_new', { id: 'h2', type: 'agentMessage', text: 'step 1' }, 1030, 1040),
              ],
              nextCursor: 'item_p2',
              hasMore: true,
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          ok: true,
          result: {
            data: [
              entry('turn_new', { id: 'h2', type: 'agentMessage', text: 'step 1 dup' }, 1030, 1040),
              entry('turn_new', { id: 'h3', type: 'agentMessage', text: 'step 2' }, 1050, 1090),
            ],
            nextCursor: null,
            hasMore: false,
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    throw new Error(`Unexpected RPC method: ${method}`);
  }) as typeof fetch;

  try {
    // 1. Multi-page full hydration succeeds and preserves wrapper timestamps + dedup
    itemBehavior = 'multi_page';
    const usedCursors = new Set<string>();
    const snap = await codexReadThread(bridge, 'thr_c', new Set(), { usedCursors });
    assert.equal(snap.itemsIncomplete, false);
    assert.equal(snap.incompleteItemTurnIds, undefined);
    assert.deepEqual(snap.items.map((i) => i.id), ['h1', 'h2', 'h3']);
    assert.equal(snap.items[0].startedAtMs, 1000);
    assert.equal(snap.items[2].completedAtMs, 1090);
    assert.deepEqual(snap.interruptedTurnIds, ['turn_new']);
    assert.equal(snap.hasMore, true);
    assert.equal(snap.nextCursor, 'turn_cursor_2');

    // Load older history still works with nextCursor & usedCursors
    const older = await codexListThreadTurns(bridge, {
      threadId: 'thr_c',
      cursor: snap.nextCursor,
      sortDirection: 'desc',
      usedCursors,
      existingIds: new Set(snap.items.map((i) => i.id)),
    });
    assert.equal(older.hasMore, false);
    assert.deepEqual(older.items.map((i) => i.id), ['old_u']);

    // 2. Empty hydration preserves summary items and flags warning honestly
    itemBehavior = 'empty';
    const emptyHydration = await codexListThreadTurns(bridge, { threadId: 'thr_c', cursor: null, sortDirection: 'desc' });
    assert.deepEqual(emptyHydration.items.map((i) => i.id), ['sum_1']);
    assert.equal(emptyHydration.itemsIncomplete, true);
    assert.deepEqual(emptyHydration.incompleteItemTurnIds, ['turn_new']);
    assert.ok(emptyHydration.hydrationWarnings && emptyHydration.hydrationWarnings.length > 0);

    // 3. Failed hydration preserves summary items and flags warning honestly
    itemBehavior = 'error';
    const errHydration = await codexListThreadTurns(bridge, { threadId: 'thr_c', cursor: null, sortDirection: 'desc' });
    assert.deepEqual(errHydration.items.map((i) => i.id), ['sum_1']);
    assert.equal(errHydration.itemsIncomplete, true);
    assert.ok(errHydration.hydrationWarnings?.some((w) => /timeout/i.test(w)));

    // 4. Unsupported thread/items/list preserves summary items and reports incomplete
    itemBehavior = 'unsupported';
    const unsupHydration = await codexListThreadTurns(bridge, { threadId: 'thr_c', cursor: null, sortDirection: 'desc' });
    assert.deepEqual(unsupHydration.items.map((i) => i.id), ['sum_1']);
    assert.equal(unsupHydration.itemsIncomplete, true);

    // 5. Repeated cursor stops safely and preserves partial items
    itemBehavior = 'repeated_cursor';
    const rep = await codexListAllThreadItems(bridge, { threadId: 'thr_c', turnId: 'turn_new' });
    assert.equal(rep.stopReason, 'repeated_cursor');
    assert.equal(rep.incomplete, true);
    assert.deepEqual(rep.items.map((i) => i.id), ['rc1']);

    // 6. 403 workspace denial MUST propagate immediately (never swallowed)
    itemBehavior = 'forbidden_403';
    await assert.rejects(
      () => codexListThreadTurns(bridge, { threadId: 'thr_c', cursor: null, sortDirection: 'desc' }),
      /403|workspace/i
    );

    // 7. codexFetchPlugins must never make any fetch call
    const beforeCount = calls.length;
    const plugRes = await codexFetchPlugins(bridge);
    assert.equal(calls.length, beforeCount);
    assert.equal(plugRes.supported, false);
    assert.deepEqual(plugRes.plugins, []);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('P26.3.2 [Plugin API Production Safety & Bridge v3.8.1]: bridge blocks plugin/list even with experimental:true, UI removes probe button, capabilities never claim runtimeConfirmed, and experimentalApi stays false', async () => {
  assert.equal(BRIDGE_VERSION, '3.8.1');
  const script = generateCompanionBridgeScript('http://localhost:3000');

  // ESM syntax verification
  const check = spawnSync(process.execPath, ['--input-type=module', '--check'], {
    input: script,
    encoding: 'utf8',
  });
  assert.equal(check.status, 0, check.stderr || 'companion bridge v3.8.1 ESM syntax check failed');
  assert.equal(script.includes('experimentalApi: false'), true);

  // Verify server/codexAppServer.ts keeps experimentalApi: false
  const srvSrc = fs.readFileSync(path.resolve('server/codexAppServer.ts'), 'utf8');
  assert.equal(srvSrc.includes('experimentalApi: false'), true);
  assert.equal(srvSrc.includes('experimentalApi: true'), false);

  // Verify CodexAgentView.tsx removed the experimental plugin probe UI and labels manifests honestly
  const uiSrc = fs.readFileSync(path.resolve('src/components/CodexAgentView.tsx'), 'utf8');
  assert.equal(uiSrc.includes('codexFetchPlugins'), false);
  assert.equal(uiSrc.includes('Probe Experimental'), false);
  assert.equal(uiSrc.includes('Scan Local'), true);
  assert.equal(/not runtime-confirmed/i.test(uiSrc), true);
  assert.equal(/not (?:yet )?available for production use/i.test(uiSrc), true);

  // Capability matrices never mark plugins as runtimeConfirmed
  const baseStatus = {
    bridgeConnected: true,
    codexInstalled: true,
    appServerSubcommandAvailable: true,
    appServerSupported: true,
    appServerRunning: true,
    initialized: true,
    authenticated: true,
    connectionState: 'connected' as const,
    account: { status: 'authenticated' as const, authMode: 'chatgpt' as const, loginCommand: 'codex login' },
    pendingApprovalCount: 0,
    checkedAt: Date.now(),
  };
  const srvPlugin = buildDynamicCapabilityMatrix({
    status: baseStatus,
    pluginListSupported: true,
    pluginCount: 2,
  }).find((c) => c.id === 'plugins');
  const cliPlugin = createDynamicCodexCapabilities({
    status: baseStatus,
    pluginListSupported: true,
    pluginCount: 2,
  }).find((c) => c.id === 'plugins');
  assert.equal(srvPlugin?.runtimeConfirmed, false);
  assert.equal(cliPlugin?.runtimeConfirmed, false);
  assert.equal(srvPlugin?.status, 'available');
  assert.equal(cliPlugin?.status, 'available');

  // Spawn live companion bridge v3.8.1 and verify POST /codex/rpc plugin/list returns 501 even with experimental:true
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tricode-p2632-bridge-'));
  const scriptPath = path.join(tmpRoot, 'companion-bridge.mjs');
  fs.writeFileSync(scriptPath, script, 'utf8');
  const port = await getFreePort();
  const token = 'test-p2632-bridge-token';

  const child = spawn(
    process.execPath,
    [scriptPath, '--port', String(port), '--cwd', tmpRoot, '--token', token, '--allowed-origin', 'http://localhost:3000'],
    { env: { ...process.env }, stdio: ['ignore', 'pipe', 'pipe'] }
  );

  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Bridge startup timed out')), 8000);
      let out = '';
      const onData = (buf: Buffer) => {
        out += buf.toString('utf8');
        if (out.includes('Companion Bridge ready')) {
          clearTimeout(timeout);
          resolve();
        }
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.once('exit', (code) => {
        clearTimeout(timeout);
        reject(new Error(`Bridge exited early with code ${code}: ${out}`));
      });
    });

    const res = await fetch(`http://127.0.0.1:${port}/codex/rpc`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        origin: 'http://localhost:3000',
      },
      body: JSON.stringify({ method: 'plugin/list', params: { experimental: true } }),
    });
    assert.equal(res.status, 501);
    const body = (await res.json()) as { ok?: boolean; unsupported?: boolean; error?: string };
    assert.equal(body.ok, false);
    assert.equal(body.unsupported, true);
    assert.ok(body.error && /not available for production use/i.test(body.error));
  } finally {
    child.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      child.once('exit', () => resolve());
      setTimeout(resolve, 1000);
    });
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
