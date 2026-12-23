import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  applyMcpProbeResult,
  buildMcpToolRegistry,
  buildUnifiedOrchestratorContext,
  executeMcpToolPipeline,
  executeUnifiedMcpTool,
  filterMcpToolsForScope,
  getUnifiedReadinessSummary,
  getUnifiedRuntimeSnapshot,
  isSafeMcpRemoteUrl,
  listUnifiedMcpPrompts,
  listUnifiedMcpResources,
  listUnifiedMcpTools,
  mergeAndDeduplicateMcpServers,
  normalizeMcpServerConfig,
  parseMcpHttpResponseBody,
  parseMcpJsonConfig,
  recordMcpLogInRuntime,
  resetUnifiedRuntimeForTests,
  syncFromExtensionsPane,
  updateMcpServerInRuntime,
  validateMcpServerConfig,
  validateMcpToolArguments,
  type McpTransportAdapter,
} from '../src/lib/extensions/index.js';
import type { HookRecord, McpServerConfig } from '../src/shared/types.js';

function makeConnectedServer(overrides: Partial<McpServerConfig> = {}): McpServerConfig {
  const base = normalizeMcpServerConfig({
    name: overrides.name || 'docs-srv',
    transport: overrides.transport || 'http',
    url: overrides.url || 'https://mcp.example.com/mcp',
    source: overrides.source || '.mcp.json',
    scope: overrides.scope || 'project',
    trusted: overrides.trusted ?? true,
    enabled: overrides.enabled ?? true,
  });
  return applyMcpProbeResult(
    { ...base, ...overrides, tools: [], resources: [], prompts: [] },
    {
      ok: true,
      protocolVersion: '2025-03-26',
      serverVersion: 'docs-srv/1.4.0',
      capabilities: { tools: {}, resources: {}, prompts: {} },
      tools: [
        {
          name: 'search_docs',
          description: 'Search API documentation',
          inputSchema: {
            type: 'object',
            required: ['query'],
            properties: {
              query: { type: 'string' },
              limit: { type: 'number' },
              format: { type: 'string', enum: ['json', 'markdown'] },
            },
          },
        },
      ],
      resources: [{ uri: 'docs://index', name: 'Docs Index', mimeType: 'text/markdown' }],
      resourceTemplates: [{ uriTemplate: 'docs://page/{slug}', name: 'Docs Page', mimeType: 'text/markdown' }],
      prompts: [{ name: 'summarize_page', description: 'Summarize a docs page' }],
    }
  );
}

describe('Phase 6: Native MCP Engine', () => {
  beforeEach(() => {
    resetUnifiedRuntimeForTests();
  });

  it('parses .mcp.json safely, redacts env/header values, preserves unknown fields, and defaults untrusted', () => {
    const json = JSON.stringify({
      mcpServers: {
        github: {
          type: 'http',
          url: 'https://api.githubcopilot.com/mcp',
          headers: { Authorization: 'Bearer ghp_supersecretvalue1234567890' },
          customFlag: 'keep-me',
          env: { GITHUB_TOKEN: 'ghp_anothersecret1234567890' },
        },
        broken: 'not-an-object',
      },
    });
    const parsed = parseMcpJsonConfig(json, { source: '.mcp.json', scope: 'project', imported: true });
    assert.equal(parsed.servers.length, 1);
    assert.equal(parsed.errors.length, 1);
    const srv = parsed.servers[0];
    assert.equal(srv.trusted, false, 'Imported MCP servers must default to untrusted');
    assert.equal(srv.status, 'untrusted');
    assert.deepEqual(srv.envVarNames, ['GITHUB_TOKEN']);
    assert.deepEqual(srv.headersRedacted, ['Authorization']);
    assert.equal(srv.unknownKeys?.customFlag, 'keep-me');
    const serialized = JSON.stringify(srv);
    assert.ok(!serialized.includes('supersecretvalue'), 'Raw header secret must never be stored');
    assert.ok(!serialized.includes('anothersecret'), 'Raw env secret must never be stored');
  });

  it('rejects invalid JSON and missing command/url safely', () => {
    const badJson = parseMcpJsonConfig('{not json', { source: '.mcp.json' });
    assert.equal(badJson.servers.length, 0);
    assert.ok(badJson.errors.length >= 1);

    const missingCmd = normalizeMcpServerConfig({
      name: 'empty-stdio',
      transport: 'stdio',
      source: 'test',
      scope: 'project',
    });
    const check = validateMcpServerConfig(missingCmd);
    assert.equal(check.valid, false);
    assert.ok(check.errors.length > 0);
  });

  it('blocks SSRF metadata/private/unsafe schemes and path traversal in cwd', () => {
    assert.equal(isSafeMcpRemoteUrl('https://mcp.example.com/v1').ok, true);
    assert.equal(isSafeMcpRemoteUrl('http://169.254.169.254/latest/meta-data/').ok, false);
    assert.equal(isSafeMcpRemoteUrl('http://metadata.google.internal/computeMetadata/v1/').ok, false);
    assert.equal(isSafeMcpRemoteUrl('file:///etc/passwd').ok, false);
    assert.equal(isSafeMcpRemoteUrl('javascript:alert(1)').ok, false);
    assert.equal(isSafeMcpRemoteUrl('http://127.0.0.1:8080/mcp', { allowLocal: false }).ok, false);
    assert.equal(isSafeMcpRemoteUrl('http://192.168.1.5:3000/mcp', { allowLocal: false }).ok, false);
    assert.equal(isSafeMcpRemoteUrl('http://127.0.0.1:8080/mcp', { allowLocal: true }).ok, true);

    const trav = normalizeMcpServerConfig({
      name: 'trav-srv',
      transport: 'stdio',
      command: 'node',
      cwd: '../../etc',
      source: 'test',
      scope: 'project',
    });
    const travCheck = validateMcpServerConfig(trav);
    assert.equal(travCheck.valid, false);
    assert.ok(travCheck.errors.some((e) => /traversal|parent/i.test(e)));

    const sseSrv = normalizeMcpServerConfig({
      name: 'legacy-sse',
      transport: 'sse',
      url: 'https://mcp.example.com/sse',
      source: 'test',
      scope: 'project',
    });
    const sseCheck = validateMcpServerConfig(sseSrv);
    assert.equal(sseCheck.compatStatus, 'partial');
    assert.ok(sseCheck.errors.some((w) => /sse|legacy|deprecated/i.test(w)));
  });

  it('merges duplicate servers with scope precedence (project > user > plugin > custom) and conflict warnings', () => {
    const custom = normalizeMcpServerConfig({ name: 'shared', transport: 'http', url: 'https://custom.example.com', source: 'custom', scope: 'custom' });
    const plugin = normalizeMcpServerConfig({ name: 'shared', transport: 'http', url: 'https://plugin.example.com', source: 'plugin', scope: 'plugin' });
    const user = normalizeMcpServerConfig({ name: 'shared', transport: 'http', url: 'https://user.example.com', source: 'user', scope: 'user' });
    const project = normalizeMcpServerConfig({ name: 'shared', transport: 'http', url: 'https://project.example.com', source: 'project', scope: 'project' });

    const merged = mergeAndDeduplicateMcpServers([custom, plugin, user, project], [], []);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].scope, 'project');
    assert.equal(merged[0].url, 'https://project.example.com');
    assert.ok(merged[0].conflictWarning, 'Conflict warning must be preserved');
  });

  it('validates tool schemas, namespaces tools, and applies allowlist/denylist scoping', () => {
    const srv = makeConnectedServer();
    const registry = buildMcpToolRegistry([srv]);
    assert.equal(registry.length, 1);
    assert.equal(registry[0].qualifiedName, 'mcp__docs-srv__search_docs');

    const okArgs = validateMcpToolArguments(registry[0], { query: 'hooks', limit: 5, format: 'json' });
    assert.equal(okArgs.valid, true);

    const missingReq = validateMcpToolArguments(registry[0], { limit: 5 });
    assert.equal(missingReq.valid, false);

    const badType = validateMcpToolArguments(registry[0], { query: 'hooks', limit: 'five' });
    assert.equal(badType.valid, false);

    const badEnum = validateMcpToolArguments(registry[0], { query: 'hooks', format: 'xml' });
    assert.equal(badEnum.valid, false);

    assert.equal(filterMcpToolsForScope(registry, { allowlist: ['mcp__docs-srv__search_docs'] }).length, 1);
    assert.equal(filterMcpToolsForScope(registry, { allowlist: ['mcp__other__tool'] }).length, 0);
    assert.equal(filterMcpToolsForScope(registry, { denylist: ['mcp__docs-srv__search_docs'] }).length, 0);
  });

  it('parses both JSON and SSE MCP HTTP responses and maps auth_required probe errors', async () => {
    const jsonRes = new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { ok: true } }), {
      headers: { 'content-type': 'application/json', 'mcp-session-id': 'sess-json' },
    });
    const parsedJson = await parseMcpHttpResponseBody(jsonRes);
    assert.equal(parsedJson.sessionId, 'sess-json');
    assert.deepEqual(parsedJson.json?.result, { ok: true });

    const sseBody = 'event: message\ndata: {"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"ping"}]}}\n\n';
    const sseRes = new Response(sseBody, {
      headers: { 'content-type': 'text/event-stream', 'mcp-session-id': 'sess-sse' },
    });
    const parsedSse = await parseMcpHttpResponseBody(sseRes);
    assert.equal(parsedSse.sessionId, 'sess-sse');
    assert.ok(parsedSse.json?.result);

    const authFail = applyMcpProbeResult(
      normalizeMcpServerConfig({ name: 'priv', transport: 'http', url: 'https://priv.example.com', source: 'test', scope: 'project', trusted: true }),
      { ok: false, error: 'HTTP 401 Unauthorized' }
    );
    assert.equal(authFail.status, 'auth_required');
  });

  it('enforces trust, enabled, schema, permission, hooks, timeout, cancel, and redaction in pipeline', async () => {
    const untrusted = makeConnectedServer({ name: 'u-srv', trusted: false, status: 'untrusted' });
    let called = false;
    const adapter: McpTransportAdapter = {
      callTool: async () => {
        called = true;
        return { ok: true, content: [{ type: 'text', text: 'result token sk-abcdefghijklmnop123456' }] };
      },
    };

    const rUntrusted = await executeMcpToolPipeline({
      servers: [untrusted],
      qualifiedToolName: 'mcp__u-srv__search_docs',
      args: { query: 'test' },
      origin: 'terminal',
      permissionMode: 'acceptEdits',
      transport: adapter,
    });
    assert.equal(rUntrusted.ok, false);
    assert.equal(rUntrusted.log.status, 'untrusted');
    assert.equal(called, false);

    const connected = makeConnectedServer({ name: 'c-srv' });
    // Plan mode denies MCP mutation/tool call
    const rPlan = await executeMcpToolPipeline({
      servers: [connected],
      qualifiedToolName: 'mcp__c-srv__search_docs',
      args: { query: 'test' },
      origin: 'auto-cli',
      permissionMode: 'plan',
      transport: adapter,
    });
    assert.equal(rPlan.ok, false);
    assert.equal(rPlan.log.status, 'denied');
    assert.equal(called, false);

    // PreToolUse hook rewrites input & PostToolUse fires once, output redacted
    const hookEvents: string[] = [];
    const rOk = await executeMcpToolPipeline({
      servers: [connected],
      qualifiedToolName: 'mcp__c-srv__search_docs',
      args: { query: 'initial' },
      origin: 'terminal',
      permissionMode: 'acceptEdits',
      transport: adapter,
      onHook: async ({ event }) => {
        hookEvents.push(event);
        if (event === 'PreToolUse') return { updatedInput: { query: 'rewritten' } };
      },
    });
    assert.equal(rOk.ok, true);
    assert.equal(called, true);
    assert.deepEqual(hookEvents, ['PreToolUse', 'PostToolUse']);
    assert.ok(!rOk.output.includes('sk-abcdefghijklmnop123456'), 'Secrets must be redacted in tool output');

    // PreToolUse block stops transport
    let blockedCalled = false;
    const rBlocked = await executeMcpToolPipeline({
      servers: [connected],
      qualifiedToolName: 'mcp__c-srv__search_docs',
      args: { query: 'danger' },
      origin: 'terminal',
      permissionMode: 'acceptEdits',
      transport: {
        callTool: async () => {
          blockedCalled = true;
          return { ok: true, content: [{ type: 'text', text: 'should not run' }] };
        },
      },
      onHook: async ({ event }) => {
        if (event === 'PreToolUse') return { blocked: true, reason: 'Blocked by policy hook' };
      },
    });
    assert.equal(rBlocked.ok, false);
    assert.equal(blockedCalled, false);
    assert.equal(rBlocked.log.status, 'blocked');

    // AbortSignal cancellation
    const controller = new AbortController();
    controller.abort();
    const rCancel = await executeMcpToolPipeline({
      servers: [connected],
      qualifiedToolName: 'mcp__c-srv__search_docs',
      args: { query: 'cancel' },
      origin: 'auto-cli',
      permissionMode: 'acceptEdits',
      signal: controller.signal,
      transport: {
        callTool: async () => ({ ok: true, content: [{ type: 'text', text: 'never' }] }),
      },
    });
    assert.equal(rCancel.ok, false);
    assert.equal(rCancel.log.status, 'cancelled');

    // Timeout
    const rTimeout = await executeMcpToolPipeline({
      servers: [connected],
      qualifiedToolName: 'mcp__c-srv__search_docs',
      args: { query: 'slow' },
      origin: 'terminal',
      permissionMode: 'acceptEdits',
      timeoutMs: 30,
      transport: {
        callTool: () => new Promise(() => { /* hang */ }),
      },
    });
    assert.equal(rTimeout.ok, false);
    assert.match(rTimeout.log.error || rTimeout.output, /timeout|timed out/i);
  });

  it('maintains single-registry cross-mode parity between Terminal and Automatic CLI', async () => {
    const connected = makeConnectedServer({ name: 'shared-mcp' });
    const offline = normalizeMcpServerConfig({
      name: 'offline-mcp',
      transport: 'http',
      url: 'https://offline.example.com/mcp',
      source: '.mcp.json',
      scope: 'project',
      trusted: false,
    });
    const preHook: HookRecord = {
      id: 'hk_mcp_audit',
      event: 'PreToolUse',
      matcher: 'mcp__.*',
      type: 'command',
      commandOrUrl: 'node -e "process.exit(0)"',
      scope: 'project',
      sourcePath: '.claude/settings.json',
      sourceLabel: 'test',
      trusted: true,
      enabled: true,
      supported: true,
      order: 0,
      compatStatus: 'compatible',
      timeoutMs: 3000,
    };

    syncFromExtensionsPane({
      skills: [],
      agents: [],
      commands: [],
      hooks: [preHook],
      mcpServers: [connected, offline],
      rules: [],
      trustedMcpIds: [connected.id],
      disabledMcpIds: [],
      trustedHookIds: [preHook.id],
    });

    assert.equal(listUnifiedMcpTools().length, 1);
    assert.equal(listUnifiedMcpResources().length, 2, 'Includes 1 resource + 1 resource template');
    assert.equal(listUnifiedMcpPrompts().length, 1);
    assert.equal(getUnifiedReadinessSummary().mcpConnected, 1);
    assert.equal(getUnifiedReadinessSummary().mcpTotal, 2);

    const ctx = buildUnifiedOrchestratorContext({ goal: 'Search docs via shared MCP' });
    assert.ok(ctx.contextText.includes('mcp__shared-mcp__search_docs'));
    assert.ok(ctx.contextText.includes('offline-mcp (untrusted)'));

    const res = await executeUnifiedMcpTool({
      origin: 'auto-cli',
      qualifiedToolName: 'mcp__shared-mcp__search_docs',
      args: { query: 'parity' },
      persistToStorage: false,
      transport: {
        callTool: async () => ({ ok: true, content: [{ type: 'text', text: 'Parity verified!' }] }),
      },
      runCommandHook: async () => ({ stdout: '', stderr: '', exitCode: 0, timedOut: false }),
    });
    assert.equal(res.ok, true);

    // Duplicate log insertion must be ignored
    recordMcpLogInRuntime(res.log, false);
    const snap = getUnifiedRuntimeSnapshot();
    assert.equal(snap.mcpLogs.filter((l) => l.id === res.log.id).length, 1);
    assert.equal(snap.executionHistory.filter((h) => h.id === `hist_${res.log.id}` && h.kind === 'mcp').length, 1);

    // Disabling in the shared store immediately updates BOTH modes
    updateMcpServerInRuntime({ ...connected, enabled: false, status: 'disabled' });
    assert.equal(listUnifiedMcpTools().length, 0);
    assert.equal(getUnifiedReadinessSummary().mcpConnected, 0);
  });

  it('completes a real stdio JSON-RPC 2.0 MCP handshake, tool call, resource list, and prompt list', async () => {
    const serverScript = `
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0', id: msg.id,
      result: {
        protocolVersion: '2025-03-26',
        serverInfo: { name: 'fake-mcp', version: '1.0.0' },
        capabilities: { tools: {}, resources: {}, prompts: {} }
      }
    }) + '\\n');
  } else if (msg.method === 'tools/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0', id: msg.id,
      result: { tools: [{ name: 'echo', description: 'Echo text', inputSchema: { type: 'object', required: ['text'], properties: { text: { type: 'string' } } } }] }
    }) + '\\n');
  } else if (msg.method === 'tools/call') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0', id: msg.id,
      result: { content: [{ type: 'text', text: 'ECHO:' + (msg.params.arguments.text || '') }] }
    }) + '\\n');
  } else if (msg.method === 'resources/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0', id: msg.id,
      result: { resources: [{ uri: 'mem://hello', name: 'Hello' }] }
    }) + '\\n');
  } else if (msg.method === 'prompts/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0', id: msg.id,
      result: { prompts: [{ name: 'greet', description: 'Greet user' }] }
    }) + '\\n');
  }
});
`;
    const child = spawn(process.execPath, ['-e', serverScript], { stdio: ['pipe', 'pipe', 'pipe'] });
    const pending = new Map<number, (val: Record<string, unknown>) => void>();
    let buffer = '';
    child.stdout.on('data', (chunk) => {
      buffer += String(chunk);
      let idx: number;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        const msg = JSON.parse(line) as { id?: number } & Record<string, unknown>;
        if (typeof msg.id === 'number' && pending.has(msg.id)) {
          const resolve = pending.get(msg.id)!;
          pending.delete(msg.id);
          resolve(msg);
        }
      }
    });
    let nextId = 1;
    const rpc = (method: string, params: Record<string, unknown> = {}) =>
      new Promise<Record<string, unknown>>((resolve) => {
        const id = nextId++;
        pending.set(id, resolve);
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });

    try {
      const init = await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'tricode-test', version: '1.0.0' } });
      const initResult = init.result as { protocolVersion: string; serverInfo: { name: string } };
      assert.equal(initResult.protocolVersion, '2025-03-26');
      assert.equal(initResult.serverInfo.name, 'fake-mcp');

      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

      const toolsRes = await rpc('tools/list');
      const tools = (toolsRes.result as { tools: Array<{ name: string }> }).tools;
      assert.equal(tools[0].name, 'echo');

      const callRes = await rpc('tools/call', { name: 'echo', arguments: { text: 'phase6' } });
      const content = (callRes.result as { content: Array<{ text: string }> }).content;
      assert.equal(content[0].text, 'ECHO:phase6');

      const resList = await rpc('resources/list');
      assert.equal((resList.result as { resources: Array<{ uri: string }> }).resources[0].uri, 'mem://hello');

      const promptList = await rpc('prompts/list');
      assert.equal((promptList.result as { prompts: Array<{ name: string }> }).prompts[0].name, 'greet');
    } finally {
      child.kill();
    }
  });
});
