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
import { ALLOWED_CODEX_RPC_METHODS } from '../src/shared/codexTypes';
import {
  codexFetchPlugins,
  codexListThreadTurns,
  codexReadThread,
  createDynamicCodexCapabilities,
} from '../src/lib/codexClient';
import {
  buildDynamicCapabilityMatrix,
  parseSimpleToml,
  restoreConversationFromTurns,
  restoreItemsFromList,
  validateCodexCursor,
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
      pid: 99999,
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

function extractBridgeTomlParser(script: string): (raw: string) =>
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; error: string } {
  const startMarker = 'const FORBIDDEN_TOML_KEYS_BRIDGE =';
  const endMarker = 'const deepMergeBridgeConfig =';
  const start = script.indexOf(startMarker);
  const end = script.indexOf(endMarker);
  assert.ok(start > -1 && end > start, 'Could not locate parseSimpleTomlBridge in companion script');
  const snippet = script.slice(start, end);
  // eslint-disable-next-line no-new-func
  return new Function(`const redactBridgeSecrets = (s) => String(s);\n${snippet}\nreturn parseSimpleTomlBridge;`)() as (raw: string) =>
    | { ok: true; data: Record<string, unknown> }
    | { ok: false; error: string };
}

test('P26.3.1 [Bridge v3.8.1]: generated script passes ESM syntax check & RPC allowlist contains pagination without plugin write methods', () => {
  assert.equal(BRIDGE_VERSION, '3.8.1');
  const script = generateCompanionBridgeScript('http://localhost:3000');
  const res = spawnSync(process.execPath, ['--input-type=module', '--check'], {
    input: script,
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, res.stderr || 'companion bridge syntax check failed');

  assert.equal(ALLOWED_CODEX_RPC_METHODS.includes('thread/turns/list'), true);
  assert.equal(ALLOWED_CODEX_RPC_METHODS.includes('thread/items/list'), true);
  assert.equal(ALLOWED_CODEX_RPC_METHODS.includes('plugin/list'), true);

  for (const forbidden of ['plugin/install', 'plugin/remove', 'plugin/uninstall', 'marketplace/add', 'marketplace/remove']) {
    assert.equal(
      (ALLOWED_CODEX_RPC_METHODS as readonly string[]).includes(forbidden),
      false,
      `Forbidden method ${forbidden} must not be allowed`
    );
    assert.equal(script.includes(`'${forbidden}'`), false, `Bridge script must not expose ${forbidden}`);
  }
});

test('P26.3.1 [Pagination Server]: unmapped thread, page-2 workspace invalidation, malformed cursor, deduplication & chronological order', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tricode-p2631-srv-'));
  const wsA = path.join(tmpRoot, 'ws-a');
  const wsReal = path.join(tmpRoot, 'ws-real');
  fs.mkdirSync(wsReal, { recursive: true });
  fs.symlinkSync(wsReal, wsA);
  const wsAReal = fs.realpathSync.native(wsA);

  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const spawnFn = createMockSpawn((msg, write) => {
    const id = msg.id;
    const method = String(msg.method || '');
    const params = (msg.params && typeof msg.params === 'object' ? msg.params : {}) as Record<string, unknown>;
    calls.push({ method, params });

    if (method === 'initialize') {
      write({ jsonrpc: '2.0', id, result: { protocolVersion: '2025-11' } });
    } else if (method === 'account/read') {
      write({ jsonrpc: '2.0', id, result: { account: { type: 'chatgpt' } } });
    } else if (method === 'thread/start') {
      write({ jsonrpc: '2.0', id, result: { thread: { id: 'thr_pag', cwd: wsAReal } } });
    } else if (method === 'thread/read') {
      write({ jsonrpc: '2.0', id, result: { thread: { id: params.threadId, cwd: wsAReal, title: 'Paginated' } } });
    } else if (method === 'thread/turns/list') {
      if (params.cursor === null) {
        write({
          jsonrpc: '2.0',
          id,
          result: {
            // desc order: newest turn first
            data: [
              { id: 't3', status: 'completed', items: [{ id: 'a3', type: 'agentMessage', text: 'turn3' }] },
              {
                id: 't2',
                status: 'interrupted',
                items: [
                  { id: 'u2', type: 'userMessage', content: [{ type: 'text', text: 'turn2' }] },
                  { id: 'ws2', type: 'webSearch', query: 'toml', status: 'completed', results: [] },
                ],
              },
            ],
            nextCursor: 'cursor_page_2',
            backwardsCursor: null,
            hasMore: true,
          },
        });
      } else {
        write({
          jsonrpc: '2.0',
          id,
          result: {
            data: [
              // overlapping duplicate item u2 across page boundary
              { id: 't2', status: 'interrupted', items: [{ id: 'u2', type: 'userMessage', content: [{ type: 'text', text: 'turn2' }] }] },
              {
                id: 't1',
                status: 'completed',
                items: [
                  { id: 's1', type: 'collabAgentToolCall', tool: 'spawnAgent', receiverThreadIds: ['child_1'], prompt: 'check', status: 'completed' },
                  { id: 'u1', type: 'userMessage', content: [{ type: 'text', text: 'turn1' }] },
                ],
              },
            ],
            nextCursor: null,
            backwardsCursor: 'cursor_page_1',
            hasMore: false,
          },
        });
      }
    } else if (method === 'thread/items/list') {
      write({
        jsonrpc: '2.0',
        id,
        result: {
          data: [
            {
              turnId: 't1',
              item: { id: 'i1', type: 'userMessage', content: [{ type: 'text', text: 'first item' }] },
              startedAtMs: 1000,
              completedAtMs: 1010,
            },
            {
              turnId: 't1',
              item: { id: 'i2', type: 'agentMessage', text: 'second item' },
              startedAtMs: 1020,
              completedAtMs: 1050,
            },
          ],
          nextCursor: null,
          hasMore: false,
        },
      });
    } else if (method === 'plugin/list') {
      throw new Error('plugin/list must not be called without experimental: true');
    } else {
      write({ jsonrpc: '2.0', id, result: {} });
    }
  });

  const client = new CodexAppServerClient({
    cwd: wsAReal,
    approvedRoots: [wsAReal],
    spawnFn,
  });

  try {
    await client.start({ cwd: wsAReal, approvedRoots: [wsAReal] });

    // 1. Unmapped thread history access rejected BEFORE any RPC
    await assert.rejects(() => client.readThread('thr_nope'), /verified workspace mapping/i);
    await assert.rejects(() => client.listThreadTurns({ threadId: 'thr_nope' }), /verified workspace mapping/i);
    await assert.rejects(() => client.listThreadItems({ threadId: 'thr_nope' }), /verified workspace mapping/i);
    assert.equal(calls.some((c) => c.method === 'thread/read' || c.method === 'thread/turns/list'), false);

    // 2. Start valid thread & verify readThread defaults to includeTurns: false
    await client.startThread({ cwd: wsAReal });
    const meta = await client.readThread('thr_pag');
    assert.equal(meta.title, 'Paginated');
    const readCall = calls.find((c) => c.method === 'thread/read');
    assert.equal(readCall?.params.includeTurns, false);

    // 3. Malformed cursors rejected before RPC
    for (const bad of ['', '   ', 'bad\ncursor', 'x'.repeat(2049), 123 as unknown as string]) {
      assert.equal(validateCodexCursor(bad).ok, false);
      await assert.rejects(() => client.listThreadTurns({ threadId: 'thr_pag', cursor: bad }));
    }

    // 4. Page 1 (desc reversed to chronological oldest -> newest) & no invented timestamps
    const page1 = await client.listThreadTurns({
      threadId: 'thr_pag',
      sortDirection: 'desc',
      itemsView: 'full',
      limit: 2,
    });
    assert.equal(page1.paginationSupported, true);
    assert.equal(page1.nextCursor, 'cursor_page_2');
    assert.equal(page1.hasMore, true);
    assert.deepEqual(page1.interruptedTurnIds, ['t2']);
    assert.deepEqual(page1.items.map((i) => i.id), ['u2', 'ws2', 'a3']);
    assert.equal(page1.items.find((i) => i.id === 'u2')?.timestamp, undefined);
    assert.equal(page1.items.find((i) => i.id === 'ws2')?.webSearch?.timestamp, undefined);

    // 5. Page 2 deduplicates overlapping items, keeps chronological order, tracks interrupted turn & omits subagent updatedAt
    const seenIds = new Set(page1.items.map((i) => i.id));
    const page2 = await client.listThreadTurns({
      threadId: 'thr_pag',
      cursor: page1.nextCursor,
      sortDirection: 'desc',
      existingIds: seenIds,
    });
    assert.equal(page2.hasMore, false);
    assert.equal(page2.backwardsCursor, 'cursor_page_1');
    assert.deepEqual(page2.interruptedTurnIds, ['t2']);
    assert.deepEqual(page2.items.map((i) => i.id), ['s1', 'u1']);
    assert.equal(page2.items.find((i) => i.id === 's1')?.subagent?.updatedAt, undefined);

    // 6. Item-level pagination
    const itemsPage = await client.listThreadItems({ threadId: 'thr_pag', turnId: 't1', sortDirection: 'asc' });
    assert.deepEqual(itemsPage.items.map((i) => i.id), ['i1', 'i2']);

    // 7. plugin/list is gated behind experimental: true
    const pluginRes = await client.listPlugins();
    assert.equal(pluginRes.supported, false);
    assert.equal(calls.some((c) => c.method === 'plugin/list'), false);

    // 8. Removing approved workspace before page 2 deletes mapping & denies history
    fs.rmSync(wsReal, { recursive: true, force: true });
    await assert.rejects(() => client.listThreadTurns({ threadId: 'thr_pag', cursor: 'cursor_page_2' }), /no longer approved/i);
    await assert.rejects(() => client.listThreadItems({ threadId: 'thr_pag', turnId: 't1' }), /verified workspace mapping/i);
  } finally {
    await client.stop();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('P26.3.1 [Pagination Client]: codexReadThread uses metadata+turns/list, blocks cursor replay, hydrates summary turns & handles unsupported -32601', async () => {
  const originalFetch = globalThis.fetch;
  const rpcLog: Array<{ method: string; params: Record<string, unknown> }> = [];
  let failTurnsList = false;

  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body || '{}')) as { method: string; params: Record<string, unknown> };
    rpcLog.push(body);
    if (body.method === 'thread/read') {
      return new Response(
        JSON.stringify({ ok: true, result: { thread: { id: 'thr_c1', cwd: '/ws', title: 'Client Thread' } } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (body.method === 'thread/turns/list') {
      if (failTurnsList) {
        return new Response(
          JSON.stringify({ ok: false, unsupported: true, error: 'Method thread/turns/list not supported' }),
          { status: 501, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (!body.params.cursor) {
        return new Response(
          JSON.stringify({
            ok: true,
            result: {
              data: [
                { id: 't_new', status: 'completed', hasMoreItems: true, items: [] },
              ],
              nextCursor: 'cur_older',
              hasMore: true,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          ok: true,
          result: {
            data: [
              { id: 't_old', status: 'interrupted', items: [{ id: 'old_1', type: 'agentMessage', text: 'older partial' }] },
            ],
            nextCursor: 'cur_older', // replay cursor returned by faulty server
            hasMore: true,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (body.method === 'thread/items/list') {
      return new Response(
        JSON.stringify({
          ok: true,
          result: {
            data: [
              {
                turnId: 't_new',
                item: { id: 'hyd_1', type: 'agentMessage', text: 'hydrated message' },
                startedAtMs: 2000,
                completedAtMs: 2050,
              },
            ],
            nextCursor: null,
            hasMore: false,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (body.method === 'plugin/list') {
      throw new Error('codexFetchPlugins must not call plugin/list without experimental: true');
    }
    return new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 });
  }) as typeof fetch;

  const bridge = {
    enabled: true,
    url: 'http://127.0.0.1:4099',
    token: 'tok',
    cwd: '/ws',
    connected: true,
  };

  try {
    // 1. codexReadThread calls thread/read (includeTurns: false), thread/turns/list, and hydrates via thread/items/list
    const usedCursors = new Set<string>();
    const first = await codexReadThread(bridge, 'thr_c1', new Set(), { usedCursors });
    assert.equal(rpcLog[0].method, 'thread/read');
    assert.equal(rpcLog[0].params.includeTurns, false);
    assert.equal(rpcLog[1].method, 'thread/turns/list');
    assert.equal(rpcLog[2].method, 'thread/items/list');
    assert.deepEqual(first.items.map((i) => i.id), ['hyd_1']);
    assert.equal(first.paginationSupported, true);

    // 2. Loading page 2 adds cur_older to usedCursors; replaying it throws
    const page2 = await codexListThreadTurns(bridge, {
      threadId: 'thr_c1',
      cursor: 'cur_older',
      usedCursors,
      existingIds: new Set(first.items.map((i) => i.id)),
    });
    assert.deepEqual(page2.interruptedTurnIds, ['t_old']);
    await assert.rejects(
      () => codexListThreadTurns(bridge, { threadId: 'thr_c1', cursor: 'cur_older', usedCursors }),
      /replay/i
    );

    // 3. Unsupported pagination method fails honestly (never falls back to includeTurns: true)
    failTurnsList = true;
    await assert.rejects(() => codexReadThread(bridge, 'thr_c1'), /not supported/i);
    assert.equal(rpcLog.every((r) => r.params.includeTurns !== true), true);

    // 4. codexFetchPlugins without experimental: true makes no RPC call
    const plug = await codexFetchPlugins(bridge);
    assert.equal(plug.supported, false);
    assert.equal(rpcLog.some((r) => r.method === 'plugin/list'), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('P26.3.1 [Plugins & UI Honesty]: CodexAgentView excludes plugin/list from routine refresh & capabilities stay honest', () => {
  const viewSource = fs.readFileSync(path.join(process.cwd(), 'src/components/CodexAgentView.tsx'), 'utf8');
  const refreshStart = viewSource.indexOf('const refreshRuntimeMetadata = useCallback(');
  const refreshEnd = viewSource.indexOf('const handleCodexEvent = useCallback(');
  assert.ok(refreshStart > -1 && refreshEnd > refreshStart);
  const refreshBody = viewSource.slice(refreshStart, refreshEnd);
  assert.equal(refreshBody.includes('codexFetchPlugins'), false, 'plugin/list must not run during routine metadata refresh');
  assert.equal(viewSource.includes('codexFetchPlugins'), false, 'production UI must not call plugin/list');
  assert.equal(viewSource.includes('codexReadThreadMetadata'), true);
  assert.equal(viewSource.includes('codexListThreadTurns'), true);
  assert.equal(viewSource.includes('Load older history'), true);

  const statusObj = {
    bridgeConnected: true,
    codexInstalled: true,
    appServerSubcommandAvailable: true,
    appServerSupported: true,
    appServerRunning: true,
    initialized: true,
    authenticated: true,
    connectionState: 'connected' as const,
    account: { status: 'authenticated' as const, loginCommand: 'codex login' },
    pendingApprovalCount: 0,
    checkedAt: Date.now(),
  };

  for (const fn of [buildDynamicCapabilityMatrix, createDynamicCodexCapabilities]) {
    const unverified = fn({
      status: statusObj,
      historyPaginationSupported: null,
      pluginCount: 2,
      pluginListSupported: null,
    });
    assert.equal(unverified.find((c) => c.id === 'thread-read')?.runtimeConfirmed, false);
    assert.equal(unverified.find((c) => c.id === 'plugins')?.runtimeConfirmed, false);
    assert.match(String(unverified.find((c) => c.id === 'plugins')?.detail || ''), /not runtime-confirmed/i);

    const unsupported = fn({
      status: statusObj,
      historyPaginationSupported: false,
    });
    assert.equal(unsupported.find((c) => c.id === 'thread-read')?.status, 'unsupported');

    const verified = fn({
      status: statusObj,
      historyPaginationSupported: true,
    });
    assert.equal(verified.find((c) => c.id === 'thread-read')?.status, 'verified');
    assert.equal(verified.find((c) => c.id === 'thread-read')?.runtimeConfirmed, true);
  }

  // Direct pure helper check: restoreConversationFromTurns handles empty items & missing timestamps
  const emptySnap = restoreConversationFromTurns(
    [{ id: 't_empty', status: 'completed', items: [] }],
    { threadId: 'thr_e' },
    { sortDirection: 'desc', nextCursor: 'c2', backwardsCursor: 'c0', hasMore: true, paginationSupported: true }
  );
  assert.equal(emptySnap.loadedTurnCount, 1);
  assert.equal(emptySnap.backwardsCursor, 'c0');
  assert.deepEqual(restoreItemsFromList([], { threadId: 'thr_e' }), []);
});

test('P26.3.1 [TOML Conformance & Parity]: standalone & companion bridge parsers match on temporal, numeric, duplicate, redefinition & prototype cases', () => {
  const script = generateCompanionBridgeScript('http://localhost:3000');
  const parseBridgeToml = extractBridgeTomlParser(script);

  const validCases: Array<{ name: string; toml: string; check: (d: Record<string, unknown>) => void }> = [
    {
      name: 'local dates, leap year, local times, offset and space-separated date-times',
      toml: [
        'leap = 2024-02-29',
        't_local = 07:32:00.5',
        'dt_t = 1979-05-27T07:32:00Z',
        'dt_lower = 1979-05-27t07:32:00-07:00',
        'dt_space = 1979-05-27 07:32:00+05:30',
        'dt_local = 1979-05-27 07:32:00',
      ].join('\n'),
      check: (d) => {
        assert.equal(d.leap, '2024-02-29');
        assert.equal(d.t_local, '07:32:00.5');
        assert.equal(d.dt_space, '1979-05-27 07:32:00+05:30');
      },
    },
    {
      name: 'valid integers, zero, hex/oct/bin, floats & exponents',
      toml: [
        'z = 0',
        'dec = 1_000',
        'neg = -42',
        'hex = 0xdead_beef',
        'oct = 0o755',
        'bin = 0b1010_0101',
        'flt = 3.141_5',
        'exp = 1e+10',
        'inf_v = inf',
        'nan_v = nan',
        'future_field = { keep = true, nested = [1, 2, 3] }',
      ].join('\n'),
      check: (d) => {
        assert.equal(d.z, 0);
        assert.equal(d.dec, 1000);
        assert.equal(d.hex, 0xdeadbeef);
        assert.equal(d.oct, 0o755);
        assert.equal(d.bin, 0b10100101);
        assert.equal(d.flt, 3.1415);
        assert.equal(Number.isNaN(d.nan_v), true);
        assert.equal(d.inf_v, Infinity);
      },
    },
  ];

  for (const tc of validCases) {
    const srv = parseSimpleToml(tc.toml);
    const br = parseBridgeToml(tc.toml);
    assert.equal(srv.ok, true, `${tc.name} (server): ${srv.ok ? '' : srv.error}`);
    assert.equal(br.ok, true, `${tc.name} (bridge): ${br.ok ? '' : br.error}`);
    if (srv.ok && br.ok) {
      assert.deepEqual(srv.data, br.data, `${tc.name}: server and bridge results diverged`);
      tc.check(srv.data);
    }
  }

  const invalidCases: Array<{ name: string; toml: string; lineHint?: number }> = [
    { name: 'non-leap Feb 29', toml: 'd = 2023-02-29', lineHint: 1 },
    { name: 'invalid month 13', toml: 'd = 2026-13-01', lineHint: 1 },
    { name: 'invalid hour 25', toml: 't = 25:00:00', lineHint: 1 },
    { name: 'double space datetime', toml: 'dt = 2026-01-01  12:00:00', lineHint: 1 },
    { name: 'leading zero int 01', toml: 'n = 01', lineHint: 1 },
    { name: 'negative leading zero -01', toml: 'n = -01', lineHint: 1 },
    { name: 'double underscore in int', toml: 'n = 1__2', lineHint: 1 },
    { name: 'trailing underscore in int', toml: 'n = 1_', lineHint: 1 },
    { name: 'leading underscore in int', toml: 'n = _1', lineHint: 1 },
    { name: 'hex underscore after prefix', toml: 'n = 0x_1', lineHint: 1 },
    { name: 'plus sign on hex', toml: 'n = +0x1', lineHint: 1 },
    { name: 'float missing fraction', toml: 'f = 1.', lineHint: 1 },
    { name: 'float missing integer', toml: 'f = .5', lineHint: 1 },
    { name: 'float leading zero', toml: 'f = 01.5', lineHint: 1 },
    { name: 'float underscore before dot', toml: 'f = 1_.5', lineHint: 1 },
    { name: 'exponent underscore after e', toml: 'f = 1e_2', lineHint: 1 },
    { name: 'exponent missing digits', toml: 'f = 1e+', lineHint: 1 },
    { name: 'duplicate key', toml: 'a = 1\na = 2', lineHint: 2 },
    { name: 'duplicate table', toml: '[a]\nx = 1\n[a]\ny = 2', lineHint: 3 },
    { name: 'reopen dotted table', toml: 'a.b = 1\n[a]\nc = 2', lineHint: 2 },
    { name: 'table conflicts with array of tables', toml: '[[a]]\nx = 1\n[a]\ny = 2', lineHint: 3 },
    { name: 'extend inline table', toml: 'a = { x = 1 }\n[a]\ny = 2', lineHint: 2 },
    { name: 'inline table trailing comma', toml: 'a = { x = 1, }', lineHint: 1 },
    { name: 'inline table newline', toml: 'a = {\nx = 1\n}', lineHint: 1 },
    { name: 'malformed array double comma', toml: 'a = [1,,2]', lineHint: 1 },
    { name: 'malformed array missing comma', toml: 'a = [1 2]', lineHint: 1 },
    { name: 'prototype key direct', toml: '__proto__ = { polluted = true }', lineHint: 1 },
    { name: 'constructor key in table', toml: '[constructor]\npolluted = true', lineHint: 1 },
    { name: 'prototype key in inline table', toml: 'a = { prototype = "bad" }', lineHint: 1 },
  ];

  for (const tc of invalidCases) {
    const srv = parseSimpleToml(tc.toml);
    const br = parseBridgeToml(tc.toml);
    assert.equal(srv.ok, false, `${tc.name} should fail on server parser`);
    assert.equal(br.ok, false, `${tc.name} should fail on bridge parser`);
    if (!srv.ok && !br.ok) {
      assert.ok(srv.error.length > 0 && br.error.length > 0, `${tc.name} must return diagnostics`);
      if (tc.lineHint) {
        assert.match(srv.error, new RegExp(`line ${tc.lineHint}\\b`, 'i'), `${tc.name} server missing line diagnostic: ${srv.error}`);
        assert.match(br.error, new RegExp(`line ${tc.lineHint}\\b`, 'i'), `${tc.name} bridge missing line diagnostic: ${br.error}`);
      }
    }
  }
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

test('P26.3.1 [Live Bridge HTTP]: paginated thread/turns/list, page-2 root removal, unsupported -32601 & experimental plugin/list gating', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tricode-p2631-live-'));
  const ws = path.join(tmpDir, 'workspace');
  const wsReal = path.join(tmpDir, 'ws-real');
  const codexHome = path.join(tmpDir, 'codex-home');
  const binDir = path.join(tmpDir, 'bin');
  const scriptPath = path.join(tmpDir, 'companion-bridge.mjs');
  fs.mkdirSync(wsReal, { recursive: true });
  fs.symlinkSync(wsReal, ws);
  fs.mkdirSync(path.join(wsReal, '.codex', 'plugins', 'demo-plugin'), { recursive: true });
  fs.mkdirSync(codexHome, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(
    path.join(wsReal, '.codex', 'plugins', 'demo-plugin', 'plugin.json'),
    JSON.stringify({ name: 'demo-plugin', description: 'Local manifest only' }),
    'utf8'
  );
  fs.writeFileSync(scriptPath, generateCompanionBridgeScript('http://localhost:3000'), 'utf8');

  const logFile = path.join(tmpDir, 'rpc-log.jsonl');
  const mockCodexPath = path.join(binDir, 'codex');
  fs.writeFileSync(
    mockCodexPath,
    `#!/usr/bin/env node
import fs from 'node:fs';
import readline from 'node:readline';
const args = process.argv.slice(2);
const wsReal = ${JSON.stringify(fs.realpathSync.native(wsReal))};
const logFile = ${JSON.stringify(logFile)};
if (args[0] === '--version') { console.log('codex 0.118.0'); process.exit(0); }
if (args[0] === 'app-server' && args[1] === '--help') { console.log('Usage: codex app-server --listen stdio://'); process.exit(0); }
if (args[0] === 'app-server') {
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    fs.appendFileSync(logFile, JSON.stringify({ method: msg.method, params: msg.params }) + '\\n');
    if (msg.method === 'initialize') {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-11' } }));
    } else if (msg.method === 'account/read') {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { account: { type: 'chatgpt' } } }));
    } else if (msg.method === 'thread/start') {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_live', cwd: wsReal } } }));
    } else if (msg.method === 'thread/read') {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: msg.params.threadId, cwd: wsReal, title: 'Live Thread' } } }));
    } else if (msg.method === 'thread/turns/list') {
      if (msg.params.cursor === 'cur_unsupported') {
        console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } }));
      } else if (!msg.params.cursor) {
        console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { data: [{ id: 't2', status: 'completed', items: [{ id: 'm2', type: 'agentMessage', text: 'newer' }] }], nextCursor: 'cur_2', hasMore: true } }));
      } else {
        console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { data: [{ id: 't1', status: 'completed', items: [{ id: 'm1', type: 'userMessage', content: [{ type: 'text', text: 'older' }] }] }], nextCursor: null, hasMore: false } }));
      }
    } else if (msg.method === 'thread/items/list') {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { data: [{ turnId: 't1', item: { id: 'i1', type: 'agentMessage', text: 'item ok' }, startedAtMs: 1000, completedAtMs: 1005 }], nextCursor: null, hasMore: false } }));
    } else if (msg.method === 'config/read') {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { config: {} } }));
    } else {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Unsupported' } }));
    }
  });
}
`,
    { mode: 0o755 }
  );

  const port = await getFreePort();
  const token = 'p2631-live-tok';
  const child = spawn(
    process.execPath,
    [scriptPath, '--port', String(port), '--cwd', wsReal, '--token', token, '--allowed-origin', 'http://localhost:3000'],
    { env: { ...process.env, PATH: `${binDir}:${process.env.PATH || ''}`, CODEX_HOME: codexHome }, stdio: ['ignore', 'pipe', 'pipe'] }
  );

  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), 5000);
    let out = '';
    child.stdout?.on('data', (d) => {
      out += d.toString('utf8');
      if (out.includes('Companion Bridge ready')) { clearTimeout(t); resolve(); }
    });
    child.once('exit', (code) => { clearTimeout(t); reject(new Error(`early exit ${code}: ${out}`)); });
  });

  const reqJson = async (method: string, route: string, body?: Record<string, unknown>) => {
    const res = await fetch(`http://127.0.0.1:${port}${route}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, Origin: 'http://localhost:3000' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, data: (await res.json()) as Record<string, unknown> };
  };

  try {
    assert.equal((await reqJson('POST', '/codex/start', { cwd: wsReal })).status, 200);
    assert.equal((await reqJson('POST', '/codex/rpc', { method: 'thread/start', params: { cwd: wsReal } })).status, 200);

    // /codex/discover returns local manifest with runtimeConfirmed: false and never calls plugin/list
    const discRes = await reqJson('GET', '/codex/discover');
    assert.equal(discRes.status, 200);
    const plugins = ((discRes.data.discovery as { plugins: Array<{ name: string; runtimeConfirmed: boolean }> }).plugins) || [];
    assert.equal(plugins[0]?.name, 'demo-plugin');
    assert.equal(plugins[0]?.runtimeConfirmed, false);

    // plugin/list without experimental: true returns 501 without calling mock
    const plugBlocked = await reqJson('POST', '/codex/rpc', { method: 'plugin/list', params: {} });
    assert.equal(plugBlocked.status, 501);
    assert.equal(plugBlocked.data.unsupported, true);

    // thread/read defaults to includeTurns: false
    assert.equal((await reqJson('POST', '/codex/rpc', { method: 'thread/read', params: { threadId: 'thr_live' } })).status, 200);

    // Unmapped thread blocked on pagination endpoints
    assert.equal((await reqJson('POST', '/codex/rpc', { method: 'thread/turns/list', params: { threadId: 'thr_unmapped' } })).status, 403);
    assert.equal((await reqJson('POST', '/codex/rpc', { method: 'thread/items/list', params: { threadId: 'thr_unmapped' } })).status, 403);

    // Malformed cursor blocked with 400
    assert.equal((await reqJson('POST', '/codex/rpc', { method: 'thread/turns/list', params: { threadId: 'thr_live', cursor: 'bad\ncursor' } })).status, 400);

    // Page 1, page 2, items list & unsupported -32601 -> 501
    assert.equal((await reqJson('POST', '/codex/rpc', { method: 'thread/turns/list', params: { threadId: 'thr_live', limit: 1, sortDirection: 'desc', itemsView: 'full' } })).status, 200);
    assert.equal((await reqJson('POST', '/codex/rpc', { method: 'thread/turns/list', params: { threadId: 'thr_live', cursor: 'cur_2', limit: 1, sortDirection: 'desc', itemsView: 'full' } })).status, 200);
    assert.equal((await reqJson('POST', '/codex/rpc', { method: 'thread/items/list', params: { threadId: 'thr_live', turnId: 't1' } })).status, 200);
    const unsup = await reqJson('POST', '/codex/rpc', { method: 'thread/turns/list', params: { threadId: 'thr_live', cursor: 'cur_unsupported' } });
    assert.equal(unsup.status, 501);
    assert.equal(unsup.data.unsupported, true);

    const logged = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { method: string; params: Record<string, unknown> });
    assert.equal(logged.some((r) => r.method === 'plugin/list'), false);
    const readEntry = logged.find((r) => r.method === 'thread/read');
    assert.equal(readEntry?.params.includeTurns, false);

    // Removing workspace invalidates page-2 request with 403
    fs.rmSync(wsReal, { recursive: true, force: true });
    assert.equal((await reqJson('POST', '/codex/rpc', { method: 'thread/turns/list', params: { threadId: 'thr_live', cursor: 'cur_2' } })).status, 403);
  } finally {
    try { await reqJson('POST', '/codex/stop', {}); } catch { /* ignore */ }
    child.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 1500);
      child.once('exit', () => { clearTimeout(t); resolve(); });
    });
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
